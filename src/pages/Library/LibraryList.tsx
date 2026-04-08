import {
  ArrowLeftRight,
  FolderPlus,
  ListMusic,
  Pause,
  Play,
  Trash2
} from "lucide-react";
import { useEffect, useState, type MouseEvent as ReactMouseEvent } from "react";
import { useTranslation } from "react-i18next";
import type { LibraryEntry } from "@/store/libraryStore";
import { cn } from "@/lib/cn";
import { resolveMediaAssetUrl, useArtworkSource } from "@/lib/mediaAssets";
import { deriveMediaLabels } from "./mediaDisplay";
import {
  resolveSourceLabel as resolveSourceDisplay,
  UNKNOWN_SOURCE_LABEL
} from "@/lib/sourceLabels";

type LibraryListProps = {
  items: LibraryEntry[];
  hasAnyItems: boolean;
  selectedIds: string[];
  primarySelectedId?: string | null;
  activeId?: string | null;
  isPlaying: boolean;
  onItemClick: (
    entry: LibraryEntry,
    event: ReactMouseEvent<HTMLDivElement>
  ) => void;
  onItemContextMenu: (
    entry: LibraryEntry,
    event: ReactMouseEvent<HTMLDivElement>
  ) => void;
  onPlay: (entry: LibraryEntry) => void | Promise<void>;
  onPause: () => void | Promise<void>;
  onRequestPlaylist: (entry: LibraryEntry) => void;
  onRequestFolder: (entry: LibraryEntry) => void;
  onRequestConvert: (entry: LibraryEntry) => void;
  onDeleteEntry: (entry: LibraryEntry) => void | Promise<void>;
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

type ArtworkVisualProps = {
  entry: LibraryEntry;
  displayTitle: string;
  isEntryPlaying: boolean;
  onPause: () => void | Promise<void>;
  onPlay: (entry: LibraryEntry) => void | Promise<void>;
  t: ReturnType<typeof useTranslation>["t"];
};

function ArtworkVisual({
  entry,
  displayTitle,
  isEntryPlaying,
  onPause,
  onPlay,
  t
}: ArtworkVisualProps) {
  const artworkUrl = useArtworkSource(entry.artworkPath) ?? undefined;
  const videoPreviewUrl =
    entry.kind === "video" ? resolveMediaAssetUrl(entry.path) ?? undefined : undefined;
  const initialMode = artworkUrl ? "image" : videoPreviewUrl ? "video" : "fallback";
  const [mode, setMode] = useState<"image" | "video" | "fallback">(initialMode);

  useEffect(() => {
    setMode(artworkUrl ? "image" : videoPreviewUrl ? "video" : "fallback");
  }, [artworkUrl, entry.id, videoPreviewUrl]);

  return (
    <div className="group/cover relative h-14 w-14 shrink-0 overflow-hidden rounded-[18px] bg-mint/40">
      {mode === "image" && artworkUrl ? (
        <img
          src={artworkUrl}
          alt={displayTitle}
          className="h-full w-full object-cover"
          onError={() => {
            setMode(videoPreviewUrl ? "video" : "fallback");
          }}
        />
      ) : null}
      {mode === "video" && videoPreviewUrl ? (
        <video
          src={videoPreviewUrl}
          muted
          playsInline
          preload="metadata"
          className="h-full w-full object-cover"
          onLoadedData={(event) => {
            const element = event.currentTarget;
            if (element.readyState < 2) {
              return;
            }
            try {
              const targetTime =
                Number.isFinite(element.duration) && element.duration > 1 ? 1 : 0;
              element.currentTime = targetTime;
            } catch (error) {
              console.warn("library-list: unable to seek video preview", error);
            }
          }}
          onSeeked={(event) => {
            event.currentTarget.pause();
          }}
          onError={() => {
            setMode("fallback");
          }}
        />
      ) : null}
      {mode === "fallback" ? (
        <div className="flex h-full w-full items-center justify-center text-2xl font-bold text-emerald/55">
          {displayTitle.slice(0, 2).trim().padEnd(2, ".")}
        </div>
      ) : null}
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
        className="absolute inset-0 flex items-center justify-center bg-deep/70 text-white opacity-0 transition group-hover/cover:opacity-100 focus:opacity-100"
        aria-label={isEntryPlaying ? t("library.actions.pause") : t("library.actions.play")}
      >
        {isEntryPlaying ? (
          <Pause className="h-6 w-6" strokeWidth={2.2} />
        ) : (
          <Play className="h-6 w-6 pl-0.5" strokeWidth={2.2} />
        )}
      </button>
    </div>
  );
}

export function LibraryList({
  items,
  hasAnyItems,
  selectedIds,
  primarySelectedId,
  activeId,
  isPlaying,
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

  if (items.length === 0) {
    return (
      <div className="rounded-[28px] border border-dashed border-emerald/20 bg-mint/15 px-6 py-14 text-center text-sm text-emerald/70">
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
    <div className="flex h-full flex-col gap-2 overflow-y-auto pr-1">
      {items.map((entry) => {
        const isSelected = selectionSet.has(entry.id);
        const isPrimary = primarySelectedId === entry.id;
        const isActive = entry.id === activeId;
        const isEntryPlaying = isActive && isPlaying;
        const formatLabel = extractFormat(entry);
        const durationLabel = formatDuration(entry.durationSec);
        const { title: displayTitle, subtitle: displaySubtitle } =
          deriveMediaLabels(entry);
        const rawBadgeLabel =
          entry.sourceLabel ??
          resolveSourceDisplay(entry.source, entry.webpageUrl ?? null);
        const badgeLabel =
          rawBadgeLabel === UNKNOWN_SOURCE_LABEL
            ? t("library.sources.unknown")
            : rawBadgeLabel;

        return (
          <div
            key={entry.id}
            role="button"
            tabIndex={0}
            onClick={(event) => onItemClick(entry, event)}
            onContextMenu={(event) => onItemContextMenu(entry, event)}
            className={cn(
              "group rounded-[24px] border p-3 text-ink transition shadow-card",
              "border-emerald/10 bg-[linear-gradient(180deg,rgba(255,255,255,0.96),rgba(231,243,236,0.84))] hover:border-emerald/20 hover:bg-white",
              isSelected && "border-emerald/25 ring-2 ring-emerald/15",
              isPrimary && "shadow-soft",
              isActive && "bg-[linear-gradient(180deg,rgba(248,243,231,0.98),rgba(231,243,236,0.92))]"
            )}
          >
            <div className="flex flex-col gap-3 xl:flex-row xl:items-center">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <ArtworkVisual
                  entry={entry}
                  displayTitle={displayTitle}
                  isEntryPlaying={isEntryPlaying}
                  onPause={onPause}
                  onPlay={onPlay}
                  t={t}
                />

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide">
                    <span className="rounded-full border border-emerald/15 bg-white/80 px-2.5 py-1 text-emerald/75">
                      {badgeLabel}
                    </span>
                    <span className="rounded-full border border-emerald/10 bg-mint/50 px-2.5 py-1 text-ink/55">
                      {formatLabel}
                    </span>
                    <span className="rounded-full border border-emerald/10 bg-mint/50 px-2.5 py-1 text-ink/55">
                      {durationLabel}
                    </span>
                    {entry.playlistName ? (
                      <span className="rounded-full border border-emerald/12 bg-emerald/10 px-2.5 py-1 text-emerald/80">
                        {entry.playlistName}
                      </span>
                    ) : null}
                    {entry.folderName ? (
                      <span className="rounded-full border border-ink/10 bg-ink/5 px-2.5 py-1 text-ink/60">
                        {entry.folderName}
                      </span>
                    ) : null}
                  </div>

                  <h3 className="mt-2 truncate text-base font-semibold text-ink">
                    {displayTitle}
                  </h3>
                  {displaySubtitle ? (
                    <p className="truncate text-xs text-ink/58">
                      {displaySubtitle}
                    </p>
                  ) : null}
                  <div
                    className={cn(
                      "mt-2 inline-flex h-4 items-end gap-1 transition-opacity",
                      isEntryPlaying ? "opacity-100" : "opacity-0"
                    )}
                    aria-hidden={!isEntryPlaying}
                  >
                    <div className="inline-flex items-end gap-1">
                      {[0, 140, 280].map((delay) => (
                        <span
                          key={delay}
                          className="h-4 w-1 rounded-full bg-emerald/90 animate-[kava-eq_1s_ease-in-out_infinite]"
                          style={{ animationDelay: `${delay}ms` }}
                        />
                      ))}
                      <span className="ml-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-emerald/70">
                        {t("library.list.playingBadge")}
                      </span>
                    </div>
                  </div>
                  {entry.licenseLabel ? (
                    <p className="mt-1 truncate text-[10px] uppercase tracking-[0.18em] text-emerald/45">
                      {entry.licenseLabel}
                    </p>
                  ) : null}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 xl:w-[192px] xl:justify-end">
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    onRequestFolder(entry);
                  }}
                  className="flex h-9 w-9 items-center justify-center rounded-full border border-emerald/15 bg-white/80 text-emerald transition hover:border-emerald/30 hover:bg-mint/20"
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
                  className="flex h-9 w-9 items-center justify-center rounded-full border border-emerald/15 bg-white/80 text-emerald transition hover:border-emerald/30 hover:bg-mint/20"
                  aria-label={t("library.actions.associatePlaylist")}
                >
                  <ListMusic className="h-4 w-4" strokeWidth={2.2} />
                </button>
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    onRequestConvert(entry);
                  }}
                  className="flex h-9 w-9 items-center justify-center rounded-full border border-emerald/15 bg-white/80 text-emerald transition hover:border-emerald/30 hover:bg-mint/20"
                  aria-label={t("library.actions.convert")}
                >
                  <ArrowLeftRight className="h-4 w-4" strokeWidth={2.2} />
                </button>
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    void onDeleteEntry(entry);
                  }}
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-coral/10 text-coral transition hover:bg-coral/20"
                  aria-label={t("library.actions.delete")}
                >
                  <Trash2 className="h-4 w-4" strokeWidth={2.2} />
                </button>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
