import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/cn";
import { useTranslation } from "react-i18next";
import type { LibraryEntry } from "@/store/libraryStore";
import type { Playlist } from "@/store/playlistStore";
import { ListPlus, MoreHorizontal, Pause, Play, Trash2 } from "lucide-react";
import { deriveMediaLabels } from "./mediaDisplay";
import { resolveSourceLabel, UNKNOWN_SOURCE_LABEL } from "@/lib/sourceLabels";

type LibraryItemCardProps = {
  entry: LibraryEntry;
  artworkUrl?: string | null;
  selected?: boolean;
  primary?: boolean;
  active?: boolean;
  playing?: boolean;
  playlists: Playlist[];
  onClick: (event: ReactMouseEvent<HTMLDivElement>) => void;
  onContextMenu: (event: ReactMouseEvent<HTMLDivElement>) => void;
  onPlay: () => void | Promise<void>;
  onPause: () => void | Promise<void>;
  onAddToPlaylist: (playlistId: string) => void;
  onRequestCreatePlaylist: () => void;
  onDelete: () => void | Promise<void>;
};

const formatDuration = (seconds?: number) => {
  if (!seconds) {
    return "--";
  }
  const minutes = Math.floor(seconds / 60);
  const remaining = seconds % 60;
  return `${minutes}:${remaining.toString().padStart(2, "0")}`;
};

const extractFormat = (entry: LibraryEntry) => {
  const extension = entry.path.split(".").pop();
  if (extension) {
    return extension.toLowerCase();
  }
  return entry.kind === "video" ? "mp4" : "mp3";
};

