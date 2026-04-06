import { convertFileSrc } from "@tauri-apps/api/tauri";
import { ArrowLeftRight, FolderPlus, ListMusic, Pause, Play, Trash2 } from "lucide-react";
import { type MouseEvent as ReactMouseEvent } from "react";
import { useTranslation } from "react-i18next";
import type { LibraryEntry } from "@/store/libraryStore";
import { cn } from "@/lib/cn";
import { deriveMediaLabels } from "./mediaDisplay";
import { resolveSourceLabel as resolveSourceDisplay, UNKNOWN_SOURCE_LABEL } from "@/lib/sourceLabels";

type LibraryListProps = {
  items: LibraryEntry[];
  hasAnyItems: boolean;
  selectedIds: string[];
  primarySelectedId?: string | null;
  activeId?: string | null;
  isPlaying: boolean;
  formatFilter: string;
  formatOptions: string[];
  sourceFilter: string;
  sourceOptions: string[];
  search: string;
  onFormatFilterChange: (value: string) => void;
  onSourceFilterChange: (value: string) => void;
  onSearchChange: (value: string) => void;
  onItemClick: (entry: LibraryEntry, event: ReactMouseEvent<HTMLDivElement>) => void;
  onItemContextMenu: (entry: LibraryEntry, event: ReactMouseEvent<HTMLDivElement>) => void;
  onPlay: (entry: LibraryEntry) => void | Promise<void>;
  onPause: () => void | Promise<void>;
  onRequestPlaylist: (entry: LibraryEntry) => void;
  onRequestFolder: (entry: LibraryEntry) => void;
  onRequestConvert: (entry: LibraryEntry) => void;
  onDeleteEntry: (entry: LibraryEntry) => void | Promise<void>;
};

const resolveFileUrl = (path?: string) => {
  if (!path) {
    return null;
  }
  if (/^(https?:)?\/\//i.test(path) || path.startsWith("data:")) {
    return path;
  }
  try {
    return convertFileSrc(path);
  } catch (error) {
    console.warn("Unable to convert file path, falling back to raw path", error);
    return path;
  }
};

const formatDuration = (seconds?: number) => {
  if (!seconds || Number.isNaN(seconds)) {
    return "--";
  }
  const wholeSeconds = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(wholeSeconds / 60);
  const remaining = wholeSeconds % 60;
  return `${minutes}:${remaining.toString().padStart(2, "0")}`;
};

const extractFormat = (entry: LibraryEntry) => {
  const extension = entry.path.split(".").pop();
  if (extension) {
    return extension.toLowerCase();
  }
  return entry.kind === "video" ? "mp4" : "mp3";
};

