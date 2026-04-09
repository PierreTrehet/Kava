import { memo, useCallback, useMemo } from "react";
import { formatDistanceToNow } from "date-fns";
import type { Locale } from "date-fns";
import {
  arSA,
  de,
  enUS,
  es,
  fr,
  id as idLocale,
  it,
  ptBR,
  tr,
  zhCN
} from "date-fns/locale";
import {
  CheckCircle2,
  FolderPlus,
  ListMusic,
  PauseCircle,
  PlayCircle,
  XCircle
} from "lucide-react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { Virtuoso } from "react-virtuoso";
import { cn } from "@/lib/cn";
import {
  DEFAULT_LANGUAGE,
  isSupportedLanguage,
  type SupportedLanguage
} from "@/data/languages";
import type { QueueItem } from "./types";

const DATE_LOCALES: Record<SupportedLanguage, Locale> = {
  fr,
  en: enUS,
  es,
  "pt-BR": ptBR,
  de,
  it,
  id: idLocale,
  "zh-Hans": zhCN,
  ar: arSA,
  tr
};

const getStatusBadge = (state: QueueItem["state"], t: TFunction) => {
  switch (state) {
    case "completed":
      return {
        label: t("downloads.queue.status.completed"),
        classes: "border-emerald/30 bg-emerald/10 text-emerald"
      };
    case "paused":
      return {
        label: t("downloads.queue.status.paused"),
        classes: "border-amber-300/60 bg-amber-200/40 text-amber-700"
      };
    case "canceled":
      return {
        label: t("downloads.queue.status.canceled"),
        classes: "border-ink/20 bg-ink/10 text-ink"
      };
    case "error":
      return {
        label: t("downloads.queue.status.error"),
        classes: "border-coral/40 bg-coral/10 text-coral"
      };
    default:
      return {
        label: t("downloads.queue.status.active"),
        classes: "border-emerald/25 bg-mint/40 text-emerald"
      };
  }
};

const renderStatusBadge = (item: QueueItem, t: TFunction) => {
  const variant = getStatusBadge(item.state, t);
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide",
        variant.classes
      )}
    >
      {variant.label}
    </span>
  );
};

const renderSourceBadge = (label: string, t: TFunction) => (
  <span className="inline-flex items-center rounded-full border border-emerald/25 bg-mint/40 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-emerald">
    {t("downloads.queue.badges.source", { source: label })}
  </span>
);

const formatProgress = (item: QueueItem, t: TFunction) => {
  if (item.state === "completed") {
    return "100%";
  }
  if (item.state === "error") {
    return item.errorReason ?? t("downloads.queue.progress.errorFallback");
  }
  if (item.state === "canceled") {
    return item.progress
      ? `${Math.round(item.progress)}%`
      : t("downloads.queue.progress.canceledFallback");
  }
  if (item.state === "paused") {
    return item.progress
      ? `${Math.round(item.progress)}%`
      : t("downloads.queue.progress.pausedFallback");
  }
  if (typeof item.progress === "number") {
    return `${Math.round(item.progress)}%`;
  }
  return "--";
};

export type QueueFilter = "all" | "active" | "paused" | "completed";

type QueueListProps = {
  items: QueueItem[];
  loading?: boolean;
  selectedId?: string | null;
  activeFilter: QueueFilter;
  onSelect: (item: QueueItem) => void;
  onPause: (id: string) => Promise<void> | void;
  onResume: (id: string) => Promise<void> | void;
  onCancel: (id: string) => Promise<void> | void;
  onClean: (id: string) => Promise<void> | void;
  onCleanAll: () => Promise<void> | void;
  onRequestPlaylist?: (item: QueueItem) => void;
  onRequestFolder?: (item: QueueItem) => void;
};

const handleAsync = async (fn: () => Promise<void> | void) => {
  try {
    await fn();
  } catch (error) {
    console.error(error);
  }
};