export function LibraryItemCard({
  entry,
  artworkUrl,
  selected = false,
  primary = false,
  active = false,
  playing = false,
  playlists,
  onClick,
  onContextMenu,
  onPlay,
  onPause,
  onAddToPlaylist,
  onRequestCreatePlaylist,
  onDelete
}: LibraryItemCardProps) {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const menuRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!menuOpen) {
      return;
    }

    const handlePointer = (event: globalThis.MouseEvent) => {
      const target = event.target as Node;
      if (
        menuRef.current &&
        !menuRef.current.contains(target) &&
        triggerRef.current &&
        !triggerRef.current.contains(target)
      ) {
        setMenuOpen(false);
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuOpen(false);
      }
    };

    document.addEventListener("mousedown", handlePointer);
    document.addEventListener("contextmenu", handlePointer);
    document.addEventListener("keydown", handleEscape);

    return () => {
      document.removeEventListener("mousedown", handlePointer);
      document.removeEventListener("contextmenu", handlePointer);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [menuOpen]);

  const formatLabel = useMemo(() => extractFormat(entry), [entry]);
  const durationLabel = useMemo(() => formatDuration(entry.durationSec), [entry.durationSec]);
  const rawSourceLabel = entry.sourceLabel ?? resolveSourceLabel(entry.source, entry.webpageUrl ?? null);
  const sourceLabel = rawSourceLabel === UNKNOWN_SOURCE_LABEL ? t("library.sources.unknown") : rawSourceLabel;
  const badgeText = sourceLabel;
  const { title: displayTitle, subtitle: displaySubtitle } = useMemo(() => deriveMediaLabels(entry), [entry]);

  const handleCardClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    onClick(event);
  };

  const handleContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    onContextMenu(event);
  };

  const handlePlayClick = async (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (playing && active) {
      await onPause();
    } else {
      await onPlay();
    }
  };

  const computeMenuPosition = () => {
    const width = 232;
    const estimatedHeight = Math.min(320, 140 + playlists.length * 36);
    if (triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      let x = rect.right - width;
      if (x < 16) {
        x = 16;
      }
      if (x + width > window.innerWidth - 16) {
        x = Math.max(16, window.innerWidth - width - 16);
      }

      let y = rect.bottom + 8;
      if (y + estimatedHeight > window.innerHeight - 16) {
        y = Math.max(16, rect.top - 8 - estimatedHeight);
      }

      setMenuPosition({ x, y });
    } else {
      setMenuPosition({ x: 24, y: 24 });
    }
  };

  const handleMenuToggle = (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (menuOpen) {
      setMenuOpen(false);
    } else {
      computeMenuPosition();
      setMenuOpen(true);
    }
  };

  const handleDelete = async () => {
    try {
      await onDelete();
    } finally {
      setMenuOpen(false);
    }
  };

  return (
    <>
      <article
        onClick={handleCardClick}
        onContextMenu={handleContextMenu}
        className={cn(
          "group relative grid w-full grid-cols-[auto_1fr_auto] items-center gap-4 overflow-hidden rounded-2xl border border-emerald/10 bg-white/70 p-4 text-ink shadow-soft transition-shadow duration-150",
          "cursor-pointer",
          selected ? "border-emerald/50 bg-emerald/10 shadow-lg" : "hover:shadow-lg",
          primary ? "ring-2 ring-emerald/40" : ""
        )}
      >
        <div className="relative flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-mint/40">
          {entry.kind === "video" ? <div className="absolute inset-0 bg-gradient-to-br from-emerald/10 to-emerald/5" /> : null}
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
            <span className="text-base font-semibold uppercase text-emerald/70">
              {displayTitle.slice(0, 2).trim().padEnd(2, ".")}
            </span>
          )}
        </div>

        <div className="min-w-0 space-y-2">
          <div className="flex min-w-0 items-center gap-3">
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-ink" title={displayTitle}>
                {displayTitle}
              </p>
              {displaySubtitle ? (
                <p className="truncate text-sm text-emerald/80" title={displaySubtitle}>
                  {displaySubtitle}
                </p>
              ) : null}
            </div>
            <span className="shrink-0 rounded-full bg-mint/30 px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-emerald/70">
              {badgeText}
            </span>
          </div>
          {entry.licenseLabel ? (
            <p className="truncate text-[11px] font-medium uppercase tracking-wide text-emerald/50">
              {entry.licenseLabel}
            </p>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-2 justify-self-end">
          <span className="rounded-full bg-mint/30 px-3 py-1 text-[11px] font-semibold tracking-wide text-emerald/80">
            {formatLabel}
          </span>
          <span className="rounded-full bg-mint/20 px-3 py-1 text-[11px] font-medium text-emerald/70">
            {durationLabel}
          </span>
          <button
            type="button"
            onClick={handlePlayClick}
            className={cn(
              "flex h-10 w-10 items-center justify-center rounded-full transition",
              active ? "bg-emerald text-white" : "bg-mint/40 text-emerald hover:bg-mint/60"
            )}
            aria-label={active && playing ? t("library.actions.pause") : t("library.actions.play")}
          >
            {active && playing ? <Pause className="h-5 w-5" strokeWidth={2.2} /> : <Play className="h-5 w-5" strokeWidth={2.2} />}
          </button>
          <button
            ref={triggerRef}
            type="button"
            onClick={handleMenuToggle}
            className="flex h-10 w-10 items-center justify-center rounded-full bg-mint/30 text-emerald transition hover:bg-mint/50"
            aria-haspopup="true"
            aria-expanded={menuOpen}
            aria-label={t("library.item.menu.openLabel")}
          >
            <MoreHorizontal className="h-5 w-5" strokeWidth={2.2} />
          </button>
        </div>
      </article>

      {menuOpen && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={menuRef}
              style={{ top: `${menuPosition.y}px`, left: `${menuPosition.x}px` }}
              className="fixed z-[1400] w-56 overflow-hidden rounded-xl border border-emerald/15 bg-white shadow-2xl"
            >
              <div className="border-b border-emerald/10 px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-emerald/60">
                {t("library.item.menu.playlistsTitle")}
              </div>
              <div className="max-h-56 overflow-y-auto">
                {playlists.length === 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      onRequestCreatePlaylist();
                      setMenuOpen(false);
                    }}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-emerald hover:bg-mint/40"
                  >
                    <ListPlus className="h-4 w-4" strokeWidth={2.2} />
                    {t("library.item.menu.create")}
                  </button>
                ) : (
                  playlists.map((playlist) => (
                    <button
                      key={playlist.id}
                      type="button"
                      onClick={() => {
                        onAddToPlaylist(playlist.id);
                        setMenuOpen(false);
                      }}
                      className="flex w-full items-center justify-between px-3 py-2 text-left text-sm text-ink hover:bg-mint/40"
                    >
                      <span className="truncate">{playlist.name}</span>
                      <span className="text-xs text-emerald/60">{playlist.itemIds.length}</span>
                    </button>
                  ))
                )}
              </div>
              {playlists.length > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    onRequestCreatePlaylist();
                    setMenuOpen(false);
                  }}
                  className="flex w-full items-center gap-2 border-t border-emerald/10 px-3 py-2 text-left text-sm text-emerald hover:bg-mint/40"
                >
                  <MoreHorizontal className="h-4 w-4" strokeWidth={2.2} />
                  {t("library.item.menu.manage")}
                </button>
              ) : null}
              <button
                type="button"
                onClick={handleDelete}
                className="flex w-full items-center gap-2 border-t border-emerald/10 px-3 py-2 text-left text-sm text-coral hover:bg-coral/10"
              >
                <Trash2 className="h-4 w-4" strokeWidth={2.2} />
                {t("library.actions.delete")}
              </button>
            </div>,
            document.body
          )
        : null}
    </>
  );
}
