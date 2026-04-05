import { useEffect, useMemo } from "react";
import type { DownloadJob } from "@/lib/ipc";
import { useQueueStore } from "@/store/queueStore";
import demoData from "./demo.json";
import type { DownloadFormat, DownloadState, QueueItem } from "./types";
import { analyzeMedia, enqueueFromUrl } from "./ipc";

const DEMO_ITEMS: QueueItem[] = (demoData as QueueItem[]).map((item) => ({
  ...item,
  rateKBps: item.rateKBps ?? undefined,
  etaSec: item.etaSec ?? undefined
}));

const QUEUE_STATES: DownloadState[] = ["queued", "analyzing", "ready", "paused"];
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
    return "mp4";
  }
  const fmt = job.audio_fmt ?? job.fmt ?? "mp3";
  if (fmt === "aac") {
    return "m4a";
  }
  if (fmt === "opus") {
    return "opus";
  }
  return fmt as DownloadFormat;
};

const toQueueItem = (job: DownloadJob): QueueItem => {
  return {
    id: job.id,
    url: job.webpage_url ?? job.url,
    meta: job.title
      ? {
          videoId: job.video_id ?? job.id,
          url: job.webpage_url ?? job.url,
          title: job.title,
          uploader: job.uploader ?? "Inconnu",
          duration: job.duration_sec ?? 0,
          license: normalizeLicense(job.license_label),
          thumbUrl: undefined
        }
      : undefined,
    format: deriveFormat(job),
    outPath: job.path ?? undefined,
    progress: job.progress,
    rateKBps: job.rate_bps ? Math.round(job.rate_bps / 1000) : undefined,
    etaSec: job.eta_sec ?? undefined,
    state: toDownloadState(job.state),
    createdAt: Date.parse(job.created_at ?? new Date().toISOString()),
    errorReason: job.error ?? undefined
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

  const hasRealData = queueItems.length + activeItems.length + completedItems.length > 0;

  const safePause = hasRealData
    ? pause
    : async () => {
        /* noop demo state */
      };
  const safeResume = hasRealData
    ? resume
    : async () => {
        /* noop demo state */
      };
  const safeCancel = hasRealData
    ? cancel
    : async () => {
        /* noop demo state */
      };
  const safeRemove = hasRealData
    ? remove
    : async () => {
        /* noop demo state */
      };

  return {
    queueItems: hasRealData ? queueItems : DEMO_ITEMS.filter((item) => QUEUE_STATES.includes(item.state)),
    activeItems: hasRealData
      ? activeItems
      : DEMO_ITEMS.filter((item) => ACTIVE_STATES.includes(item.state)),
    completedItems,
    loading,
    error,
    actions: {
      refresh,
      pause: safePause,
      resume: safeResume,
      cancel: safeCancel,
      remove: safeRemove
    }
  };
}

export async function startDownload(url: string, format: DownloadFormat) {
  const meta = await analyzeMedia(url);
  const id = await enqueueFromUrl(url, format);
  return { id, meta };
}
