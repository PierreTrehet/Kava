import { invokeCommand } from './invokeCommand';
import { transferText } from './intakeText';
import { matchCopy, stablePage, type Fallback } from './hybrid';
import {
  useLibraryStore,
  mapLibraryItemDtoToEntry,
  type LibraryEntry
} from '@/store/libraryStore';
import { usePlaylistStore } from '@/store/playlistStore';
import { useQueueStore } from '@/store/queueStore';
import { startMedia, useVideoStore } from '@/store/videoStore';
import { bindPreview } from '@/store/streamPreview';
import { retainNetworkTracks } from './networkPlayback';
import type { AnalyzeMeta, DownloadPlan } from '@/pages/Downloads/types';
import { adaptivePlan } from '@/pages/Downloads/videoPlan';
import { chooseHeight, estimateSelection } from './hybrid';

export type Destination = { playlistId?: string; folderId?: string };
export type Profile = Destination & {
  id: string;
  name: string;
  kind: 'audio' | 'video';
  height?: number;
  bitrate?: number;
  format: string;
  fallback: Fallback;
};
export type Link = {
  id?: string;
  url: string;
  title: string;
  uploader: string;
  kind: 'audio' | 'video';
  videoId?: string;
  durationSec?: number;
  part?: number;
  artworkPath?: string;
  createdAt?: string;
};
export type SpaceReport = { available: number | null; required: number };
export { messageOf } from './intakeText';

export const getProfiles = () =>
  invokeCommand<Profile[]>('intake_profiles', {}, () => {
    try {
      return JSON.parse(
        localStorage.getItem('kava.profiles') ?? '[]'
      ) as Profile[];
    } catch {
      return [];
    }
  });
export const putProfiles = (items: Profile[]) =>
  invokeCommand<void>('intake_save_profiles', { items }, () =>
    localStorage.setItem('kava.profiles', JSON.stringify(items))
  );
export const checkSpace = (
  kind: Link['kind'],
  folderId?: string,
  bytes = 0,
  merging = false
) =>
  invokeCommand<SpaceReport>(
    'intake_space',
    { kind, folderId, bytes, merging },
    () => ({
      available: null,
      required: Math.ceil(bytes * (merging ? 2.1 : 1.05))
    })
  );

export function profilePlan(
  meta: AnalyzeMeta,
  profile: Profile
): DownloadPlan | undefined {
  const formats = meta.formats.filter((f) => !f.isDrm);
  const audio = formats
    .filter((f) => f.kind === 'audio')
    .sort((a, b) => (b.abr || b.tbr || 0) - (a.abr || a.tbr || 0));
  if (profile.kind === 'audio') {
    if (profile.format === 'original')
      return audio.length ? { format: audio[0] } : undefined;
    const match = audio.find((f) =>
      [f.displayExt, f.containerExt].includes(profile.format)
    );
    if (
      profile.format === 'mp3' &&
      (audio.length || formats.some((f) => f.kind === 'progressive'))
    ) {
      const source = audio[0] ?? formats.find((f) => f.kind === 'progressive')!;
      return {
        format: {
          ...source,
          kind: 'audio',
          displayExt: 'mp3',
          tbr: source.kind === 'audio' ? source.tbr : undefined
        },
        audioOutputFormat: 'mp3',
        isConversion: true,
        formatSelector: profile.bitrate
          ? 'kava:mp3:' + profile.bitrate
          : 'bestaudio/best'
      };
    }
    if (match) return { format: match };
    if (profile.fallback !== 'strict' && audio.length)
      return { format: audio[0] };
    return;
  }
  const videos = formats.filter(
    (f) => f.kind === 'video' || f.kind === 'progressive'
  );
  const same = videos.filter((f) =>
    [f.displayExt, f.containerExt].includes(profile.format)
  );
  const valid = same.length || profile.fallback === 'strict' ? same : videos;
  const chosen = profile.height
    ? chooseHeight(valid, profile.height, profile.fallback)
    : valid[0];
  if (!chosen) return;
  return chosen.kind === 'video'
    ? adaptivePlan(chosen, audio)
    : { format: chosen };
}
export function cost(meta: AnalyzeMeta, plan: DownloadPlan) {
  const formats = [plan.format];
  if (plan.audioId)
    formats.push(
      meta.formats.find((f) => f.formatId === plan.audioId) ?? {
        kind: 'audio',
        formatId: '',
        isDrm: false
      }
    );
  return estimateSelection(formats);
}