const renderActionButtons = (
  item: QueueItem,
  handlers: {
    onPause: (id: string) => Promise<void> | void;
    onResume: (id: string) => Promise<void> | void;
    onCancel: (id: string) => Promise<void> | void;
    onClean?: (id: string) => Promise<void> | void;
    onAssociatePlaylist?: (item: QueueItem) => void;
    onAssociateFolder?: (item: QueueItem) => void;
  },
  t: TFunction
) => {
  const buttons: {
    key: string;
    label: string;
    onClick: () => void;
    icon?: JSX.Element;
    srLabel?: string;
  }[] = [];

  if (item.state === "completed" && handlers.onAssociatePlaylist) {
    buttons.push({
      key: "playlist",
      label: "",
      srLabel: t("downloads.queue.actions.associatePlaylist"),
      onClick: () => handlers.onAssociatePlaylist?.(item),
      icon: <ListMusic className="h-4 w-4" strokeWidth={2.2} />
    });
  }

  if (item.state === "completed" && handlers.onAssociateFolder) {
    buttons.push({
      key: "folder",
      label: "",
      srLabel: t("downloads.queue.actions.associateFolder"),
      onClick: () => handlers.onAssociateFolder?.(item),
      icon: <FolderPlus className="h-4 w-4" strokeWidth={2.2} />
    });
  }

  if (
    item.state === "downloading" ||
    item.state === "postprocessing" ||
    item.state === "ready"
  ) {
    buttons.push({
      key: "pause",
      label: t("downloads.queue.actions.pause"),
      onClick: () => handleAsync(() => handlers.onPause(item.id))
    });
  }

  if (item.state === "paused" || item.state === "canceled") {
    buttons.push({
      key: "resume",
      label: t("downloads.queue.actions.resume"),
      onClick: () => handleAsync(() => handlers.onResume(item.id))
    });
  } else if (item.state === "error") {
    buttons.push({
      key: "retry",
      label: t("downloads.queue.actions.retry"),
      onClick: () => handleAsync(() => handlers.onResume(item.id))
    });
  }

  if (item.state !== "completed" && item.state !== "canceled") {
    buttons.push({
      key: "cancel",
      label: t("downloads.queue.actions.cancel"),
      onClick: () => handleAsync(() => handlers.onCancel(item.id))
    });
  }

  if (
    (item.state === "completed" || item.state === "canceled") &&
    handlers.onClean
  ) {
    buttons.push({
      key: "remove",
      label: t("downloads.queue.actions.remove"),
      onClick: () => handleAsync(() => handlers.onClean?.(item.id))
    });
  }

  if (buttons.length === 0) {
    return t("downloads.queue.noActions");
  }

  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {buttons.map((button) => {
        const iconOnly = Boolean(button.icon) && !button.label;
        return (
          <button
            key={button.key}
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              button.onClick();
            }}
            className={cn(
              "rounded-full border border-emerald/20 bg-white/80 text-xs font-semibold text-emerald transition hover:border-emerald/35 hover:bg-mint/25",
              iconOnly
                ? "flex h-10 w-10 items-center justify-center"
                : "px-3.5 py-2"
            )}
            aria-label={button.srLabel}
          >
            {button.icon ? button.icon : button.label}
          </button>
        );
      })}
    </div>
  );
};

type QueueListRowProps = {
  item: QueueItem;
  selected: boolean;
  formatQueueDate: (timestamp: number) => string;
  onSelect: (item: QueueItem) => void;
  onPause: (id: string) => Promise<void> | void;
  onResume: (id: string) => Promise<void> | void;
  onCancel: (id: string) => Promise<void> | void;
  onClean: (id: string) => Promise<void> | void;
  onRequestPlaylist?: (item: QueueItem) => void;
  onRequestFolder?: (item: QueueItem) => void;
};

