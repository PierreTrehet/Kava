import { chooseHeight, stablePage } from './hybrid.ts';
import { totalSelection } from './transferReport.ts';
import type { MediaFormat } from './ipc.ts';
import type { PlaylistEntrySummary } from '../pages/Downloads/types.ts';
import type { LibraryEntry } from '../store/libraryStore.ts';
import type { DownloadQuality } from '../store/preferencesStore.ts';

export type Collection = { playlistId: string; url: string; order: string[] };
export type EntryKey = { entry: PlaylistEntrySummary; key: string };
export const protectedTracks = (entry: PlaylistEntrySummary) =>
  !!entry.formats?.length && entry.formats.every((f) => f.isDrm);
export const blockedEntry = (entry: PlaylistEntrySummary) =>
  !!entry.audioIssue || protectedTracks(entry);

function repeatedKeys(keys: (string | null | undefined)[]) {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const key of keys) {
    if (!key) continue;
    if (seen.has(key)) repeated.add(key);
    else seen.add(key);
  }
  return { seen, repeated };
}

// Resolve before filtering. A shared child page cannot by itself address the
// chosen video. Its index belongs to the collection, never to the child page.
export function collectionSources(url: string, rows: EntryKey[]): EntryKey[] {
  const parent = stablePage(url);
  const children = rows.map(({ entry }) => stablePage(entry.url));
  const { repeated } = repeatedKeys(children);
  return rows.map((row, index) => {
    const page = children[index];
    if (!page || page === parent || !repeated.has(page)) return row;
    return { ...row, entry: { ...row.entry, url: parent ?? '' } };
  });
}

export function collectionDiff(
  url: string,
  previous: LibraryEntry[],
  rows: EntryKey[]
) {
  const byVideo = new Map<string, LibraryEntry[]>(),
    byPage = new Map<string, LibraryEntry[]>();
  const add = (
    map: Map<string, LibraryEntry[]>,
    key: string,
    entry: LibraryEntry
  ) => {
    const list = map.get(key);
    if (list) list.push(entry);
    else map.set(key, [entry]);
  };
  const parent = stablePage(url);
  const oldPages = previous.map((e) => stablePage(e.webpageUrl));
  const newPages = rows.map(({ entry }) => stablePage(entry.url) ?? parent);
  const { seen, repeated } = repeatedKeys(
    rows.map(({ entry }) => entry.videoId)
  );
  // A subpage can contain multiple tracks of its own. Keep part numbers on
  // both sides of the diff whenever the page is shared in either snapshot.
  const shared = new Set([
    ...repeatedKeys(oldPages).repeated,
    ...repeatedKeys(newPages).repeated
  ]);
  const identity = (page: string, part?: number) =>
    page + '\n' + (page === parent || shared.has(page) ? (part ?? 0) : 0);
  for (const [index, e] of previous.entries()) {
    if (e.videoId) add(byVideo, e.videoId, e);
    const page = oldPages[index];
    if (page) add(byPage, identity(page, e.part), e);
  }
  const common: string[] = [],
    added: string[] = [],
    unavailable: string[] = [];
  const found = new Set<string>();
  for (const [index, { entry, key }] of rows.entries()) {
    const video = entry.videoId && byVideo.get(entry.videoId);
    const page = newPages[index];
    const id = page ? identity(page, entry.index) : '';
    const compatible = (e: LibraryEntry) =>
      !found.has(e.id) &&
      (!e.videoId ||
        (entry.videoId ? e.videoId === entry.videoId : !seen.has(e.videoId)));
    const match =
      video && !repeated.has(entry.videoId) && video.length === 1
        ? video[0]
        : (byPage.get(id)?.find(compatible) ??
          (parent && page && page !== parent && shared.has(page)
            ? byPage.get(identity(parent, entry.index))?.find(compatible)
            : undefined));
    if (match) found.add(match.id);
    if (blockedEntry(entry)) unavailable.push(key);
    else if (match) common.push(key);
    else added.push(key);
  }
  return {
    added,
    common,
    unavailable,
    missing: previous.filter((p) => !found.has(p.id))
  };
}

function sizeOf(f: MediaFormat | undefined, duration: number) {
  if (!f) return;
  if (f.filesize) return f.filesize;
  if (f.filesizeApprox) return f.filesizeApprox;
  const rate = f.tbr || f.abr || f.vbr;
  return rate && duration ? Math.ceil(rate * 125 * duration) : undefined;
}
export function summarizeCollection(
  items: PlaylistEntrySummary[],
  kind: 'audio' | 'video',
  quality: DownloadQuality
) {
  const target =
    kind === 'audio'
      ? { high: 0, medium: 160, low: 96 }[quality]
      : { high: 0, medium: 720, low: 480 }[quality];
  let lower = 0,
    higher = 0,
    silent = 0,
    unknownQuality = 0,
    merging = kind === 'audio';
  const sizes = items.map((e) => {
    const choices = (e.formats ?? []).filter((f) => !f.isDrm);
    const audio = choices
      .filter((f) => f.kind === 'audio')
      .sort((a, b) => (b.abr || 0) - (a.abr || 0));
    const videos = choices.filter(
      (f) => f.kind === 'progressive' || f.kind === 'video'
    );
    const picked =
      kind === 'audio'
        ? (audio.find((f) => !target || (f.abr || 0) <= target) ??
          audio.at(-1) ??
          videos.find((f) => f.kind === 'progressive'))
        : (chooseHeight(videos, target || Number.MAX_SAFE_INTEGER, 'lower') ??
          videos[0]);
    const actual = kind === 'audio' ? picked?.abr : picked?.height;
    if (!actual) unknownQuality++;
    else if (target && actual < target) lower++;
    else if (target && actual > target) higher++;
    const muted = picked?.kind === 'video' && !audio.length;
    if (muted) silent++;
    const merge = picked?.kind === 'video' && !!audio.length;
    if (merge) merging = true;
    const bytes = sizeOf(picked, e.duration);
    const extra = merge ? sizeOf(audio[0], e.duration) : 0;
    return {
      size: bytes && extra != null ? bytes + extra : undefined,
      approximate: !picked?.filesize || (merge && !audio[0]?.filesize)
    };
  });
  return {
    ...totalSelection(sizes),
    target,
    lower,
    higher,
    silent,
    unknownQuality,
    merging
  };
}