export function candidate(
  meta: AnalyzeMeta,
  kind: Link['kind'],
  url: string,
  part?: number
): Link {
  const page = stablePage(url) ?? stablePage(meta.url);
  if (!page) throw new Error(transferText('temporary'));
  return {
    url: page,
    title: meta.title,
    uploader: meta.uploader || '',
    videoId: meta.videoId || undefined,
    durationSec: meta.duration || undefined,
    part: part ?? meta.retry?.part,
    kind,
    artworkPath: stablePage(meta.thumbUrl) ?? undefined
  };
}
export const entryLink = (entry: LibraryEntry): Link => ({
  url: entry.webpageUrl || '',
  kind: entry.kind,
  part: entry.part,
  title: entry.title,
  uploader: entry.uploader,
  videoId: entry.videoId === entry.id ? undefined : entry.videoId,
  durationSec: entry.durationSec,
  artworkPath: stablePage(entry.artworkPath) ?? undefined
});

export function entryFor(link: Link): LibraryEntry {
  return {
    ...mapLibraryItemDtoToEntry({
      id: link.id || 'preview-' + crypto.randomUUID(),
      webpageUrl: link.url,
      videoId: link.videoId,
      kind: link.kind,
      part: link.part,
      title: link.title,
      uploader: link.uploader,
      source: 'unknown',
      path: '',
      artworkPath: link.artworkPath,
      savedLink: true,
      createdAt: link.createdAt ?? new Date().toISOString(),
      durationSec: link.durationSec
    }),
    preview: !link.id
  };
}

export function findCopy(link: Link, items = useLibraryStore.getState().items) {
  return matchCopy(items, {
    webpageUrl: link.url,
    videoId: link.videoId,
    kind: link.kind,
    part: link.part
  });
}
export function playSource(link: Link, copy?: LibraryEntry) {
  const entry = copy ?? entryFor(link);
  return startMedia(entry, [entry.id]);
}
export async function storeLink(
  link: Link,
  playlistId?: string,
  attachId?: string,
  refresh = true
) {
  const saved = await invokeCommand<Link & { id: string }>(
    'online_save',
    { link, playlistId, attachId },
    (m) => m.saveBrowserLink(link, playlistId, attachId)
  );
  if (refresh) await refreshLibrary();
  return saved;
}
export async function refreshLibrary() {
  await Promise.all([
    useLibraryStore.getState().refreshSnapshot(),
    usePlaylistStore.getState().refresh()
  ]);
}

export async function keepOffline(
  entry: LibraryEntry,
  destination: Destination = {}
) {
  if (entry.phoneStream) throw new Error(transferText('temporary'));
  let id = entry.id;
  if (entry.preview) {
    const link = entryLink(entry);
    const card =
      findCopy(link) ?? entryFor(await storeLink(link, destination.playlistId));
    id = card.id;
    const active = bindPreview(entry, card);
    if (active) {
      retainNetworkTracks(entry.id, active.id);
      if (useVideoStore.getState().current?.id === entry.id)
        useVideoStore.setState({ current: active });
    }
  }
  await invokeCommand('online_offline', { id, ...destination }, (m) =>
    m.enqueueBrowserJob({
      url: entry.webpageUrl!,
      target: entry.kind,
      meta: { title: entry.title },
      ...destination
    })
  );
  await useQueueStore.getState().refresh();
}
export async function replaceSource(
  id: string,
  url: string,
  videoId?: string,
  part?: number
) {
  await invokeCommand('online_replace', { id, url, videoId, part }, (m) =>
    m.updateBrowserLink(id, { webpageUrl: url, videoId, part })
  );
  await refreshLibrary();
}
export async function forgetLink(id: string) {
  await invokeCommand('online_forget', { id }, (m) =>
    m.updateBrowserLink(id, { savedLink: false, webpageUrl: null })
  );
  await refreshLibrary();
}
export async function dropOfflineCopy(item: LibraryEntry) {
  await invokeCommand(
    'online_drop_copy',
    { id: item.id, expectedPath: item.path },
    (m) => m.updateBrowserLink(item.id, { path: '', sizeBytes: null })
  );
  await refreshLibrary();
}
