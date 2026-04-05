import { cn } from "@/lib/cn";
import { Pause, Play, Square } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { LicenseLabel, QueueItem } from "./types";

const LICENSE_LABEL_TRANSLATIONS: Record<LicenseLabel, string> = {
  "Creative Commons": "downloads.card.licenseLabels.creativeCommons",
  Standard: "downloads.card.licenseLabels.standard",
  Unknown: "downloads.card.licenseLabels.unknown"
};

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
  onClean?: () => void;
};

export function DownloadCard({
  item,
  selected = false,
  onSelect,
  onPause,
  onResume,
  onCancel,
  onClean
}: DownloadCardProps) {
  const { t } = useTranslation();
  const { meta, state, progress = 0, playlistProgress } = item;
  const displayThumb = meta?.thumbUrl ?? meta?.playlist?.thumbUrl;
  const isDownloading = state === "downloading" || state === "postprocessing";
  const isQueued = state === "queued" || state === "analyzing" || state === "ready";
  const isPaused = state === "paused";
  const isCanceled = state === "canceled";
  const isError = state === "error";
  const isCompleted = state === "completed";
  const isInactive = isCompleted || isError || isCanceled;
  const showPause = !isPaused && (isDownloading || isQueued);
  const PrimaryIcon = showPause ? Pause : Play;

  const handleCardClick = () => onSelect();

  const licenseLabelKey = (meta?.license ?? "Unknown") as LicenseLabel;
  const licenseLabel = t(LICENSE_LABEL_TRANSLATIONS[licenseLabelKey]);
  let progressLabel: string;
  if (isCanceled) {
    progressLabel = t("downloads.queue.status.canceled");
  } else if (isError) {
    progressLabel = t("downloads.queue.status.error");
  } else if (playlistProgress) {
    progressLabel = t("downloads.card.progress.playlist", {
      done: playlistProgress.done,
      total: playlistProgress.total
    });
  } else {
    progressLabel = t("downloads.card.progress.percent", { value: Math.round(progress) });
  }
  const progressClasses = isCanceled || isError ? "bg-coral/20 text-coral" : isDownloading ? "bg-emerald/15 text-emerald" : "bg-mint/40 text-emerald/80";

  return (
    <article
      onClick={handleCardClick}
      className={cn(
        "group relative flex cursor-pointer items-center gap-4 rounded-xl border border-emerald/20 bg-white p-4 text-ink shadow-soft transition-transform duration-200 hover:-translate-y-[2px] hover:shadow-lg",
        selected && "ring-2 ring-emerald/40"
      )}
    >
      <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-mint/50">
        {displayThumb ? (
          <img src={displayThumb} alt={meta?.title ?? item.url} className="h-full w-full object-cover" loading="lazy" />
        ) : (
          <span className="text-lg font-semibold text-emerald/80">{(meta?.title ?? "?").slice(0, 2).toUpperCase()}</span>
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <div className="min-w-0">
            <p className="truncate text-base font-semibold text-ink">{meta?.title ?? item.url}</p>
            <p className="truncate text-sm text-ink/70">{meta?.uploader ?? t("downloads.detail.meta.unknownUploader")}</p>
          </div>
          <div className="flex items-center gap-3 text-sm text-emerald/70">
            <span
              className={cn(
                "inline-flex min-w-[4.25rem] justify-center rounded-full px-3 py-1 font-semibold",
                progressClasses
              )}
              style={{ fontVariantNumeric: "tabular-nums" }}
            >
              {progressLabel}
            </span>
            <span className="hidden text-emerald/40 sm:inline">•</span>
            <span
              className="hidden sm:inline-flex min-w-[5.5rem] justify-end text-right"
              style={{ fontVariantNumeric: "tabular-nums" }}
            >
              {formatRate(item.rateKBps)}
            </span>
          </div>
        </div>
        <div className="flex items-center gap-3 text-xs text-ink/60">
          <span className="rounded-full bg-mint/40 px-3 py-1 font-medium text-emerald/80">{item.format.toUpperCase()}</span>
          {meta?.kind === "playlist" ? (
            <span>
              {playlistProgress
                ? t("downloads.card.playlistProgress", {
                    done: playlistProgress.done,
                    total: playlistProgress.total
                  })
                : t("downloads.card.playlistCount", {
                    count: meta.playlist?.count ?? 0
                  })}
            </span>
          ) : (
            <span>{t("downloads.card.duration", { duration: formatDuration(meta?.duration) })}</span>
          )}
          <span>{t("downloads.card.license", { license: licenseLabel })}</span>
        </div>
        <div className="h-2 overflow-hidden rounded-full bg-mint/30">
          <div className="h-full rounded-full bg-emerald/70 transition-[width] duration-300" style={{ width: `${Math.min(progress, 100)}%` }} />
        </div>
      </div>
      <div className="flex items-center gap-2">
        {isCompleted && onClean ? (
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onClean();
            }}
            className="flex h-10 items-center justify-center rounded-xl bg-mint/40 px-4 text-sm font-semibold text-emerald transition hover:bg-mint/60"
          >
            {t("downloads.queue.actions.cleanCompleted")}
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                if (isInactive) {
                  return;
                }
                if (showPause) {
                  onPause();
                } else {
                  onResume();
                }
              }}
              className="flex h-10 w-10 items-center justify-center rounded-xl bg-mint/50 text-emerald transition hover:bg-mint/70 disabled:opacity-50"
              disabled={isInactive || (!showPause && !isPaused)}
            >
              <PrimaryIcon className="h-5 w-5" strokeWidth={2.2} />
            </button>
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                if (!isInactive) {
                  onCancel();
                }
              }}
              className="flex h-10 w-10 items-center justify-center rounded-xl bg-mint/30 text-emerald transition hover:bg-mint/50 disabled:opacity-40"
              disabled={isInactive}
            >
              <Square className="h-5 w-5" strokeWidth={2.2} />
            </button>
          </>
        )}
      </div>
    </article>
  );
}
