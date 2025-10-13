import { useEffect, useMemo, useRef } from "react";
import { convertFileSrc } from "@tauri-apps/api/tauri";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";
import type { LibraryEntry } from "@/store/libraryStore";
import { usePlayerStore } from "@/store/playerStore";
import { playerPause, playerPlay, playerSeek, playerSetVolume, playerState } from "./player-ipc";
import { cn } from "@/lib/cn";
import { Pause, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward, Volume2, VolumeX } from "lucide-react";
import { openPath } from "@/lib/ipc";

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
  const {
    currentId,
    status,
    engine,
    shuffle,
    repeat,
    volume,
    progressSec,
    durationSec,
    toggleShuffle,
    cycleRepeat,
    applySnapshot,
    setVolume,
    setProgress,
    next,
    previous,
    setStatus,
    setDuration,
    setHtmlElement
  } = usePlayerStore((state) => ({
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
    previous: state.previous,
    setStatus: state.setStatus,
    setDuration: state.setDuration,
    setHtmlElement: state.setHtmlElement
  }));

  const videoRef = useRef<HTMLVideoElement | null>(null);

  const currentEntry = useMemo(
    () => items.find((item) => item.id === currentId) ?? null,
    [currentId, items]
  );

  const selectedEntry = useMemo(
    () => (selectedId ? items.find((item) => item.id === selectedId) ?? null : null),
    [selectedId, items]
  );

  const displayEntry = selectedEntry ?? currentEntry;
  const isPreviewCurrent =
    displayEntry != null && currentEntry != null ? displayEntry.id === currentEntry.id : currentEntry != null;

  useEffect(() => {
    setHtmlElement(videoRef.current);
    return () => setHtmlElement(null);
  }, [setHtmlElement]);

  useEffect(() => {
    if (engine === "html5") {
      return;
    }
    const element = videoRef.current;
    if (element) {
      element.pause();
      element.removeAttribute("src");
      try {
        element.load();
      } catch (error) {
        console.warn("player: html5 element reset failed", error);
      }
    }
  }, [engine]);

  useEffect(() => {
    if (!currentId) {
      return;
    }

    if (engine === "html5") {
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

  useEffect(() => {
    const element = videoRef.current;
    if (!element) {
      return;
    }

    const handleTimeUpdate = () => {
      if (engine !== "html5") {
        return;
      }
      setProgress(element.currentTime);
    };

    const handleLoadedMetadata = () => {
      if (engine !== "html5") {
        return;
      }
      const duration = Number.isFinite(element.duration) ? element.duration : 0;
      setDuration(duration);
    };

    const handlePlayEvent = () => {
      if (engine === "html5") {
        setStatus("playing");
      }
    };

    const handlePauseEvent = () => {
      if (engine === "html5") {
        setStatus("paused");
      }
    };

    element.addEventListener("timeupdate", handleTimeUpdate);
    element.addEventListener("loadedmetadata", handleLoadedMetadata);
    element.addEventListener("play", handlePlayEvent);
    element.addEventListener("pause", handlePauseEvent);

    return () => {
      element.removeEventListener("timeupdate", handleTimeUpdate);
      element.removeEventListener("loadedmetadata", handleLoadedMetadata);
      element.removeEventListener("play", handlePlayEvent);
      element.removeEventListener("pause", handlePauseEvent);
    };
  }, [engine, setDuration, setProgress, setStatus]);

  const handleTogglePlay = async () => {
    if (!displayEntry) {
      return;
    }
    if (isPreviewCurrent) {
      if (engine === "html5") {
        const element = videoRef.current;
        if (!element) {
          return;
        }
        try {
          if (status === "playing") {
            element.pause();
          } else {
            await element.play();
          }
        } catch (error) {
          console.error("toggle play failed (html5)", error);
          toast.error(t("library.player.errors.playFailedTitle"), {
            description: t("library.player.errors.html5Description")
          });
        }
        return;
      }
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
    if (engine === "html5") {
      const element = videoRef.current;
      if (element) {
        element.currentTime = Math.max(value, 0);
        setProgress(element.currentTime);
      }
      return;
    }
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
    if (engine === "html5") {
      const element = videoRef.current;
      if (element) {
        element.volume = Math.min(Math.max(value, 0), 1);
      }
      setVolume(value);
      return;
    }
    try {
      const snapshot = await playerSetVolume(percent);
      applySnapshot(snapshot);
    } catch (error) {
      console.warn("volume update failed", error);
    }
    setVolume(value);
  };

  const handleOpenExternal = async () => {
    if (!displayEntry) {
      return;
    }
    try {
      const result = await openPath(displayEntry.path);
      if (!result.ok) {
        throw new Error("OPEN_FAILED");
      }
    } catch (error) {
      console.error("external playback failed", error);
      toast.error(t("library.player.errors.openExternal"));
    }
  };

  const disabledNavigation = items.length <= 1;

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

  return (
    <div className="flex flex-col gap-5 rounded-[28px] bg-white/90 p-6 shadow-soft">
      <div className="relative aspect-square w-full overflow-hidden rounded-3xl bg-mint/30">
        <video
          ref={videoRef}
          className={cn(
            "absolute inset-0 z-20 h-full w-full object-cover",
            engine === "html5" && displayEntry?.kind === "video" && isPreviewCurrent ? "opacity-100" : "opacity-0"
          )}
          controls={false}
          playsInline
        />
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
        {displayEntry?.kind === "video" && isPreviewCurrent ? (
          <div className="absolute inset-x-0 bottom-0 z-30 bg-black/60 px-4 py-2 text-xs font-semibold uppercase tracking-widest text-white">
            {engine === "html5"
              ? t("library.player.overlay.html5Video")
              : t("library.player.overlay.vlcVideo")}
          </div>
        ) : null}
      </div>

      <div className="space-y-2">
        <h3 className="truncate text-xl font-semibold text-ink">
          {displayEntry?.title ?? t("library.player.meta.noSelectionTitle")}
        </h3>
        <p className="text-sm text-ink/60">{displayEntry?.uploader ?? t("library.player.meta.noSelectionSubtitle")}</p>
        {displayEntry && !isPreviewCurrent ? (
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
            onClick={() => {
              const nextId = previous();
              if (!nextId) {
                return;
              }
              toast.info(t("library.player.toasts.previousTitle"), {
                description: t("library.player.toasts.queueDescription")
              });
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
            onClick={() => {
              const nextId = next();
              if (!nextId) {
                return;
              }
              toast.info(t("library.player.toasts.nextTitle"), {
                description: t("library.player.toasts.queueDescription")
              });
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

      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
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
            className="w-32 cursor-pointer appearance-none rounded-full bg-mint/30 accent-emerald"
          />
        </div>
        <button
          type="button"
          onClick={handleOpenExternal}
          className="rounded-full bg-mint/40 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-emerald transition hover:bg-mint/60 disabled:opacity-50"
          disabled={!displayEntry}
        >
          {t("library.player.actions.openExternal")}
        </button>
      </div>

    </div>
  );
}
