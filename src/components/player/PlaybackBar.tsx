import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type ReactNode
} from "react";
import { convertFileSrc } from "@tauri-apps/api/tauri";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";
import {
  AppWindow,
  Maximize2,
  Pause,
  Pin,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX
} from "lucide-react";
import { cn } from "@/lib/cn";
import { openPath } from "@/lib/ipc";
import { useArtworkSource } from "@/lib/mediaAssets";
import { isTauriApp, startWindowDragging } from "@/lib/tauri";
import { deriveMediaLabels } from "@/pages/Library/mediaDisplay";
import {
  playerLoad,
  playerPause,
  playerPlay,
  playerSeek,
  playerSetVolume,
  playerState
} from "@/pages/Library/player-ipc";
import type { LibraryEntry } from "@/store/libraryStore";
import { useLibraryStore } from "@/store/libraryStore";
import { usePlayerStore } from "@/store/playerStore";

const formatTime = (value: number) => {
  if (!Number.isFinite(value) || value <= 0) {
    return "0:00";
  }
  const minutes = Math.floor(value / 60);
  const seconds = Math.floor(value % 60);
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
};

const resolveMediaSource = (path: string) => {
  if (!path) {
    return "";
  }
  if (/^(https?:)?\/\//i.test(path) || path.startsWith("data:")) {
    return path;
  }
  if (!isTauriApp()) {
    return "/sample-tone.wav";
  }
  try {
    return convertFileSrc(path, "stream");
  } catch (error) {
    console.warn("playback-bar: unable to resolve media source", error);
    return path;
  }
};

type PlaybackBarProps = {
  miniMode?: boolean;
  miniCompact?: boolean;
  miniModeForced?: boolean;
  onToggleMiniMode?: () => void | Promise<void>;
  miniPlayerAlwaysOnTop?: boolean;
  onToggleMiniPlayerAlwaysOnTop?: () => void | Promise<void>;
  preferredEntryId?: string | null;
};

function PlaybackIndicator({ compact = false }: { compact?: boolean }) {
  return (
    <span
      className={cn(
        "flex items-end gap-0.5 text-sand",
        compact ? "h-3.5" : "h-4"
      )}
      aria-hidden="true"
    >
      {[0, 0.18, 0.32].map((delay, index) => (
        <span
          key={index}
          className={cn(
            "rounded-full bg-current [animation:kava-eq_0.9s_ease-in-out_infinite]",
            compact ? "w-[2.5px]" : "w-[3px]",
            index === 1 ? (compact ? "h-3.5" : "h-4") : compact ? "h-2.5" : "h-3"
          )}
          style={{ animationDelay: `${delay}s` }}
        />
      ))}
    </span>
  );
}

