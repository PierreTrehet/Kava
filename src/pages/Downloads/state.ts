import { useShallow } from 'zustand/react/shallow';
import { useEffect, useMemo } from 'react';
import type { DownloadJob } from '@/lib/ipc';
import { usePlaylistNames } from '@/store/playlistStore';
import { useQueueStore } from '@/store/queueStore';
import type {
  AnalyzeMeta,
  DownloadFormat,
  DownloadState,
  QueueItem
} from './types';
import { enqueueWithFormat } from './ipc';
import { resolveSourceLabel } from '@/lib/sourceLabels';

const QUEUE_STATES: DownloadState[] = [
  'queued',
  'analyzing',
  'ready',
  'paused',
  'canceled',
  'error'
];
const ACTIVE_STATES: DownloadState[] = ['downloading', 'postprocessing'];

export type SortKey = 'title' | 'uploader' | 'createdAt';

const SORT_COMPARE: Record<SortKey, (a: QueueItem, b: QueueItem) => number> = {
  title: (a, b) => (a.meta?.title ?? '').localeCompare(b.meta?.title ?? ''),
  uploader: (a, b) =>
    (a.meta?.uploader ?? '').localeCompare(b.meta?.uploader ?? ''),
  createdAt: (a, b) => b.createdAt - a.createdAt
};

const normalizeLicense = (label?: string | null) => {
  if (!label) {
    return 'Unknown' as const;
  }
  const key = label.trim().toLowerCase();
  if (key.includes('creative') || key.startsWith('cc')) {
    return 'Creative Commons' as const;
  }
  if (key.includes('standard')) {
    return 'Standard' as const;
  }
  return 'Unknown' as const;
};

const toDownloadState = (state: DownloadJob['state']): DownloadState => {
  switch (state) {
    case 'queued':
      return 'queued';
    case 'probing':
      return 'analyzing';
    case 'downloading':
      return 'downloading';
    case 'postproc':
      return 'postprocessing';
    case 'done':
      return 'completed';
    case 'error':
      return 'error';
    case 'paused':
      return 'paused';
    default:
      return 'queued';
  }
};

const deriveFormat = (job: DownloadJob): DownloadFormat => {
  if (job.target === 'video') {
    const candidate =
      job.video_fmt ??
      (job.fmt && !job.fmt.includes('+') ? job.fmt : undefined);
    const fmt =
      typeof candidate === 'string' ? candidate.toLowerCase() : undefined;
    if (fmt) {
      if (fmt.includes('mkv')) {
        return 'mkv';
      }
      if (fmt.includes('webm')) {
        return 'webm';
      }
      if (fmt.includes('mp4')) {
        return 'mp4';
      }
    }
    return 'mp4';
  }

  const rawFmt =
    job.audio_fmt ??
    (job.fmt && !job.fmt.includes('+') ? job.fmt : undefined) ??
    'mp3';
  const fmt = typeof rawFmt === 'string' ? rawFmt.toLowerCase() : 'mp3';
  if (fmt === 'aac') {
    return 'm4a';
  }
  if (fmt === 'opus') {
    return 'opus';
  }
  return fmt as DownloadFormat;
};

const mappedJobs = new WeakMap<DownloadJob, QueueItem>();