const QueueListRow = memo(function QueueListRow({
  item,
  selected,
  formatQueueDate,
  onSelect,
  onPause,
  onResume,
  onCancel,
  onClean,
  onRequestPlaylist,
  onRequestFolder
}: QueueListRowProps) {
  const { t } = useTranslation();
  const metaTitle = item.meta?.title ?? item.url;
  const metaUploader = item.meta?.uploader;
  const progressValue =
    item.state === "completed"
      ? 100
      : Math.max(0, Math.min(item.progress ?? 0, 100));
  const thumb = item.meta?.thumbUrl;

  return (
    <div className="px-0.5 pb-3">
      <article
        onClick={() => onSelect(item)}
        className={cn(
          "cursor-pointer rounded-[28px] border p-4 transition shadow-card",
          "border-emerald/10 bg-[linear-gradient(180deg,rgba(255,255,255,0.95),rgba(231,243,236,0.88))] hover:border-emerald/20 hover:bg-white",
          selected && "border-emerald/30 ring-2 ring-emerald/15"
        )}
      >
        <div className="flex flex-col gap-4 xl:flex-row xl:items-center">
          <div className="flex min-w-0 flex-1 items-center gap-4">
            <div className="h-24 w-24 shrink-0 overflow-hidden rounded-[22px] bg-mint/40">
              {thumb ? (
                <img
                  src={thumb}
                  alt={metaTitle}
                  className="h-full w-full object-cover object-center [image-rendering:auto]"
                  loading="lazy"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center text-2xl font-bold text-emerald/55">
                  {metaTitle.slice(0, 1).toUpperCase()}
                </div>
              )}
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {renderStatusBadge(item, t)}
                {renderSourceBadge(item.sourceLabel, t)}
                <span className="rounded-full border border-emerald/10 bg-white/80 px-2.5 py-1 font-semibold uppercase tracking-wide text-ink/55">
                  {item.format.toUpperCase?.() ?? item.format}
                </span>
                {item.playlistName ? (
                  <span className="inline-flex items-center rounded-full border border-emerald/15 bg-emerald/10 px-2.5 py-1 font-semibold uppercase tracking-wide text-emerald">
                    {t("downloads.queue.badges.playlist", {
                      name: item.playlistName
                    })}
                  </span>
                ) : null}
                {item.folderName ? (
                  <span className="inline-flex items-center rounded-full border border-ink/10 bg-ink/5 px-2.5 py-1 font-semibold uppercase tracking-wide text-ink/70">
                    {t("downloads.queue.badges.folder", {
                      name: item.folderName
                    })}
                  </span>
                ) : null}
              </div>

              <h3 className="mt-3 truncate text-lg font-semibold text-ink">
                {metaTitle}
              </h3>
              <p className="truncate text-sm text-ink/58">
                {metaUploader || item.url}
              </p>

              <div className="mt-4 space-y-2">
                <div className="h-2 overflow-hidden rounded-full bg-emerald/10">
                  <div
                    className="h-full rounded-full bg-[linear-gradient(90deg,#1d6b4f,#e6b34a)] transition-all"
                    style={{ width: `${progressValue}%` }}
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-ink/58">
                  <span>{formatProgress(item, t)}</span>
                  <span>
                    {item.rateKBps ? `${item.rateKBps} kB/s` : "--"}
                    {item.etaSec ? ` • ${item.etaSec}s` : ""}
                  </span>
                  <span>{formatQueueDate(item.createdAt)}</span>
                </div>
                {item.playlistProgress ? (
                  <p className="text-xs text-emerald/70">
                    {t("downloads.queue.progress.playlist", {
                      done: item.playlistProgress.done,
                      total: item.playlistProgress.total
                    })}
                  </p>
                ) : null}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 xl:w-[190px] xl:justify-end">
            {item.state === "completed" ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald/15 bg-emerald/10 px-3 py-2 text-xs font-semibold text-emerald">
                <CheckCircle2 className="h-4 w-4" strokeWidth={2.1} />
                {t("downloads.queue.status.completed")}
              </span>
            ) : null}
            {item.state === "paused" ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-300/40 bg-amber-100/80 px-3 py-2 text-xs font-semibold text-amber-800">
                <PauseCircle className="h-4 w-4" strokeWidth={2.1} />
                {t("downloads.queue.status.paused")}
              </span>
            ) : null}
            {item.state === "error" ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-coral/20 bg-coral/10 px-3 py-2 text-xs font-semibold text-coral">
                <XCircle className="h-4 w-4" strokeWidth={2.1} />
                {t("common.states.error")}
              </span>
            ) : null}
            {item.state === "downloading" || item.state === "postprocessing" ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald/15 bg-mint/50 px-3 py-2 text-xs font-semibold text-emerald">
                <PlayCircle className="h-4 w-4" strokeWidth={2.1} />
                {t("downloads.queue.status.active")}
              </span>
            ) : null}

            {renderActionButtons(
              item,
              {
                onPause,
                onResume,
                onCancel,
                onClean,
                onAssociatePlaylist: onRequestPlaylist,
                onAssociateFolder: onRequestFolder
              },
              t
            )}
          </div>
        </div>
      </article>
    </div>
  );
});

