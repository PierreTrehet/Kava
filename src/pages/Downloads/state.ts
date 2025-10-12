import { useEffect, useMemo } from "react";
import type { DownloadJob } from "@/lib/ipc";
import { useQueueStore } from "@/store/queueStore";
import type { AnalyzeMeta, DownloadFormat, DownloadState, QueueItem } from "./types";
import { enqueueWithFormat } from "./ipc";
import { PLATFORM_ENTRIES } from "@/data/platforms";

const QUEUE_STATES: DownloadState[] = ["queued", "analyzing", "ready", "paused", "canceled", "error"];
const ACTIVE_STATES: DownloadState[] = ["downloading", "postprocessing"];
const COMPLETED_STATES: DownloadState[] = ["completed"];

export type SortKey = "title" | "uploader" | "createdAt";

const SORT_COMPARE: Record<SortKey, (a: QueueItem, b: QueueItem) => number> = {
  title: (a, b) => (a.meta?.title ?? "").localeCompare(b.meta?.title ?? ""),
  uploader: (a, b) => (a.meta?.uploader ?? "").localeCompare(b.meta?.uploader ?? ""),
  createdAt: (a, b) => b.createdAt - a.createdAt
};

const normalizeLicense = (label?: string | null) => {
  if (!label) {
    return "Unknown" as const;
  }
  const key = label.trim().toLowerCase();
  if (key.includes("creative") || key.startsWith("cc")) {
    return "Creative Commons" as const;
  }
  if (key.includes("standard")) {
    return "Standard" as const;
  }
  return "Unknown" as const;
};

const toDownloadState = (state: DownloadJob["state"]): DownloadState => {
  switch (state) {
    case "queued":
      return "queued";
    case "probing":
      return "analyzing";
    case "downloading":
      return "downloading";
    case "postproc":
      return "postprocessing";
    case "done":
      return "completed";
    case "error":
      return "error";
    case "paused":
      return "paused";
    default:
      return "queued";
  }
};

const deriveFormat = (job: DownloadJob): DownloadFormat => {
  if (job.target === "video") {
    const candidate = job.video_fmt ?? (job.fmt && !job.fmt.includes("+") ? job.fmt : undefined);
    const fmt = typeof candidate === "string" ? candidate.toLowerCase() : undefined;
    if (fmt) {
      if (fmt.includes("mkv")) {
        return "mkv";
      }
      if (fmt.includes("webm")) {
        return "webm";
      }
      if (fmt.includes("mp4")) {
        return "mp4";
      }
    }
    return "mp4";
  }

  const rawFmt = job.audio_fmt ?? (job.fmt && !job.fmt.includes("+") ? job.fmt : undefined) ?? "mp3";
  const fmt = typeof rawFmt === "string" ? rawFmt.toLowerCase() : "mp3";
  if (fmt === "aac") {
    return "m4a";
  }
  if (fmt === "opus") {
    return "opus";
  }
  return fmt as DownloadFormat;
};

const GENERIC_TOKENS = new Set(["video", "videos", "live", "music", "news", "player", "media", "radio", "tv"]);

type PlatformPattern = {
  label: string;
  tokens: string[];
};

const normalizeToken = (value: string) => value.replace(/[^a-z0-9]+/g, "");

const PLATFORM_LOOKUP = new Map<string, string>();
const PLATFORM_PATTERNS: PlatformPattern[] = PLATFORM_ENTRIES.map((entry) => {
  PLATFORM_LOOKUP.set(entry.id.toLowerCase(), entry.name);
  const baseTokens = new Set<string>();
  baseTokens.add(entry.id.toLowerCase());
  baseTokens.add(entry.id.replace(/-/g, "").toLowerCase());
  baseTokens.add(normalizeToken(entry.name.toLowerCase()));

  const tokens = Array.from(baseTokens).filter((token) => token.length >= 3 && !GENERIC_TOKENS.has(token));
  return {
    label: entry.name,
    tokens
  };
}).filter((pattern) => pattern.tokens.length > 0);

const detectSourceFromUrl = (url: string | undefined): string => {
  if (!url) {
    return "Inconnue";
  }

  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    const normalizedUrl = url.toLowerCase();

    const matched = PLATFORM_PATTERNS.find((pattern) =>
      pattern.tokens.some((token) => token.length >= 3 && (host.includes(token) || normalizedUrl.includes(token)))
    );

    if (matched) {
      return matched.label;
    }
  } catch (error) {
    console.warn("downloads: source detection failed", error);
  }

  return "Inconnue";
};

const resolveSourceLabel = (job: DownloadJob): string => {
  if (job.source && job.source !== "unknown") {
    const normalized = job.source.toLowerCase();
    const mapped = PLATFORM_LOOKUP.get(normalized) || PLATFORM_LOOKUP.get(normalizeToken(normalized));
    if (mapped) {
      return mapped;
    }
  }
  return detectSourceFromUrl(job.webpage_url ?? job.url);
};

const toQueueItem = (job: DownloadJob): QueueItem => {
  const state = job.error === "INTERRUPTED" ? "canceled" : toDownloadState(job.state);
  const isPlaylist = (job.playlist_total ?? 0) > 0;
  const playlistTotal = job.playlist_total ?? 0;
  const playlistCompleted = job.playlist_completed ?? 0;
  const sourceLabel = resolveSourceLabel(job);

  return {
    id: job.id,
    url: job.webpage_url ?? job.url,
    meta: job.title
      ? {
          kind: isPlaylist ? "playlist" : "single",
          videoId: job.video_id ?? job.id,
          url: job.webpage_url ?? job.url,
          source: job.source,
          title: job.title,
          uploader: job.uploader ?? "Inconnu",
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
    folderKind: job.folder_kind as QueueItem["folderKind"] | undefined
  };
};

const sortItems = (items: QueueItem[], sortKey: SortKey) => {
  const compare = SORT_COMPARE[sortKey];
  return [...items].sort(compare);
};

export function useDownloadsState(sortKey: SortKey) {
  const {
    jobs,
    loading,
    error,
    refresh,
    pause,
    resume,
    cancel,
    remove
  } = useQueueStore((state) => ({
    jobs: state.jobs,
    loading: state.loading,
    error: state.error,
    refresh: state.refresh,
    pause: state.pause,
    resume: state.resume,
    cancel: state.cancel,
    remove: state.remove
  }));

  useEffect(() => {
    refresh().catch((err) => console.error("downloads: refresh failed", err));
  }, [refresh]);

  const items = useMemo(() => jobs.map(toQueueItem), [jobs]);
  const sorted = useMemo(() => sortItems(items, sortKey), [items, sortKey]);

  const queueItems = useMemo(
    () => sorted.filter((item) => QUEUE_STATES.includes(item.state)),
    [sorted]
  );
  const activeItems = useMemo(
    () => sorted.filter((item) => ACTIVE_STATES.includes(item.state)),
    [sorted]
  );
  const completedItems = useMemo(
    () => sorted.filter((item) => COMPLETED_STATES.includes(item.state)),
    [sorted]
  );

  return {
    queueItems,
    activeItems,
    completedItems,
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
  url: string;
  formatSelector: string;
  target: "audio" | "video";
  audioFmt?: string;
  videoFmt?: string;
  meta?: AnalyzeMeta;
  source?: AnalyzeMeta["source"];
}) {
  return enqueueWithFormat({
    url: options.url,
    formatSelector: options.formatSelector,
    target: options.target,
    audioFmt: options.audioFmt,
    videoFmt: options.videoFmt,
    meta: options.meta,
    source: options.source ?? options.meta?.source
  });
}
