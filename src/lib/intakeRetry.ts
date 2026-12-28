import type {
  AnalyzeMeta,
  DownloadFormat,
  PlaylistEntrySummary,
  QueueItem,
  StandardChoice
} from '../pages/Downloads/types';
import { stablePage } from './hybrid.ts';
import { blockedEntry } from './collections.ts';

export type RetryMember = { videoId?: string | null; url?: string | null };
export type RetryIntent = {
  scope: 'single' | 'part' | 'collection';
  job: string;
  kind: 'video' | 'audio';
  format: DownloadFormat;
  videoId?: string;
  url: string;
  folderId?: string;
  playlistId?: string;
};
export type RetryInfo = Pick<RetryIntent, 'job' | 'kind' | 'format'> & {
  part?: number;
  selection?: boolean[];
  missing?: number;
};

export function retryIntent(item: QueueItem): RetryIntent {
  return {
    job: item.id,
    scope: item.playlistProgress
      ? 'collection'
      : item.partSelection
        ? 'part'
        : 'single',
    videoId: item.meta?.videoId === item.id ? undefined : item.meta?.videoId,
    kind: item.kind,
    format: item.format,
    url: item.requestUrl || item.url,
    folderId: item.folderId,
    playlistId: item.playlistId
  };
}

export function retryChoice(
  choices: StandardChoice[],
  intent: Pick<RetryIntent, 'kind' | 'format'>
) {
  const matching = choices.filter((c) => c.kind === intent.kind);
  const exact = matching.find(
    ({ plan }) =>
      (
        plan.audioOutputFormat ??
        plan.format.displayExt ??
        plan.format.containerExt
      )?.toLowerCase() === intent.format
  );
  return exact?.id ?? matching[0]?.id ?? null;
}

// A title or position alone cannot identify a post after reordering. An
// unambiguous source ID wins. If it is repeated, require a durable entry URL.
function matchRows(
  rows: PlaylistEntrySummary[],
  parent: string,
  previous: RetryMember[]
) {
  const page = stablePage(parent);
  const ids = new Map<string, number[]>(),
    urls = new Map<string, number[]>();
  const append = (table: Map<string, number[]>, key: string, index: number) => {
    const list = table.get(key);
    if (list) list.push(index);
    else table.set(key, [index]);
  };
  rows.forEach((entry, i) => {
    if (entry.videoId) append(ids, entry.videoId, i);
    const url = stablePage(entry.url);
    if (url && url !== page) append(urls, url, i);
  });
  const selected = rows.map(() => false);
  let found = 0;
  for (const item of previous) {
    const byId = item.videoId ? ids.get(item.videoId) : undefined;
    const byUrl = urls.get(stablePage(item.url) ?? '');
    const index =
      byId?.length === 1 ? byId[0] : byUrl?.length === 1 ? byUrl[0] : undefined;
    if (index === undefined || selected[index] || blockedEntry(rows[index]))
      continue;
    if (item.videoId && item.videoId !== rows[index].videoId) continue;
    selected[index] = true;
    found++;
  }
  return { selected, missing: previous.length - found };
}

export function restoreRetry(
  meta: AnalyzeMeta,
  intent: RetryIntent,
  previous: RetryMember[] = []
): AnalyzeMeta | undefined {
  const retry: RetryInfo = {
    job: intent.job,
    kind: intent.kind,
    format: intent.format
  };
  if (!meta.playlist)
    return intent.scope === 'single' ? { ...meta, retry } : undefined;
  if (intent.scope !== 'part') {
    const { selected, missing } = matchRows(
      meta.playlist.entries,
      intent.url,
      previous
    );
    return { ...meta, retry: { ...retry, selection: selected, missing } };
  }
  if (!intent.videoId) return;
  const { selected } = matchRows(meta.playlist.entries, intent.url, [
    { videoId: intent.videoId }
  ]);
  const entry = meta.playlist.entries[selected.indexOf(true)];
  if (!entry?.index || !Number.isSafeInteger(entry.index) || entry.index < 1)
    return;
  const single = entry.formats?.some(
    (f) => !f.isDrm && ['audio', 'progressive', 'video'].includes(f.kind)
  );
  // Flat metadata sometimes omits every per-entry stream. Preserve the
  // single-entry quality dialog but submit one independent track to Kava.
  return {
    ...meta,
    kind: single ? 'single' : 'playlist',
    url: intent.url,
    videoId: entry.videoId,
    title: entry.title,
    uploader: entry.uploader ?? meta.uploader,
    thumbUrl: entry.thumbUrl,
    duration: entry.duration,
    playlist: single
      ? undefined
      : { ...meta.playlist, count: 1, entries: [entry] },
    formats: entry.formats ?? [],
    retry: { ...retry, part: entry.index }
  };
}
