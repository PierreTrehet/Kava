import { useCallback, useEffect, useMemo, useRef } from "react";
import { convertFileSrc } from "@tauri-apps/api/tauri";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";
import type { LibraryEntry } from "@/store/libraryStore";
import { usePlayerStore } from "@/store/playerStore";
import { cn } from "@/lib/cn";
import { Pause, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward, Volume2, VolumeX } from "lucide-react";
import { playerPause, playerPlay, playerSeek, playerSetVolume, playerState } from "./player-ipc";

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

const resolveMediaSource = (path: string) => {
  if (!path) {
    return "";
  }
  if (/^(https?:)?\/\//i.test(path) || path.startsWith("data:")) {
    return path;
  }
  try {
    return convertFileSrc(path, "stream");
  } catch (error) {
    console.warn("Unable to convert media path", error);
    return path;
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
    setVolume,
    setProgress,
    setDuration,
    setStatus,
    play: markPlaying,
    pause: markPaused,
    next,
    previous,
    applySnapshot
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
    setVolume: state.setVolume,
    setProgress: state.setProgress,
    setDuration: state.setDuration,
    setStatus: state.setStatus,
    play: state.play,
    pause: state.pause,
    next: state.next,
    previous: state.previous,
    applySnapshot: state.applySnapshot
  }));

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const lastLoadedIdRef = useRef<string | null>(null);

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
    if (engine !== "mediaElement") {
      return;
    }
    const audio = audioRef.current;
    if (!audio) {
      return;
    }

    const handleTime = () => {
      setProgress(audio.currentTime);
    };
    const handleDuration = () => {
      if (Number.isFinite(audio.duration)) {
        setDuration(audio.duration);
      }
    };
    const handleEnded = () => {
      const nextId = next();
      if (!nextId) {
        setStatus("idle");
        setProgress(0);
        return;
      }
      const entry = audioItemsById.get(nextId);
      if (!entry) {
        setStatus("idle");
        return;
      }
      void onRequestPlay(entry);
    };
    const handlePlay = () => {
      markPlaying();
    };
    const handlePause = () => {
      if (audio.ended) {
        return;
      }
      markPaused();
    };
    const handleError = () => {
      toast.error(t("library.player.errors.playFailedTitle"), {
        description: t("library.player.errors.html5Description")
      });
      setStatus("idle");
    };

    audio.addEventListener("timeupdate", handleTime);
    audio.addEventListener("durationchange", handleDuration);
    audio.addEventListener("ended", handleEnded);
    audio.addEventListener("play", handlePlay);
    audio.addEventListener("pause", handlePause);
    audio.addEventListener("error", handleError);

    return () => {
      audio.removeEventListener("timeupdate", handleTime);
      audio.removeEventListener("durationchange", handleDuration);
      audio.removeEventListener("ended", handleEnded);
      audio.removeEventListener("play", handlePlay);
      audio.removeEventListener("pause", handlePause);
      audio.removeEventListener("error", handleError);
    };
  }, [audioItemsById, engine, markPaused, markPlaying, next, onRequestPlay, setDuration, setProgress, setStatus, t]);

  useEffect(() => {
    if (engine !== "mediaElement") {
      return;
    }
    const audio = audioRef.current;
    if (!audio) {
      return;
    }
    const entry = currentEntry;
    if (!entry || entry.kind !== "audio" || !entry.path) {
      lastLoadedIdRef.current = null;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      setProgress(0);
      setDuration(0);
      return;
    }

    if (lastLoadedIdRef.current === entry.id) {
      return;
    }

    try {
      const source = resolveMediaSource(entry.path);
      lastLoadedIdRef.current = entry.id;
      audio.src = source;
      audio.load();
      audio.currentTime = 0;
      setProgress(0);
      const hintedDuration = Number.isFinite(entry.durationSec ?? NaN) ? entry.durationSec ?? 0 : 0;
      setDuration(hintedDuration);
      audio.volume = Math.min(Math.max(volume, 0), 1);
    } catch (error) {
      console.error("library: unable to prepare audio playback", error);
      toast.error(t("library.player.errors.playFailedTitle"), {
        description: t("library.player.errors.html5Description")
      });
      setStatus("idle");
    }
  }, [currentEntry, engine, setDuration, setProgress, setStatus, t, volume]);

  useEffect(() => {
    if (engine !== "mediaElement") {
      return;
    }
    const audio = audioRef.current;
    if (!audio) {
      return;
    }
    audio.volume = Math.min(Math.max(volume, 0), 1);
  }, [engine, volume]);

  useEffect(() => {
    if (engine !== "mediaElement") {
      return;
    }
    const audio = audioRef.current;
    if (!audio || !currentEntry || currentEntry.kind !== "audio") {
      return;
    }

    if (status === "playing") {
      const playPromise = audio.play();
      if (playPromise) {
        playPromise.catch((error) => {
          console.error("library: audio element play() failed", error);
          toast.error(t("library.player.errors.playFailedTitle"), {
            description: t("library.player.errors.html5Description")
          });
          setStatus("idle");
        });
      }
    } else if (status === "paused") {
      if (!audio.paused) {
        audio.pause();
      }
    } else if (status === "idle") {
      if (!audio.paused) {
        audio.pause();
      }
      audio.currentTime = 0;
      setProgress(0);
    }
  }, [currentEntry, engine, setProgress, setStatus, status, t]);

  useEffect(() => {
    if (engine === "mediaElement") {
      return;
    }

    let cancelled = false;
    const tick = async () => {
      try {
        const snapshot = await playerState();
        if (!cancelled) {
          applySnapshot(snapshot);
        }
      } catch (error) {
        if (!cancelled) {
          console.error("library: unable to refresh backend player state", error);
        }
      }
    };

    tick();
    const intervalId = window.setInterval(tick, 1000);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [applySnapshot, engine]);

  const handleTogglePlay = useCallback(() => {
    if (!displayEntry) {
      return;
    }

    if (engine !== "mediaElement") {
      if (!isPreviewCurrent) {
        onRequestPlay(displayEntry);
        return;
      }

      const action = status === "playing" ? playerPause : playerPlay;
      void action()
        .then(applySnapshot)
        .catch((error) => {
          console.error("library: backend playback toggle failed", error);
          toast.error(t("library.player.errors.playFailedTitle"));
        });
      return;
    }

    const audio = audioRef.current;
    if (isPreviewCurrent) {
      if (status === "playing") {
        markPaused();
        if (audio && !audio.paused) {
          audio.pause();
        }
      } else {
        markPlaying();
        if (audio) {
          const playPromise = audio.play();
          if (playPromise) {
            playPromise.catch((error) => {
              console.error("library: audio element play() failed", error);
            });
          }
        }
      }
      return;
    }

    onRequestPlay(displayEntry);
  }, [applySnapshot, displayEntry, engine, isPreviewCurrent, markPaused, markPlaying, onRequestPlay, status, t]);

  const handleSeek = useCallback(
    (value: number) => {
      if (!displayEntry || !isPreviewCurrent) {
        return;
      }
      if (engine !== "mediaElement") {
        const nextPosition = Math.max(0, value);
        setProgress(nextPosition);
        void playerSeek(Math.round(nextPosition * 1000))
          .then(applySnapshot)
          .catch((error) => {
            console.error("library: backend seek failed", error);
            toast.error(t("library.player.errors.playFailedTitle"));
          });
        return;
      }
      const audio = audioRef.current;
      if (!audio) {
        return;
      }
      const nextPosition = Math.max(0, Math.min(value, Number.isFinite(audio.duration) ? audio.duration : value));
      audio.currentTime = nextPosition;
      setProgress(nextPosition);
    },
    [applySnapshot, displayEntry, engine, isPreviewCurrent, setProgress, t]
  );

  const handleVolume = useCallback(
    (value: number) => {
      const normalized = Math.min(Math.max(value, 0), 1);
      if (engine !== "mediaElement") {
        setVolume(normalized);
        void playerSetVolume(Math.round(normalized * 100))
          .then(applySnapshot)
          .catch((error) => {
            console.error("library: backend set volume failed", error);
            toast.error(t("library.player.errors.playFailedTitle"));
          });
        return;
      }
      const audio = audioRef.current;
      if (audio) {
        audio.volume = normalized;
      }
      setVolume(normalized);
    },
    [applySnapshot, engine, setVolume, t]
  );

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
      <audio ref={audioRef} preload="metadata" className="hidden" aria-hidden="true" />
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
