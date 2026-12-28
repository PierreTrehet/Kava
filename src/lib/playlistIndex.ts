import { canPlay } from './hybrid.ts';
import type { LibraryPlaylistDTO as Playlist } from '@/pages/Library/ipc';
import type { LibraryEntry } from '@/store/libraryStore';

export const playlistScopes = ['all', 'audio', 'video', 'mixed'] as const;
export const playlistSorts = ['recent', 'name', 'size', 'duration'] as const;
export type PlaylistBrowse = {
  scope: (typeof playlistScopes)[number];
  sort: (typeof playlistSorts)[number];
  query: string;
};

const key = (value: string) =>
  value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .trim()
    .replaceAll('œ', 'oe')
    .replaceAll('æ', 'ae');

export function indexPlaylists(playlists: Playlist[], items: LibraryEntry[]) {
  // Use the same resolved membership as the collection view, including legacy assignments.
  const groups = new Map<string, LibraryEntry[]>();
  const byId = new Map(items.map((item) => [item.id, item]));
  for (const item of items) {
    if (!item.playlistId) continue;
    const group = groups.get(item.playlistId);
    if (group) group.push(item);
    else groups.set(item.playlistId, [item]);
  }
  return playlists.map((entry) => {
    const members = new Set(entry.itemIds ?? []);
    const tracks = [
      ...Array.from(members, (id) => byId.get(id)).filter(
        (t): t is LibraryEntry => !!t
      ),
      ...(groups.get(entry.id) ?? []).filter((t) => !members.has(t.id))
    ];
    const audio = tracks.filter((t) => t.kind === 'audio').length;
    const video = tracks.length - audio;
    const name = key(entry.name);
    const initial = /^[a-z]/.test(name) ? name[0].toUpperCase() : '#';
    return {
      entry,
      tracks,
      name,
      initial,
      audio,
      video,
      kind: audio ? (video ? 'mixed' : 'audio') : video ? 'video' : null,
      seconds: tracks.reduce(
        (sum, item) => sum + Math.max(0, item.durationSec || 0),
        0
      ),
      modified: Date.parse(entry.updatedAt) || Date.parse(entry.createdAt) || 0
    };
  });
}

type Indexed = ReturnType<typeof indexPlaylists>[number];
export type PlaylistResult = Indexed & {
  match?: LibraryEntry;
  pinned: boolean;
};
const searchCache = new WeakMap<LibraryEntry, string>();

function matches(track: LibraryEntry, words: string[]) {
  let text = searchCache.get(track);
  if (!text) {
    text = key(
      [track.title, track.uploader, track.path.split(/[\\/]/).pop()].join(' ')
    );
    searchCache.set(track, text);
  }
  return words.every((word) => text.includes(word));
}

export function browsePlaylists(
  rows: Indexed[],
  { scope, sort, query }: PlaylistBrowse,
  pinned: ReadonlySet<string>,
  language: string
) {
  const words = key(query).split(/\s+/).filter(Boolean);
  const collator = new Intl.Collator(language, {
    sensitivity: 'base',
    numeric: true
  });
  const hits: PlaylistResult[] = [];
  for (const row of rows) {
    if (scope !== 'all' && scope !== row.kind) continue;
    const left = words.filter((word) => !row.name.includes(word));
    const match = left.length
      ? row.tracks.find((t) => matches(t, left))
      : undefined;
    if (left.length && !match) continue;
    hits.push({ ...row, match, pinned: pinned.has(row.entry.id) });
  }
  return hits.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const delta =
      sort === 'recent'
        ? b.modified - a.modified
        : sort === 'duration'
          ? b.seconds - a.seconds
          : sort === 'size'
            ? b.tracks.length - a.tracks.length
            : 0;
    if (delta) return delta;
    if (a.initial !== b.initial) {
      if (a.initial === '#') return 1;
      if (b.initial === '#') return -1;
      return a.initial < b.initial ? -1 : 1;
    }
    return (
      collator.compare(a.name, b.name) || a.entry.id.localeCompare(b.entry.id)
    );
  });
}

export function playlistLetters(rows: PlaylistResult[]) {
  const letters = new Map<string, number>();
  rows.forEach(({ initial, pinned }, index) => {
    if (!pinned && !letters.has(initial)) letters.set(initial, index);
  });
  return letters;
}

export function playlistQueue(visible: LibraryEntry[]) {
  return visible.filter(canPlay).map((t) => t.id);
}
