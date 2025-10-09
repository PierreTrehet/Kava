import { cn } from "@/lib/cn";
import { Pause, Play, MoreHorizontal } from "lucide-react";
import type { QueueItem } from "./types";

const formatDuration = (seconds?: number) => {
  if (!seconds) {
    return "--";
  }
  const minutes = Math.floor(seconds / 60);
  const remaining = seconds % 60;
  return `${minutes}:${remaining.toString().padStart(2, "0")}`;
};

const formatRate = (value?: number) => {
  if (!value) {
    return "--";
  }
  if (value >= 1000) {
    return `${(value / 1000).toFixed(1)} MB/s`;
  }
  return `${Math.round(value)} kB/s`;
};

type DownloadCardProps = {
  item: QueueItem;
  selected?: boolean;
  onSelect: () => void;
  onPause: () => void;
  onResume: () => void;
  onCancel: () => void;
};

export function DownloadCard({ item, selected = false, onSelect, onPause, onResume, onCancel }: DownloadCardProps) {
  const { meta, state, progress = 0 } = item;
  const isDownloading = state === "downloading" || state === "postprocessing";
  const isPaused = state === "paused";
  const isInactive = state === "completed" || state === "error";
  const shouldPause = isDownloading && !isPaused;
  const PrimaryIcon = shouldPause ? Pause : Play;

  const handleCardClick = () => onSelect();

  const progressLabel = `${Math.round(progress)}%`;

  return (
    <article
      onClick={handleCardClick}
      className={cn(
        "group flex cursor-pointer items-center gap-4 rounded-xl bg-white/70 p-4 text-ink shadow-soft transition-transform duration-200 hover:-translate-y-[2px] hover:shadow-lg",
        selected && "ring-2 ring-emerald/40"
      )}
    >
      <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-mint/50">
        {meta?.thumbUrl ? (
          <img src={meta.thumbUrl} alt="Thumbnail" className="h-full w-full object-cover" loading="lazy" />
        ) : (
          <span className="text-lg font-semibold text-emerald/80">{(meta?.title ?? "?").slice(0, 2).toUpperCase()}</span>
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <div className="min-w-0">
            <p className="truncate text-base font-semibold text-ink">{meta?.title ?? item.url}</p>
            <p className="truncate text-sm text-ink/70">{meta?.uploader ?? "Inconnu"}</p>
          </div>
          <div className="flex items-center gap-3 text-sm text-emerald/70">
            <span
              className={cn(
                "rounded-full px-3 py-1 font-semibold",
                isDownloading ? "bg-emerald/15 text-emerald" : "bg-mint/40 text-emerald/80"
              )}
            >
              {progressLabel}
            </span>
            <span className="hidden text-emerald/40 sm:inline">•</span>
            <span className="hidden sm:inline">{formatRate(item.rateKBps)}</span>
          </div>
        </div>
        <div className="flex items-center gap-3 text-xs text-ink/60">
          <span className="rounded-full bg-mint/40 px-3 py-1 font-medium text-emerald/80">{item.format.toUpperCase()}</span>
          <span>Durée {formatDuration(meta?.duration)}</span>
          <span>Licence {meta?.license ?? "Unknown"}</span>
        </div>
        <div className="h-2 overflow-hidden rounded-full bg-mint/30">
          <div className="h-full rounded-full bg-emerald/70 transition-[width] duration-300" style={{ width: `${Math.min(progress, 100)}%` }} />
        </div>
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            if (isInactive) {
              return;
            }
            if (shouldPause) {
              onPause();
            } else {
              onResume();
            }
          }}
          className="flex h-10 w-10 items-center justify-center rounded-xl bg-mint/50 text-emerald transition hover:bg-mint/70 disabled:opacity-50"
          disabled={isInactive}
        >
          <PrimaryIcon className="h-5 w-5" strokeWidth={2.2} />
        </button>
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onCancel();
          }}
          className="flex h-10 w-10 items-center justify-center rounded-xl bg-mint/30 text-emerald transition hover:bg-mint/50"
        >
          <MoreHorizontal className="h-5 w-5" strokeWidth={2.2} />
        </button>
      </div>
    </article>
  );
}
