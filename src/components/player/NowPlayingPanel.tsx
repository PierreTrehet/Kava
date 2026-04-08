import { useMemo } from "react";
import { PauseCircle, PlayCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { useArtworkSource } from "@/lib/mediaAssets";
import { deriveMediaLabels } from "@/pages/Library/mediaDisplay";
import { usePlayerStore } from "@/store/playerStore";
import type { LibraryEntry } from "@/store/libraryStore";

type NowPlayingPanelProps = {
  items: LibraryEntry[];
  selectedId?: string | null;
  onRequestPlay: (entry: LibraryEntry) => void | Promise<void>;
  onPause?: () => void | Promise<void>;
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

export function NowPlayingPanel({
  items,
  selectedId = null,
  onRequestPlay,
  onPause
}: NowPlayingPanelProps) {
  const { t } = useTranslation();
  const { currentId, queue, status } = usePlayerStore((state) => ({
    currentId: state.currentId,
    queue: state.queue,
    status: state.status
  }));

  const currentEntry = useMemo(
    () => items.find((item) => item.id === currentId) ?? null,
    [currentId, items]
  );
  const selectedEntry = useMemo(
    () => items.find((item) => item.id === selectedId) ?? null,
    [items, selectedId]
  );

  const displayEntry = currentEntry ?? selectedEntry;
  const upcomingEntries = useMemo(
    () =>
      queue
        .filter((id) => id !== currentId)
        .map((id) => items.find((item) => item.id === id))
        .filter((entry): entry is LibraryEntry => Boolean(entry)),
    [currentId, items, queue]
  );

  const artwork = useArtworkSource(displayEntry?.artworkPath);
  const { title, subtitle } = displayEntry
    ? deriveMediaLabels(displayEntry)
    : {
        title: t("library.player.meta.noSelectionTitle"),
        subtitle: t("library.player.meta.noSelectionSubtitle")
      };
  const isCurrentEntry = displayEntry?.id === currentEntry?.id;
  const isPlaying = isCurrentEntry && status === "playing";

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 overflow-hidden">
      <div className="overflow-hidden rounded-[26px] border border-emerald/10 bg-[linear-gradient(180deg,rgba(232,243,236,0.95),rgba(255,255,255,0.82))] p-3 shadow-card">
        <div className="aspect-square overflow-hidden rounded-[24px] bg-mint/50">
          {artwork ? (
            <img
              src={artwork}
              alt={title}
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-5xl font-bold text-emerald/50">
              {title.slice(0, 1).toUpperCase() || "♪"}
            </div>
          )}
        </div>

        <div className="mt-3 space-y-2">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-lg font-semibold text-ink">{title}</p>
              <p className="truncate text-sm text-ink/60">{subtitle}</p>
            </div>
            {displayEntry ? (
              <button
                type="button"
                onClick={() => {
                  if (isPlaying) {
                    void onPause?.();
                    return;
                  }
                  void onRequestPlay(displayEntry);
                }}
                className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border border-emerald/15 bg-white/80 text-emerald transition hover:border-emerald/30 hover:bg-white"
                aria-label={
                  isPlaying
                    ? t("library.actions.pause")
                    : t("library.actions.play")
                }
              >
                {isPlaying ? (
                  <PauseCircle className="h-6 w-6" strokeWidth={2.1} />
                ) : (
                  <PlayCircle className="h-6 w-6" strokeWidth={2.1} />
                )}
              </button>
            ) : null}
          </div>

          <div className="flex flex-wrap gap-2 text-xs">
            {displayEntry?.sourceLabel ? (
              <span className="rounded-full border border-emerald/15 bg-white/75 px-3 py-1 font-semibold uppercase tracking-wide text-emerald/80">
                {displayEntry.sourceLabel}
              </span>
            ) : null}
            {displayEntry?.kind ? (
              <span className="rounded-full border border-emerald/10 bg-emerald/10 px-3 py-1 font-semibold uppercase tracking-wide text-ink/60">
                {displayEntry.kind}
              </span>
            ) : null}
            {displayEntry?.durationSec ? (
              <span className="rounded-full border border-emerald/10 bg-emerald/10 px-3 py-1 font-semibold uppercase tracking-wide text-ink/60">
                {formatDuration(displayEntry.durationSec)}
              </span>
            ) : null}
          </div>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col rounded-[26px] border border-emerald/10 bg-white/72 p-4 shadow-card">
        <div className="flex items-center justify-between gap-3">
          <h4 className="text-lg font-semibold text-ink">
            {t("library.panel.upNextTitle", {
              defaultValue: "File d'écoute"
            })}
          </h4>
          <span className="rounded-full border border-emerald/10 bg-mint/50 px-3 py-1 text-xs font-semibold text-emerald/80">
            {upcomingEntries.length}
          </span>
        </div>

        {upcomingEntries.length === 0 ? (
          <div className="mt-4 rounded-[22px] border border-dashed border-emerald/18 bg-mint/20 px-4 py-6 text-sm text-ink/60">
            {t("library.panel.upNextEmpty", {
              defaultValue:
                "Les prochains morceaux de la file apparaîtront ici."
            })}
          </div>
        ) : (
          <div className="mt-4 min-h-0 flex-1 overflow-y-auto pr-1">
            <div className="space-y-2">
            {upcomingEntries.map((entry, index) => {
              const labels = deriveMediaLabels(entry);
              return (
                <button
                  key={entry.id}
                  type="button"
                  onClick={() => {
                    void onRequestPlay(entry);
                  }}
                  className={cn(
                    "flex w-full items-center gap-3 rounded-[20px] border px-3 py-3 text-left transition",
                    "border-emerald/10 bg-white/75 hover:border-emerald/20 hover:bg-mint/20"
                  )}
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-emerald/10 text-xs font-bold text-emerald">
                    {index + 1}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-ink">
                      {labels.title}
                    </span>
                    <span className="block truncate text-xs text-ink/55">
                      {labels.subtitle}
                    </span>
                  </span>
                  <span className="text-xs font-medium text-emerald/70">
                    {formatDuration(entry.durationSec)}
                  </span>
                </button>
              );
            })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