export function QueueList({
  items,
  loading = false,
  selectedId,
  activeFilter,
  onSelect,
  onPause,
  onResume,
  onCancel,
  onClean,
  onCleanAll,
  onRequestPlaylist,
  onRequestFolder
}: QueueListProps) {
  const { t, i18n } = useTranslation();
  const language = isSupportedLanguage(i18n.language)
    ? (i18n.language as SupportedLanguage)
    : DEFAULT_LANGUAGE;
  const dateLocale = DATE_LOCALES[language] ?? fr;
  const formatQueueDate = useCallback(
    (timestamp: number) =>
      formatDistanceToNow(new Date(timestamp), {
        addSuffix: true,
        locale: dateLocale
      }),
    [dateLocale]
  );

  const visibleItems = useMemo(
    () =>
      items.filter((item) => {
        if (activeFilter === "all") {
          return true;
        }
        if (activeFilter === "active") {
          return [
            "queued",
            "analyzing",
            "ready",
            "downloading",
            "postprocessing"
          ].includes(item.state);
        }
        if (activeFilter === "paused") {
          return item.state === "paused";
        }
        return ["completed", "canceled", "error"].includes(item.state);
      }),
    [activeFilter, items]
  );

  const hasCompleted = items.some((item) =>
    ["completed", "canceled", "error"].includes(item.state)
  );

  if (loading && visibleItems.length === 0) {
    return (
      <div className="rounded-[26px] border border-dashed border-emerald/18 bg-mint/20 px-4 py-10 text-center text-sm text-emerald/70">
        {t("common.states.loading")}
      </div>
    );
  }

  if (!loading && visibleItems.length === 0) {
    return (
      <div className="rounded-[26px] border border-dashed border-emerald/18 bg-mint/20 px-4 py-10 text-center text-sm text-emerald/70">
        {t("downloads.queue.empty")}
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1">
        <Virtuoso
          className="h-full min-h-0 pr-1"
          style={{ height: "100%" }}
          data={visibleItems}
          computeItemKey={(_, item) => item.id}
          increaseViewportBy={{ top: 240, bottom: 640 }}
          overscan={400}
          itemContent={(_, item) => (
            <QueueListRow
              item={item}
              selected={item.id === selectedId}
              formatQueueDate={formatQueueDate}
              onSelect={onSelect}
              onPause={onPause}
              onResume={onResume}
              onCancel={onCancel}
              onClean={onClean}
              onRequestPlaylist={onRequestPlaylist}
              onRequestFolder={onRequestFolder}
            />
          )}
        />
      </div>

      {hasCompleted && activeFilter !== "active" ? (
        <div className="flex justify-end pt-2">
          <button
            type="button"
            onClick={() => handleAsync(onCleanAll)}
            className="rounded-full border border-emerald/20 bg-white/85 px-4 py-2 text-xs font-semibold text-emerald transition hover:border-emerald/35 hover:bg-mint/30"
          >
            {t("downloads.queue.actions.cleanCompleted")}
          </button>
        </div>
      ) : null}
    </div>
  );
}