function MarqueeTitle({
  text,
  className,
  activeClassName
}: {
  text: string;
  className?: string;
  activeClassName?: string;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLSpanElement | null>(null);
  const [marquee, setMarquee] = useState({
    active: false,
    distance: 0,
    duration: 0
  });

  useEffect(() => {
    const measure = () => {
      const container = containerRef.current;
      const content = contentRef.current;
      if (!container || !content) {
        return;
      }

      const gap = 40;
      const contentWidth = Math.ceil(content.scrollWidth);
      const containerWidth = Math.ceil(container.clientWidth);
      const overflowing = contentWidth > containerWidth + 8;

      if (!overflowing) {
        setMarquee((current) =>
          current.active ? { active: false, distance: 0, duration: 0 } : current
        );
        return;
      }

      const nextDistance = contentWidth + gap;
      const nextDuration = Math.max(10, contentWidth / 26);
      setMarquee((current) => {
        if (
          current.active &&
          current.distance === nextDistance &&
          Math.abs(current.duration - nextDuration) < 0.2
        ) {
          return current;
        }
        return {
          active: true,
          distance: nextDistance,
          duration: nextDuration
        };
      });
    };

    measure();

    const resizeObserver =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    if (resizeObserver) {
      if (containerRef.current) {
        resizeObserver.observe(containerRef.current);
      }
      if (contentRef.current) {
        resizeObserver.observe(contentRef.current);
      }
    } else {
      window.addEventListener("resize", measure);
    }

    return () => {
      if (resizeObserver) {
        resizeObserver.disconnect();
      } else {
        window.removeEventListener("resize", measure);
      }
    };
  }, [text]);

  if (!marquee.active) {
    return (
      <div ref={containerRef} className={cn("min-w-0 overflow-hidden", className)}>
        <span ref={contentRef} className="block truncate">
          {text}
        </span>
      </div>
    );
  }

  return (
    <div ref={containerRef} className={cn("min-w-0 overflow-hidden whitespace-nowrap", className)}>
      <div
        className={cn(
          "inline-flex min-w-max items-center gap-10 whitespace-nowrap will-change-transform [animation:kava-marquee_var(--kava-marquee-duration)_linear_infinite]",
          activeClassName
        )}
        style={
          {
            "--kava-marquee-distance": `-${marquee.distance}px`,
            "--kava-marquee-duration": `${marquee.duration}s`
          } as CSSProperties
        }
      >
        <span ref={contentRef} className="shrink-0">
          {text}
        </span>
        <span aria-hidden="true" className="shrink-0">
          {text}
        </span>
      </div>
    </div>
  );
}

export function PlaybackBar({
  miniMode = false,
  miniCompact = false,
  miniModeForced = false,
  onToggleMiniMode,
  miniPlayerAlwaysOnTop = false,
  onToggleMiniPlayerAlwaysOnTop,
  preferredEntryId = null
}: PlaybackBarProps) {
  const { t } = useTranslation();
  const items = useLibraryStore((state) => state.items);
  const {
    currentId,
    queue,
    status,
    engine,
    shuffle,
    repeat,
    volume,
    progressSec,
    durationSec,
    load,
    setQueue,
    play,
    pause,
    setStatus,
    setProgress,
    setDuration,
    setVolume,
    toggleShuffle,
    cycleRepeat,
    next,
    previous,
    applySnapshot
  } = usePlayerStore((state) => ({
    currentId: state.currentId,
    queue: state.queue,
    status: state.status,
    engine: state.engine,
    shuffle: state.shuffle,
    repeat: state.repeat,
    volume: state.volume,
    progressSec: state.progressSec,
    durationSec: state.durationSec,
    load: state.load,
    setQueue: state.setQueue,
    play: state.play,
    pause: state.pause,
    setStatus: state.setStatus,
    setProgress: state.setProgress,
    setDuration: state.setDuration,
    setVolume: state.setVolume,
    toggleShuffle: state.toggleShuffle,
    cycleRepeat: state.cycleRepeat,
    next: state.next,
    previous: state.previous,
    applySnapshot: state.applySnapshot
  }));

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const lastLoadedIdRef = useRef<string | null>(null);

  const audioItems = useMemo(
    () => items.filter((item) => item.kind === "audio" && Boolean(item.path)),
    [items]
  );

  const audioItemsById = useMemo(() => {
    const map = new Map<string, LibraryEntry>();
    audioItems.forEach((entry) => {
      map.set(entry.id, entry);
    });
    return map;
  }, [audioItems]);

  const currentEntry = useMemo(
    () => (currentId ? audioItemsById.get(currentId) ?? null : null),
    [audioItemsById, currentId]
  );
  const preferredEntry = useMemo(
    () => (preferredEntryId ? items.find((item) => item.id === preferredEntryId) ?? null : null),
    [items, preferredEntryId]
  );

  const queuedEntries = useMemo(
    () =>
      queue
        .map((id) => audioItemsById.get(id))
        .filter((entry): entry is LibraryEntry => Boolean(entry)),
    [audioItemsById, queue]
  );

  const previewEntry = currentEntry ?? queuedEntries[0] ?? preferredEntry ?? null;

  const startPlayback = useCallback(
    async (entry: LibraryEntry, desiredQueue?: string[]) => {
      if (!entry.path) {
        toast.error(t("library.page.toasts.fileMissing"), {
          description: t("library.page.toasts.fileMissingDescription")
        });
        return;
      }

      const queueIds = (desiredQueue ?? queue).filter((id) =>
        audioItemsById.has(id)
      );
      const resolvedQueue =
        queueIds.length > 0
          ? queueIds.includes(entry.id)
            ? queueIds
            : [...queueIds, entry.id]
          : audioItems.map((item) => item.id);

      const fallbackToHtml = () => {
        load(entry.id, resolvedQueue, "mediaElement");
        play();
        toast.error(t("library.page.toasts.playbackFailed"), {
          description: t("library.page.toasts.playbackFailedHtml5")
        });
      };

      setQueue(resolvedQueue);
      load(entry.id, resolvedQueue, "mpv");

      try {
        const snapshot = await playerLoad(entry.path, entry.kind);
        applySnapshot(snapshot);
        const playSnapshot = await playerPlay();
        applySnapshot(playSnapshot);
      } catch (error) {
        console.error("playback-bar: backend playback failed", error);
        fallbackToHtml();
      }
    },
    [applySnapshot, audioItems, audioItemsById, load, play, queue, setQueue, t]
  );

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
      void startPlayback(entry, queue);
    };
    const handlePlay = () => {
      play();
    };
    const handlePause = () => {
      if (!audio.ended) {
        pause();
      }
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
  }, [
    audioItemsById,
    engine,
    next,
    pause,
    play,
    queue,
    setDuration,
    setProgress,
    setStatus,
    startPlayback,
    t
  ]);

  useEffect(() => {
    if (engine !== "mediaElement") {
      return;
    }
    const audio = audioRef.current;
    if (!audio) {
      return;
    }
    if (!currentEntry || !currentEntry.path) {
      lastLoadedIdRef.current = null;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      setProgress(0);
      setDuration(0);
      return;
    }
    if (lastLoadedIdRef.current === currentEntry.id) {
      return;
    }

    const source = resolveMediaSource(currentEntry.path);
    lastLoadedIdRef.current = currentEntry.id;
    audio.src = source;
    audio.load();
    audio.currentTime = 0;
    setProgress(0);
    setDuration(
      Number.isFinite(currentEntry.durationSec ?? NaN)
        ? currentEntry.durationSec ?? 0
        : 0
    );
    audio.volume = Math.min(Math.max(volume, 0), 1);
  }, [currentEntry, engine, setDuration, setProgress, volume]);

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
    if (!audio || !currentEntry) {
      return;
    }
    if (status === "playing") {
      const playPromise = audio.play();
      if (playPromise) {
        playPromise.catch((error) => {
          console.error("playback-bar: audio element play failed", error);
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
          console.error("playback-bar: unable to refresh backend state", error);
        }
      }
    };

    void tick();
    const intervalId = window.setInterval(() => {
      void tick();
    }, 1000);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [applySnapshot, engine]);

  const handleTogglePlay = useCallback(() => {
    if (!previewEntry) {
      return;
    }

    if (!currentEntry) {
      if (previewEntry.kind === "video") {
        if (!previewEntry.path) {
          toast.error(t("library.page.toasts.fileMissing"), {
            description: t("library.page.toasts.fileMissingDescription")
          });
          return;
        }

        void openPath(previewEntry.path)
          .then((result) => {
            if (!result.ok) {
              throw new Error("OPEN_FAILED");
            }
          })
          .catch((error) => {
            console.error("playback-bar: external video playback failed", error);
            toast.error(t("library.player.errors.openExternal"));
          });
        return;
      }

      void startPlayback(previewEntry, queue);
      return;
    }

    if (engine !== "mediaElement" && engine !== "none") {
      const action = status === "playing" ? playerPause : playerPlay;
      void action()
        .then(applySnapshot)
        .catch((error) => {
          console.error("playback-bar: backend toggle failed", error);
          toast.error(t("library.player.errors.playFailedTitle"));
        });
      return;
    }

    const audio = audioRef.current;
    if (status === "playing") {
      pause();
      if (audio && !audio.paused) {
        audio.pause();
      }
      return;
    }

    if (engine === "mediaElement") {
      play();
      if (audio) {
        const playPromise = audio.play();
        if (playPromise) {
          playPromise.catch((error) => {
            console.error("playback-bar: audio play failed", error);
          });
        }
      }
      return;
    }

    void startPlayback(currentEntry, queue);
  }, [
    applySnapshot,
    currentEntry,
    engine,
    pause,
    play,
      previewEntry,
    queue,
    startPlayback,
    status,
    t
  ]);

  const handleSeek = useCallback(
    (value: number) => {
      if (!currentEntry) {
        return;
      }
      if (engine !== "mediaElement") {
        const nextPosition = Math.max(0, value);
        setProgress(nextPosition);
        void playerSeek(Math.round(nextPosition * 1000))
          .then(applySnapshot)
          .catch((error) => {
            console.error("playback-bar: backend seek failed", error);
            toast.error(t("library.player.errors.playFailedTitle"));
          });
        return;
      }
      const audio = audioRef.current;
      if (!audio) {
        return;
      }
      const nextPosition = Math.max(
        0,
        Math.min(value, Number.isFinite(audio.duration) ? audio.duration : value)
      );
      audio.currentTime = nextPosition;
      setProgress(nextPosition);
    },
    [applySnapshot, currentEntry, engine, setProgress, t]
  );

  const handleVolume = useCallback(
    (value: number) => {
      const normalized = Math.min(Math.max(value, 0), 1);
      if (engine !== "mediaElement") {
        setVolume(normalized);
        void playerSetVolume(Math.round(normalized * 100))
          .then(applySnapshot)
          .catch((error) => {
            console.error("playback-bar: backend volume failed", error);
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

  const handlePrevious = useCallback(() => {
    const previousId = previous();
    if (!previousId) {
      return;
    }
    const entry = audioItemsById.get(previousId);
    if (!entry) {
      return;
    }
    void startPlayback(entry, queue);
  }, [audioItemsById, previous, queue, startPlayback]);

  const handleNext = useCallback(() => {
    const nextId = next();
    if (!nextId) {
      return;
    }
    const entry = audioItemsById.get(nextId);
    if (!entry) {
      return;
    }
    void startPlayback(entry, queue);
  }, [audioItemsById, next, queue, startPlayback]);

  const isMuted = volume <= 0.01;
  const RepeatIcon = repeat === "one" ? Repeat1 : Repeat;
  const disabledNavigation = queuedEntries.length <= 1;
  const artwork = useArtworkSource(previewEntry?.artworkPath);
  const labels = previewEntry
    ? deriveMediaLabels(previewEntry)
    : {
        title: t("playbackBar.idleTitle", {
          defaultValue: "Lecteur prêt"
        }),
        subtitle: t("playbackBar.idleSubtitle", {
          defaultValue:
            "Sélectionne un morceau depuis la bibliothèque pour démarrer la lecture."
        })
      };
  const effectiveDuration = currentEntry
    ? Math.max(durationSec, currentEntry.durationSec ?? 0)
    : 0;
  const effectiveProgress = currentEntry ? progressSec : 0;
  const isActivelyPlaying = Boolean(currentEntry) && status === "playing";

  const handleMiniPlayerMouseDown = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (!miniModeForced || event.button !== 0) {
        return;
      }
      const bounds = event.currentTarget.getBoundingClientRect();
      const edgeInsetX = 12;
      const edgeInsetY = 8;
      const pointerX = event.clientX - bounds.left;
      const pointerY = event.clientY - bounds.top;
      const nearHorizontalEdge =
        pointerX <= edgeInsetX || pointerX >= bounds.width - edgeInsetX;
      const nearVerticalEdge =
        pointerY <= edgeInsetY || pointerY >= bounds.height - edgeInsetY;
      if (nearHorizontalEdge || nearVerticalEdge) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target?.closest("button, input, select, textarea, a, [role='button']")) {
        return;
      }
      void startWindowDragging();
    },
    [miniModeForced]
  );

  if (miniMode) {
    return (
      <div
        className="flex h-full w-full items-center overflow-hidden rounded-[28px] bg-[#194f3d] text-white"
        onMouseDown={handleMiniPlayerMouseDown}
      >
        <audio ref={audioRef} preload="metadata" className="hidden" aria-hidden="true" />

        <div
          className={cn(
            "flex w-full items-center px-3",
            miniCompact ? "justify-center gap-2" : "gap-3"
          )}
        >
          {!miniCompact ? (
            <div
              className="flex min-w-0 flex-1 items-center gap-3"
            >
              <div className="h-12 w-12 shrink-0 overflow-hidden rounded-[16px] border border-white/10 bg-white/[0.08]">
                {artwork ? (
                  <img
                    src={artwork}
                    alt={labels.title}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-2xl font-bold text-sand/80">
                    {labels.title.slice(0, 1).toUpperCase() || "♪"}
                  </div>
                )}
              </div>

              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex min-w-0 items-center gap-2">
                  {isActivelyPlaying ? <PlaybackIndicator compact /> : null}
                  <MarqueeTitle
                    text={labels.title}
                    className="flex-1 text-[15px] font-semibold text-white"
                  />
                </div>
                <p className="truncate text-sm text-white/65">{labels.subtitle}</p>
              </div>
            </div>
          ) : null}

          <div className={cn("flex items-center gap-2", miniCompact && "justify-center")}>
            <ControlButton
              label={t("playbackBar.previous", {
                defaultValue: "Précédent"
              })}
              onClick={handlePrevious}
              disabled={disabledNavigation || !previewEntry}
            >
              <SkipBack className="h-5 w-5" strokeWidth={2.2} />
            </ControlButton>
            <button
              type="button"
              onClick={handleTogglePlay}
              disabled={!previewEntry}
              className="flex h-11 w-11 items-center justify-center rounded-full bg-sand text-deep shadow-card transition hover:scale-[1.02] hover:bg-[#f1dfb4] disabled:cursor-not-allowed disabled:opacity-40"
              aria-label={
                status === "playing"
                  ? t("library.actions.pause")
                  : t("library.actions.play")
              }
            >
              {status === "playing" ? (
                <Pause className="h-5 w-5" strokeWidth={2.4} />
              ) : (
                <Play className="h-5 w-5 pl-0.5" strokeWidth={2.4} />
              )}
            </button>
            <ControlButton
              label={t("playbackBar.next", {
                defaultValue: "Suivant"
              })}
              onClick={handleNext}
              disabled={disabledNavigation || !previewEntry}
            >
              <SkipForward className="h-5 w-5" strokeWidth={2.2} />
            </ControlButton>
            {onToggleMiniPlayerAlwaysOnTop ? (
              <ControlButton
                label={
                  miniPlayerAlwaysOnTop
                    ? t("playbackBar.unpinWindow", {
                        defaultValue: "Retirer l'épingle"
                      })
                    : t("playbackBar.pinWindow", {
                        defaultValue: "Garder au premier plan"
                      })
                }
                active={miniPlayerAlwaysOnTop}
                onClick={onToggleMiniPlayerAlwaysOnTop}
              >
                <Pin className="h-4 w-4" strokeWidth={2.1} />
              </ControlButton>
            ) : null}
            {onToggleMiniMode ? (
              <ControlButton
                label={
                  miniModeForced
                    ? t("playbackBar.restoreWindow", {
                        defaultValue: "Restaurer la fenêtre"
                      })
                    : t("playbackBar.expandWindow", {
                        defaultValue: "Quitter le mini-player"
                      })
                }
                onClick={onToggleMiniMode}
              >
                <Maximize2 className="h-4 w-4" strokeWidth={2.1} />
              </ControlButton>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-[24px] border border-white/40 bg-[linear-gradient(135deg,rgba(15,36,30,0.96),rgba(28,84,63,0.94))] px-4 py-2.5 text-white shadow-shell">
      <audio ref={audioRef} preload="metadata" className="hidden" aria-hidden="true" />

      <div className="grid items-center gap-3 xl:grid-cols-[minmax(220px,280px)_minmax(0,1fr)_200px]">
        <div className="flex min-w-0 items-center gap-3">
          <div className="h-12 w-12 shrink-0 overflow-hidden rounded-[16px] border border-white/10 bg-white/[0.08]">
            {artwork ? (
              <img
                src={artwork}
                alt={labels.title}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center text-2xl font-bold text-sand/80">
                {labels.title.slice(0, 1).toUpperCase() || "♪"}
              </div>
            )}
          </div>
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-2">
              {isActivelyPlaying ? <PlaybackIndicator /> : null}
              <MarqueeTitle
                text={labels.title}
                className="flex-1 text-base font-semibold text-white"
              />
            </div>
            <p className="truncate text-xs text-white/65">{labels.subtitle}</p>
            <div className="mt-1 flex flex-wrap gap-2 text-[10px] font-semibold uppercase tracking-wide text-white/65">
              {previewEntry?.sourceLabel ? (
                <span className="rounded-full border border-white/10 bg-white/10 px-2 py-0.5">
                  {previewEntry.sourceLabel}
                </span>
              ) : null}
              {previewEntry?.durationSec ? (
                <span className="rounded-full border border-white/10 bg-white/10 px-2 py-0.5">
                  {formatTime(previewEntry.durationSec)}
                </span>
              ) : null}
            </div>
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-center gap-1.5">
            <ControlButton
              label={t("playbackBar.shuffle", {
                defaultValue: "Lecture aléatoire"
              })}
              active={shuffle}
              onClick={toggleShuffle}
            >
              <Shuffle className="h-4 w-4" strokeWidth={2.1} />
            </ControlButton>
            <ControlButton
              label={t("playbackBar.previous", {
                defaultValue: "Précédent"
              })}
              onClick={handlePrevious}
              disabled={disabledNavigation}
            >
              <SkipBack className="h-5 w-5" strokeWidth={2.2} />
            </ControlButton>
            <button
              type="button"
              onClick={handleTogglePlay}
              disabled={!previewEntry}
              className="flex h-11 w-11 items-center justify-center rounded-full bg-sand text-deep shadow-card transition hover:scale-[1.02] hover:bg-[#f1dfb4] disabled:cursor-not-allowed disabled:opacity-40"
              aria-label={
                status === "playing"
                  ? t("library.actions.pause")
                  : t("library.actions.play")
              }
              >
              {status === "playing" ? (
                <Pause className="h-5 w-5" strokeWidth={2.4} />
              ) : (
                <Play className="h-5 w-5 pl-0.5" strokeWidth={2.4} />
              )}
            </button>
            <ControlButton
              label={t("playbackBar.next", {
                defaultValue: "Suivant"
              })}
              onClick={handleNext}
              disabled={disabledNavigation}
            >
              <SkipForward className="h-5 w-5" strokeWidth={2.2} />
            </ControlButton>
            <ControlButton
              label={t("playbackBar.repeat", {
                defaultValue: "Répéter"
              })}
              active={repeat !== "off"}
              onClick={cycleRepeat}
            >
              <RepeatIcon className="h-4 w-4" strokeWidth={2.1} />
            </ControlButton>
          </div>

          <div className="space-y-1">
            <input
              type="range"
              min={0}
              max={effectiveDuration || 0}
              step={0.5}
              value={Math.min(effectiveProgress, effectiveDuration || 0)}
              onChange={(event) => handleSeek(Number(event.target.value))}
              disabled={!currentEntry || effectiveDuration <= 0}
              className="kava-range kava-range-seek h-2 w-full cursor-pointer appearance-none rounded-full"
            />
            <div className="flex items-center justify-between text-xs font-medium text-white/60">
              <span>{formatTime(effectiveProgress)}</span>
              <span>{formatTime(effectiveDuration)}</span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 xl:justify-end">
          {onToggleMiniMode ? (
            <button
              type="button"
              onClick={onToggleMiniMode}
              className="flex h-10 w-10 items-center justify-center rounded-full border border-white/10 bg-white/10 text-white transition hover:bg-white/15"
              aria-label={
                miniModeForced
                  ? t("playbackBar.restoreWindow", {
                      defaultValue: "Restaurer la fenêtre"
                    })
                  : t("playbackBar.miniPlayer", {
                      defaultValue: "Activer le mini-player"
                    })
              }
            >
              {miniModeForced ? (
                <Maximize2 className="h-4 w-4" strokeWidth={2.1} />
              ) : (
                <AppWindow className="h-4 w-4" strokeWidth={2.1} />
              )}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => handleVolume(isMuted ? 0.7 : 0)}
            className="flex h-10 w-10 items-center justify-center rounded-full border border-white/10 bg-white/10 text-white transition hover:bg-white/15"
            aria-label={
              isMuted
                ? t("playbackBar.unmute", { defaultValue: "Réactiver le son" })
                : t("playbackBar.mute", { defaultValue: "Couper le son" })
            }
          >
            {isMuted ? (
              <VolumeX className="h-4 w-4" strokeWidth={2.1} />
            ) : (
              <Volume2 className="h-4 w-4" strokeWidth={2.1} />
            )}
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.02}
            value={volume}
            onChange={(event) => handleVolume(Number(event.target.value))}
            className="kava-range kava-range-seek kava-range-volume w-full max-w-[160px] cursor-pointer appearance-none rounded-full xl:w-[160px]"
          />
        </div>
      </div>
    </div>
  );
}

type ControlButtonProps = {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  active?: boolean;
  children: ReactNode;
};

function ControlButton({
  label,
  onClick,
  disabled = false,
  active = false,
  children
}: ControlButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      className={cn(
        "flex h-10 w-10 items-center justify-center rounded-full border transition",
        active
          ? "border-sand/30 bg-sand/20 text-sand"
          : "border-white/10 bg-white/10 text-white hover:bg-white/16",
        disabled && "cursor-not-allowed opacity-35"
      )}
    >
      {children}
    </button>
  );
}
