import { useCallback } from "react";
import { formatDistanceToNow } from "date-fns";
import type { Locale } from "date-fns";
import { arSA, de, enUS, es, fr, id as idLocale, it, ptBR, tr, zhCN } from "date-fns/locale";
import { FolderPlus, ListMusic } from "lucide-react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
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
import { DEFAULT_LANGUAGE, isSupportedLanguage, type SupportedLanguage } from "@/data/languages";

const getStatusBadge = (state: QueueItem["state"], t: TFunction) => {
  switch (state) {
    case "completed":
      return { label: t("downloads.queue.status.completed"), classes: "border-emerald/30 bg-emerald/10 text-emerald" };
    case "paused":
      return { label: t("downloads.queue.status.paused"), classes: "border-amber-300/60 bg-amber-200/40 text-amber-700" };
    case "canceled":
      return { label: t("downloads.queue.status.canceled"), classes: "border-ink/20 bg-ink/10 text-ink" };
    case "error":
      return { label: t("downloads.queue.status.error"), classes: "border-coral/40 bg-coral/10 text-coral" };
    default:
      return { label: t("downloads.queue.status.active"), classes: "border-emerald/25 bg-mint/40 text-emerald" };
  }
};

const renderStatusBadge = (item: QueueItem, t: TFunction) => {
  const variant = getStatusBadge(item.state, t);
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide",
        variant.classes
      )}
    >
      {variant.label}
    </span>
  );
};

const renderSourceBadge = (label: string, t: TFunction) => (
  <span className="inline-flex items-center rounded-full border border-emerald/25 bg-mint/40 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-emerald">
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
    return item.progress ? `${Math.round(item.progress)}%` : t("downloads.queue.progress.canceledFallback");
  }
  if (item.state === "paused") {
    return item.progress ? `${Math.round(item.progress)}%` : t("downloads.queue.progress.pausedFallback");
  }
  if (typeof item.progress === "number") {
    return `${Math.round(item.progress)}%`;
  }
  return "--";
};

