import { useEffect, useMemo } from "react";
import { convertFileSrc } from "@tauri-apps/api/tauri";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";
import type { LibraryEntry } from "@/store/libraryStore";
import { usePlayerStore } from "@/store/playerStore";
import { playerPause, playerPlay, playerSeek, playerSetVolume, playerState } from "./player-ipc";
import { cn } from "@/lib/cn";
import { Pause, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward, Volume2, VolumeX } from "lucide-react";

type LibraryPlayerPaneProps = {
  items: LibraryEntry[];
  selectedId?: string | null;
  onRequestPlay: (entry: LibraryEntry) => void | Promise<void>;
};

const formatTime = (value: number) => {
  if (!Number.isFinite(value) || value <= 0) {
    return "0:00";
  }
  const minutes = Math.floor(value / 60);
  const seconds = Math.floor(value % 60);
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
};

const resolveArtwork = (entry: LibraryEntry | null) => {
  if (!entry?.artworkPath) {
    return null;
  }
  const source = entry.artworkPath;
  if (/^(https?:)?\/\//i.test(source) || source.startsWith("data:")) {
    return source;
  }
  try {
    return convertFileSrc(source);
  } catch (error) {
    console.warn("Unable to convert artwork path", error);
    return source;
  }
};

export function LibraryPlayerPane({ items, selectedId = null, onRequestPlay }: LibraryPlayerPaneProps) {
  const { t } = useTranslation();
  const { currentId, status, engine, shuffle, repeat, volume, progressSec, durationSec, toggleShuffle, cycleRepeat, applySnapshot, setVolume, setProgress, next, previous } =
    usePlayerStore((state) => ({
      currentId: state.currentId,
      status: state.status,
      engine: state.engine,
      shuffle: state.shuffle,
      repeat: state.repeat,
      volume: state.volume,
      progressSec: state.progressSec,
      durationSec: state.durationSec,
      toggleShuffle: state.toggleShuffle,
      cycleRepeat: state.cycleRepeat,
      applySnapshot: state.applySnapshot,
      setVolume: state.setVolume,
      setProgress: state.setProgress,
      next: state.next,
      previous: state.previous
    }));

  const currentEntry = useMemo(
    () => items.find((item) => item.id === currentId) ?? null,
    [currentId, items]
  );

  const selectedEntry = useMemo(
    () => (selectedId ? items.find((item) => item.id === selectedId) ?? null : null),
    [selectedId, items]
  );

  const audioItems = useMemo(
    () => items.filter((item) => item.kind === "audio"),
    [items]
  );

  const audioItemsById = useMemo(() => {
    const map = new Map<string, LibraryEntry>();
    audioItems.forEach((entry) => {
      map.set(entry.id, entry);
    });
    return map;
  }, [audioItems]);

  const displayEntry = selectedEntry ?? currentEntry;
  const isLoading = status === "loading";
  const isPreviewCurrent =
    displayEntry != null && currentEntry != null ? displayEntry.id === currentEntry.id : currentEntry != null;

  useEffect(() => {
    if (!currentId) {
      return;
    }

    if (engine !== "vlc") {
      return;
    }

    let cancelled = false;

    const sync = async () => {
      try {
        const snapshot = await playerState();
        if (!cancelled) {
          applySnapshot(snapshot);
        }
      } catch (error) {
        if (!cancelled) {
          console.warn("player_state failed", error);
        }
      }
    };

    sync();
    const interval = setInterval(sync, 1000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [currentId, applySnapshot, engine]);

  const handleTogglePlay = async () => {
    if (!displayEntry) {
      return;
    }
    if (isPreviewCurrent) {
      try {
        const snapshot = status === "playing" ? await playerPause() : await playerPlay();
        applySnapshot(snapshot);
      } catch (error) {
        console.error("toggle play failed", error);
        toast.error(t("library.player.errors.playFailedTitle"), {
          description: t("library.player.errors.vlcDescription")
        });
      }
    } else {
      await onRequestPlay(displayEntry);
    }
  };

  const handleSeek = async (value: number) => {
    if (!displayEntry || !isPreviewCurrent) {
      return;
    }
    const positionMs = Math.round(value * 1000);
    try {
      const snapshot = await playerSeek(positionMs);
      applySnapshot(snapshot);
      setProgress(snapshot.positionMs / 1000);
    } catch (error) {
      console.error("seek failed", error);
    }
  };

  const handleVolume = async (value: number) => {
    const percent = Math.round(value * 100);
    try {
      const snapshot = await playerSetVolume(percent);
      applySnapshot(snapshot);
    } catch (error) {
      console.warn("volume update failed", error);
    }
    setVolume(value);
  };

  const disabledNavigation =
    audioItems.length <= 1 || !currentEntry || currentEntry.kind !== "audio" || !audioItemsById.has(currentEntry.id);

  const baseDurationSec = Number.isFinite(durationSec) ? durationSec : 0;
  const effectiveDurationSec = isPreviewCurrent
    ? baseDurationSec
    : displayEntry?.durationSec ?? baseDurationSec;
  const effectiveProgressSec = isPreviewCurrent ? progressSec : 0;
  const formattedProgress = formatTime(effectiveProgressSec);
  const formattedDuration = formatTime(effectiveDurationSec);
  const artwork = resolveArtwork(displayEntry);
  const isMuted = volume <= 0.01;
  const RepeatIcon = repeat === "one" ? Repeat1 : Repeat;

  const titleText = isLoading
    ? t("library.player.meta.loadingTitle")
    : displayEntry?.title ?? t("library.player.meta.noSelectionTitle");
  const subtitleText = isLoading
    ? null
    : displayEntry?.uploader ?? t("library.player.meta.noSelectionSubtitle");

  return (
    <div className="flex flex-col gap-5 rounded-[28px] bg-white/90 p-6 shadow-soft">
      <div className="relative aspect-square w-full overflow-hidden rounded-3xl bg-mint/30">
        {artwork ? (
          <img
            src={artwork}
            alt={displayEntry?.title ?? t("library.player.meta.defaultArtworkAlt")}
            className="absolute inset-0 z-10 h-full w-full object-cover"
          />
        ) : (
          <div className="absolute inset-0 z-10 flex h-full w-full items-center justify-center text-5xl font-semibold text-emerald/60">
            {displayEntry?.title?.slice(0, 2).toUpperCase() ?? "♪"}
          </div>
        )}
      </div>

      <div className="space-y-2">
        <h3 className="truncate text-xl font-semibold text-ink">{titleText}</h3>
        {subtitleText ? <p className="text-sm text-ink/60">{subtitleText}</p> : null}
        {displayEntry && !isPreviewCurrent && !isLoading ? (
          <p className="text-xs text-emerald/60">{t("library.player.meta.readyHint")}</p>
        ) : null}
      </div>

      <div className="flex flex-col gap-2">
        <input
          type="range"
          min={0}
          max={effectiveDurationSec || 0}
          step={0.5}
          value={Math.min(effectiveProgressSec, effectiveDurationSec || 0)}
          onChange={(event) => handleSeek(Number(event.target.value))}
          className="h-2 w-full cursor-pointer appearance-none rounded-full bg-mint/30 accent-emerald"
          disabled={!displayEntry || effectiveDurationSec <= 0 || !isPreviewCurrent}
        />
        <div className="flex items-center justify-between text-xs text-emerald/60">
          <span>{formattedProgress}</span>
          <span>{formattedDuration}</span>
        </div>
      </div>

      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={toggleShuffle}
            className={cn(
              "rounded-full p-2 transition",
              shuffle ? "bg-emerald text-white" : "bg-mint/40 text-emerald hover:bg-mint/60"
            )}
          >
            <Shuffle className="h-4 w-4" strokeWidth={2.2} />
          </button>
          <button
            type="button"
            onClick={async () => {
              if (disabledNavigation) {
                return;
              }
              const previousId = previous();
              if (!previousId) {
                return;
              }
              const entry = audioItemsById.get(previousId);
              if (!entry) {
                return;
              }
              await onRequestPlay(entry);
            }}
            className="rounded-full p-3 bg-mint/40 text-emerald transition hover:bg-mint/60 disabled:opacity-40"
            disabled={disabledNavigation}
          >
            <SkipBack className="h-5 w-5" strokeWidth={2.2} />
          </button>
        </div>

        <button
          type="button"
          onClick={handleTogglePlay}
          className="flex h-16 w-16 items-center justify-center rounded-full bg-emerald text-white transition hover:bg-emerald/90 disabled:opacity-40"
          disabled={!displayEntry}
        >
          {status === "playing" ? <Pause className="h-7 w-7" strokeWidth={2.4} /> : <Play className="h-7 w-7" strokeWidth={2.4} />}
        </button>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={async () => {
              if (disabledNavigation) {
                return;
              }
              const nextId = next();
              if (!nextId) {
                return;
              }
              const entry = audioItemsById.get(nextId);
              if (!entry) {
                return;
              }
              await onRequestPlay(entry);
            }}
            className="rounded-full p-3 bg-mint/40 text-emerald transition hover:bg-mint/60 disabled:opacity-40"
            disabled={disabledNavigation}
          >
            <SkipForward className="h-5 w-5" strokeWidth={2.2} />
          </button>
          <button
            type="button"
            onClick={cycleRepeat}
            className={cn(
              "rounded-full p-2 transition",
              repeat !== "off" ? "bg-emerald text-white" : "bg-mint/40 text-emerald hover:bg-mint/60"
            )}
          >
            <RepeatIcon className="h-4 w-4" strokeWidth={2.2} />
          </button>
        </div>
      </div>

      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => handleVolume(isMuted ? 0.7 : 0)}
          className="rounded-full bg-mint/40 p-2 text-emerald transition hover:bg-mint/60"
        >
          {isMuted ? <VolumeX className="h-4 w-4" strokeWidth={2.2} /> : <Volume2 className="h-4 w-4" strokeWidth={2.2} />}
        </button>
        <input
          type="range"
          min={0}
          max={1}
          step={0.02}
          value={volume}
          onChange={(event) => handleVolume(Number(event.target.value))}
          className="flex-1 cursor-pointer appearance-none rounded-full bg-mint/30 accent-emerald"
        />
      </div>

    </div>
  );
}