export function LibraryList({
  items,
  hasAnyItems,
  selectedIds,
  primarySelectedId,
  activeId,
  isPlaying,
  formatFilter,
  formatOptions,
  sourceFilter,
  sourceOptions,
  search,
  onFormatFilterChange,
  onSourceFilterChange,
  onSearchChange,
  onItemClick,
  onItemContextMenu,
  onPlay,
  onPause,
  onRequestPlaylist,
  onRequestFolder,
  onRequestConvert,
  onDeleteEntry
}: LibraryListProps) {
  const { t } = useTranslation();
  const selectionSet = new Set(selectedIds);
  const resolveSourceFilterLabel = (source: LibraryEntry["source"]) => {
    if (source === "unknown") {
      return t("library.sources.unknown");
    }
    const label = resolveSourceDisplay(source, null);
    return label === UNKNOWN_SOURCE_LABEL ? t("library.sources.unknown") : label;
  };
  if (items.length === 0) {
    return (
      <div className="w-full rounded-2xl border border-dashed border-emerald/20 bg-mint/20 px-6 py-12 text-center text-sm text-emerald/70">
        <p>{t("library.list.empty.title")}</p>
        {!hasAnyItems ? (
          <p className="mt-2 text-xs text-emerald/50">
            {t("library.list.empty.subtitle")}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div
      className="flex h-full min-h-0 w-full flex-col overflow-hidden rounded-2xl border border-emerald/10 bg-white/80 shadow-soft"
      role="table"
      aria-label={t("library.list.table.ariaLabel")}
    >
      <div
        role="row"
        className="grid shrink-0 grid-cols-[320px_96px_124px_152px_176px_120px] items-start gap-x-6 border-b border-emerald/10 px-6 py-3 text-xs font-semibold uppercase tracking-wide text-emerald/60"
      >
        <span className="flex flex-col gap-2">
          <span>{t("library.list.table.columns.media")}</span>
          <input
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
            type="search"
            placeholder={t("library.list.search.placeholder")}
            className="h-9 w-full rounded-full border border-emerald/20 bg-white px-3 text-[11px] font-medium normal-case text-ink outline-none transition focus:border-emerald/40 focus:ring-2 focus:ring-emerald/20 placeholder:text-ink/40"
            aria-label={t("library.list.search.ariaLabel")}
          />
        </span>
        <span className="self-center pl-2 text-center">{t("library.list.table.columns.duration")}</span>
        <span className="flex flex-col items-center gap-1">
          <span>{t("library.list.table.columns.format")}</span>
          <select
            value={formatFilter}
            onChange={(event) => onFormatFilterChange(event.target.value)}
            className="w-full rounded-lg border border-emerald/20 bg-white px-2 py-1 text-[11px] font-medium normal-case text-ink outline-none transition focus:border-emerald/40 focus:ring-2 focus:ring-emerald/20"
          >
            <option value="all">{t("library.list.filters.formatAll")}</option>
            {formatOptions.map((option) => (
              <option key={option} value={option}>
                {option.toUpperCase()}
              </option>
            ))}
          </select>
        </span>
        <span className="flex flex-col items-center gap-1">
          <span>{t("library.list.table.columns.source")}</span>
          <select
            value={sourceFilter}
            onChange={(event) => onSourceFilterChange(event.target.value)}
            className="w-full rounded-lg border border-emerald/20 bg-white px-2 py-1 text-[11px] font-medium normal-case text-ink outline-none transition focus:border-emerald/40 focus:ring-2 focus:ring-emerald/20"
          >
            <option value="all">{t("library.list.filters.sourceAll")}</option>
            {sourceOptions.map((option) => (
              <option key={option} value={option}>
                {resolveSourceFilterLabel(option as LibraryEntry["source"])}
              </option>
            ))}
          </select>
        </span>
        <span className="self-center text-center">{t("library.list.table.columns.collection")}</span>
        <span className="self-center text-center">{t("library.list.table.columns.actions")}</span>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto pb-4" role="rowgroup">
        {items.map((entry) => {
          const artworkUrl = resolveFileUrl(entry.artworkPath) ?? undefined;
          const isSelected = selectionSet.has(entry.id);
          const isPrimary = primarySelectedId === entry.id;
          const isActive = entry.id === activeId;
          const isEntryPlaying = isActive && isPlaying;
          const formatLabel = extractFormat(entry);
          const durationLabel = formatDuration(entry.durationSec);
          const { title: displayTitle, subtitle: displaySubtitle } = deriveMediaLabels(entry);
          const rawBadgeLabel =
            entry.sourceLabel ?? resolveSourceDisplay(entry.source, entry.webpageUrl ?? null);
          const badgeLabel =
            rawBadgeLabel === UNKNOWN_SOURCE_LABEL ? t("library.sources.unknown") : rawBadgeLabel;
          const badgeText = badgeLabel;
          return (
            <div
              key={entry.id}
              role="row"
              onClick={(event) => onItemClick(entry, event)}
              onContextMenu={(event) => onItemContextMenu(entry, event)}
              className={cn(
                "grid grid-cols-[320px_96px_124px_152px_176px_120px] items-center gap-x-6 px-6 py-4 text-sm text-ink transition",
                "border-b border-emerald/5 last:border-b-0",
                "cursor-pointer hover:bg-mint/20",
                isSelected ? "bg-emerald/10" : "",
                isPrimary ? "ring-2 ring-emerald/40" : "",
                isActive ? "border-l-4 border-emerald/50 pl-[calc(1.5rem-4px)]" : ""
              )}
            >
              <div className="flex items-center gap-3">
                <div className="group relative h-16 w-16 shrink-0 overflow-hidden rounded-xl bg-mint/40">
                  {artworkUrl ? (
                    <img
                      src={artworkUrl}
                      alt={displayTitle}
                      className="h-full w-full object-cover"
                      onError={(event) => {
                        const target = event.currentTarget;
                        target.style.display = "none";
                      }}
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-sm font-semibold uppercase text-emerald/70">
                      {displayTitle.slice(0, 2).trim().padEnd(2, ".")}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={async (event) => {
                      event.stopPropagation();
                      if (isEntryPlaying) {
                        await onPause();
                      } else {
                        await onPlay(entry);
                      }
                    }}
                    className={cn(
                      "absolute inset-0 flex items-center justify-center bg-emerald/80 text-white opacity-0 transition-opacity",
                      "group-hover:opacity-100 focus:opacity-100"
                    )}
                    aria-label={isEntryPlaying ? t("library.actions.pause") : t("library.actions.play")}
                  >
                  {isEntryPlaying ? <Pause className="h-5 w-5" strokeWidth={2.2} /> : <Play className="h-5 w-5" strokeWidth={2.2} />}
                </button>
              </div>
              <div className="min-w-0 space-y-1">
                  <p className="truncate font-semibold" title={displayTitle}>
                    {displayTitle}
                  </p>
                  {displaySubtitle ? (
                    <p className="truncate text-sm text-emerald/80" title={displaySubtitle}>
                      {displaySubtitle}
                    </p>
                  ) : null}
                  {entry.licenseLabel ? (
                    <p className="truncate text-[11px] uppercase tracking-wide text-emerald/50">
                      {entry.licenseLabel}
                    </p>
                  ) : null}
                </div>
              </div>
              <span className="pl-2 text-center text-sm font-medium text-emerald/80">{durationLabel}</span>
              <span className="justify-self-center rounded-full bg-mint/30 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-emerald/80">
                {formatLabel}
              </span>
              <span className="justify-self-center rounded-full bg-mint/20 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-emerald/70">
                {badgeText}
              </span>
              <div className="flex items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    onRequestFolder(entry);
                  }}
                  className="flex h-9 w-9 items-center justify-center rounded-full border border-emerald/30 text-emerald transition hover:border-emerald/50 hover:bg-mint/20"
                  aria-label={t("library.actions.associateFolder")}
                >
                  <FolderPlus className="h-4 w-4" strokeWidth={2.2} />
                </button>
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    onRequestPlaylist(entry);
                  }}
                  className="flex h-9 w-9 items-center justify-center rounded-full border border-emerald/30 text-emerald transition hover:border-emerald/50 hover:bg-mint/20"
                  aria-label={t("library.actions.associatePlaylist")}
                >
                  <ListMusic className="h-4 w-4" strokeWidth={2.2} />
                </button>
              </div>
              <div className="flex items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    onRequestConvert(entry);
                  }}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-emerald/30 text-emerald transition hover:border-emerald/50 hover:bg-mint/20"
                  aria-label={t("library.actions.convert")}
                >
                  <ArrowLeftRight className="h-4 w-4" strokeWidth={2.2} />
                </button>
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    onDeleteEntry(entry);
                  }}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-coral/10 text-coral transition hover:bg-coral/20"
                  aria-label={t("library.actions.delete")}
                >
                  <Trash2 className="h-4 w-4" strokeWidth={2.2} />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