const toQueueItem = (job: DownloadJob): QueueItem => {
  const cached = mappedJobs.get(job);
  if (cached) return cached;
  const state =
    job.error === 'INTERRUPTED' ? 'canceled' : toDownloadState(job.state);
  const isPlaylist = (job.playlist_total ?? 0) > 0;
  const playlistTotal = job.playlist_total ?? 0;
  const playlistCompleted = job.playlist_completed ?? 0;
  const sourceLabel = resolveSourceLabel(
    job.source,
    job.webpage_url ?? job.url
  );

  const mapped: QueueItem = {
    id: job.id,
    url: job.webpage_url ?? job.url,
    requestUrl: job.url,
    partSelection: job.playlist_items ?? undefined,
    meta: job.title
      ? {
          kind: isPlaylist ? 'playlist' : 'single',
          videoId: job.video_id ?? job.id,
          url: job.webpage_url ?? job.url,
          source: job.source,
          title: job.title,
          uploader: job.uploader ?? '',
          duration: job.duration_sec ?? 0,
          license: normalizeLicense(job.license_label),
          thumbUrl: job.thumb_url ?? undefined,
          formats: [],
          playlist: isPlaylist
            ? {
                id: job.video_id ?? job.id,
                title: job.title,
                source: job.source,
                count: playlistTotal,
                entries: [],
                uploader: job.uploader ?? undefined,
                thumbUrl: job.thumb_url ?? undefined
              }
            : undefined
        }
      : undefined,
    format: deriveFormat(job),
    kind: job.target,
    outPath: job.path ?? undefined,
    sizeBytes: job.size_bytes ?? undefined,
    progress: job.progress,
    rateKBps: job.rate_bps ? Math.round(job.rate_bps / 1000) : undefined,
    etaSec: job.eta_sec ?? undefined,
    state: state,
    createdAt: Date.parse(job.created_at ?? new Date().toISOString()),
    errorReason: job.error ?? undefined,
    sourceLabel,
    playlistProgress: isPlaylist
      ? {
          done: Math.min(playlistCompleted, playlistTotal),
          total: playlistTotal
        }
      : undefined,
    playlistId: job.playlist_id ?? undefined,
    playlistName: job.playlist_name ?? undefined,
    folderId: job.folder_id ?? undefined,
    folderName: job.folder_name ?? undefined,
    folderPath: job.folder_path ?? undefined,
    folderKind: job.folder_kind as QueueItem['folderKind'] | undefined
  };
  mappedJobs.set(job, mapped);
  return mapped;
};

const sortItems = (items: QueueItem[], sortKey: SortKey) => {
  const compare = SORT_COMPARE[sortKey];
  return [...items].sort(compare);
};

export function useDownloadsState(sortKey: SortKey) {
  const { jobs, loading, error, refresh, pause, resume, cancel, remove } =
    useQueueStore(
      useShallow((state) => ({
        jobs: state.jobs,
        loading: state.loading,
        error: state.error,
        refresh: state.refresh,
        pause: state.pause,
        resume: state.resume,
        cancel: state.cancel,
        remove: state.remove
      }))
    );

  useEffect(() => {
    refresh().catch((err) => console.error('downloads: refresh failed', err));
  }, [refresh]);

  const memberships = usePlaylistNames();
  const items = useMemo(
    () =>
      jobs.map((job) => {
        const item = toQueueItem(job);
        item.playlistName = memberships.get(item.id) ?? item.playlistName;
        return item;
      }),
    [jobs, memberships]
  );
  const sorted = useMemo(() => sortItems(items, sortKey), [items, sortKey]);

  const queueItems = useMemo(
    () => sorted.filter((item) => QUEUE_STATES.includes(item.state)),
    [sorted]
  );
  const activeItems = useMemo(
    () => sorted.filter((item) => ACTIVE_STATES.includes(item.state)),
    [sorted]
  );

  return {
    timelineItems: sorted,
    queueItems,
    activeItems,
    loading,
    error,
    actions: {
      refresh,
      pause,
      resume,
      cancel,
      remove
    }
  };
}

export function enqueueDownloadRequest(options: {
  playlistId?: string;
  folderId?: string;
  url: string;
  formatSelector: string;
  target: 'audio' | 'video';
  audioFmt?: string;
  videoFmt?: string;
  meta?: AnalyzeMeta;
  source?: AnalyzeMeta['source'];
}) {
  return enqueueWithFormat({
    url: options.url,
    playlistId: options.playlistId,
    folderId: options.folderId,
    formatSelector: options.formatSelector,
    target: options.target,
    audioFmt: options.audioFmt,
    videoFmt: options.videoFmt,
    meta: options.meta,
    source: options.source ?? options.meta?.source
  });
}