type QueueListProps = {
  downloadingItems: QueueItem[];
  completedItems: QueueItem[];
  loading?: boolean;
  selectedId?: string | null;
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
    disabled?: boolean;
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

  if (item.state === "downloading" || item.state === "postprocessing" || item.state === "ready") {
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

  if ((item.state === "completed" || item.state === "canceled") && handlers.onClean) {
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
    <div className="flex flex-wrap items-center gap-2">
      {buttons.map((button) => {
        const iconOnly = Boolean(button.icon) && !button.label;
        return (
          <button
            key={button.key}
            type="button"
            onClick={button.onClick}
            className={cn(
              "rounded-full border border-emerald/30 text-xs font-semibold text-emerald transition hover:bg-emerald/10",
              iconOnly ? "flex h-9 w-9 items-center justify-center" : "px-2.5 py-1"
            )}
            aria-label={button.srLabel}
          >
            {button.icon ? (
              <span className="flex items-center justify-center">
                {button.icon}
                {button.label ? <span className="sr-only">{button.label}</span> : null}
              </span>
            ) : (
              button.label
            )}
          </button>
        );
      })}
    </div>
  );
};

const renderTable = (
  t: TFunction,
  formatQueueDate: (timestamp: number) => string,
  title: string,
  items: QueueItem[],
  emptyMessage: string,
  loading: boolean,
  selectedId: string | null | undefined,
  onSelect: (item: QueueItem) => void,
  actionHandlers: {
    onPause: (id: string) => Promise<void> | void;
    onResume: (id: string) => Promise<void> | void;
    onCancel: (id: string) => Promise<void> | void;
    onClean?: (id: string) => Promise<void> | void;
    onAssociatePlaylist?: (item: QueueItem) => void;
    onAssociateFolder?: (item: QueueItem) => void;
  },
  extraActions?: () => JSX.Element | null
) => {
  const hasItems = items.length > 0;
  return (
    <section className="space-y-3">
      <header className="flex items-center justify-between">
        <h3 className="text-lg font-semibold text-ink">{title}</h3>
        <div className="flex items-center gap-3">
          {loading ? <span className="text-xs text-emerald/60">{t("downloads.queue.loading")}</span> : null}
          {extraActions ? extraActions() : null}
        </div>
      </header>
      {!hasItems ? (
        <p className="rounded-xl border border-dashed border-emerald/20 bg-mint/20 px-4 py-8 text-center text-sm text-emerald/70">
          {loading ? t("common.states.loading") : emptyMessage}
        </p>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-white/10">
          <table className="min-w-full table-fixed bg-white/5 text-sm text-ink">
            <thead className="bg-black/10 text-xs font-semibold text-ink/70">
              <tr>
                <th className="w-[36%] px-3 py-2 text-left align-middle">{t("downloads.queue.columns.title")}</th>
                <th className="w-[12%] px-3 py-2 text-left align-middle">{t("downloads.queue.columns.format")}</th>
                <th className="w-[16%] px-3 py-2 text-left align-middle">{t("downloads.queue.columns.progress")}</th>
                <th className="w-[12%] px-3 py-2 text-left align-middle">{t("downloads.queue.columns.rate")}</th>
                <th className="w-[14%] px-3 py-2 text-left align-middle">{t("downloads.queue.columns.added")}</th>
                <th className="w-[10%] px-3 py-2 text-right align-middle">{t("downloads.queue.columns.actions")}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const selected = item.id === selectedId;
                const metaTitle = item.meta?.title ?? item.url;
                const metaUploader = item.meta?.uploader;
                return (
                  <tr
                    key={item.id}
                    onClick={() => onSelect(item)}
                    className={cn(
                      "cursor-pointer border-t border-white/10 bg-white/5 transition hover:bg-emerald/10",
                      selected && "bg-emerald/15"
                    )}
                  >
                    <td className="w-[36%] px-3 py-2 align-top">
                      <p className="font-semibold text-ink">{metaTitle}</p>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                        {metaUploader ? <p className="text-ink/60">{metaUploader}</p> : null}
                        {renderStatusBadge(item, t)}
                        {renderSourceBadge(item.sourceLabel, t)}
                        {item.playlistName ? (
                          <span className="inline-flex items-center rounded-full border border-emerald/20 bg-emerald/10 px-2.5 py-0.5 font-semibold uppercase tracking-wide text-emerald">
                            {t("downloads.queue.badges.playlist", { name: item.playlistName })}
                          </span>
                        ) : null}
                        {item.folderName ? (
                          <span className="inline-flex items-center rounded-full border border-ink/15 bg-ink/5 px-2.5 py-0.5 font-semibold uppercase tracking-wide text-ink/70">
                            {t("downloads.queue.badges.folder", { name: item.folderName })}
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td className="w-[12%] px-3 py-2 text-ink/70">{item.format.toUpperCase?.() ?? item.format}</td>
                    <td className="w-[16%] px-3 py-2 text-ink/70">
                      <p>{formatProgress(item, t)}</p>
                      {item.playlistProgress ? (
                        <p className="text-xs text-ink/50">
                          {t("downloads.queue.progress.playlist", {
                            done: item.playlistProgress.done,
                            total: item.playlistProgress.total
                          })}
                        </p>
                      ) : null}
                    </td>
                    <td className="w-[12%] px-3 py-2 text-ink/70">
                      {item.rateKBps ? `${item.rateKBps} kB/s` : "--"}
                    </td>
                    <td className="w-[14%] px-3 py-2 text-ink/70">{formatQueueDate(item.createdAt)}</td>
                    <td className="w-[10%] px-3 py-2 text-right">
                      {renderActionButtons(item, actionHandlers, t)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};

export function QueueList({
  downloadingItems,
  completedItems,
  loading = false,
  selectedId,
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
  const language = isSupportedLanguage(i18n.language) ? (i18n.language as SupportedLanguage) : DEFAULT_LANGUAGE;
  const dateLocale = DATE_LOCALES[language] ?? fr;
  const formatQueueDate = useCallback(
    (timestamp: number) => formatDistanceToNow(new Date(timestamp), { addSuffix: true, locale: dateLocale }),
    [dateLocale]
  );
  const combinedItems = [...downloadingItems, ...completedItems].sort((a, b) => b.createdAt - a.createdAt);
  const hasCompleted = completedItems.length > 0;

  return (
    <div className="min-h-0 flex-1 space-y-6 overflow-y-auto pr-2">
      {renderTable(
        t,
        formatQueueDate,
        t("downloads.queue.title"),
        combinedItems,
        t("downloads.queue.empty"),
        loading,
        selectedId ?? null,
        onSelect,
        {
          onPause,
          onResume,
          onCancel,
          onClean,
          onAssociatePlaylist: onRequestPlaylist,
          onAssociateFolder: onRequestFolder
        },
        () =>
          hasCompleted && onCleanAll
            ? (
                <button
                  type="button"
                  onClick={() => handleAsync(onCleanAll)}
                  className="rounded-full border border-emerald/30 px-2.5 py-1 text-xs font-semibold text-emerald transition hover:bg-emerald/10"
                >
                  {t("downloads.queue.actions.cleanCompleted")}
                </button>
              )
            : null
      )}
    </div>
  );
}
