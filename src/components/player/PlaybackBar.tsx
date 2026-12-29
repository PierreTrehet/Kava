import { canPlay, isRemote } from '@/lib/hybrid';
import { finished, isDiscreet } from '@/store/deskStore';
import { SeekPreview, QuickLoop } from './SeekPreview';
import { ListeningButton } from './ListeningPanel';
import { DesktopCastButton, DesktopCastStop } from './DesktopCast';
import {
  localSeekDuringCast,
  pausingForCast,
  useCastPlayback
} from './DesktopCastSession';
import { atEnd, usePlaybackTools, frequentTicks } from './listeningControl';
import { KeepOfflineButton } from './KeepOfflineButton';
import { attachNetwork, useNetworkTracks } from '@/lib/networkPlayback';
import { useDesktopCommands } from '@/hooks/useDesktopCommands';
import {
  activeCard,
  decoderKey,
  usePreviewStore,
  watchStreamQueue
} from '@/store/streamPreview';
import { formatTime } from '@/lib/mediaFormat';
import { useShallow } from 'zustand/react/shallow';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode
} from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { i18n } from '@/lib/i18n';
import {
  Heart,
  ListMusic,
  PictureInPicture2,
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
  X,
  VolumeX
} from 'lucide-react';
import { cn } from '@/lib/cn';
import {
  discardUnexpectedAudio,
  pauseAudio,
  resumeAudio
} from '@/lib/audioPlayback';
import { nativeHandoff, closeToJoin } from '@/lib/audioPlan';
import { useAudioLevel } from './useAudioLevel';
import { useMediaSession } from '@/hooks/useMediaSession';
import { startMedia, useVideoStore } from '@/store/videoStore';
import { MediaArtwork } from '@/components/media/MediaArtwork';
import { isTauriApp } from '@/lib/tauri';
import { MiniPlayerFrame } from './MiniPlayerFrame';
import { deriveMediaLabels } from '@/pages/Library/mediaDisplay';
import {
  playerSeek,
  playerSetVolume,
  playerState
} from '@/pages/Library/player-ipc';
import type { LibraryEntry, LibrarySelection } from '@/store/libraryStore';
import { useQueueItems } from '@/components/conversion/dropPlayback';
import { usePlayerStore } from '@/store/playerStore';
import { useFavoriteStore } from '@/store/favoriteStore';
import './player.css';
import { audioCheckpoint } from '@/store/playbackPositions';

const resolveMediaSource = (path: string) => {
  if (!path) {
    return '';
  }
  if (/^(https?:)?\/\//i.test(path) || path.startsWith('data:')) {
    return path;
  }
  if (!isTauriApp()) {
    return '/sample-tone.wav';
  }
  try {
    return convertFileSrc(path);
  } catch (error) {
    console.warn('playback-bar: unable to resolve media source', error);
    return path;
  }
};

type PlaybackBarProps = {
  onOpenQueue: () => void;
  onListen: () => void;
  miniMode?: boolean;
  miniModeForced?: boolean;
  onToggleMiniMode?: () => void | Promise<void>;
  miniPlayerAlwaysOnTop?: boolean;
  onToggleMiniPlayerAlwaysOnTop?: () => void | Promise<void>;
  preferredSelection?: LibrarySelection | null;
};

function PlaybackIndicator({ compact = false }: { compact?: boolean }) {
  return (
    <span
      className={cn(
        'flex items-end gap-0.5 text-sand',
        compact ? 'h-3.5' : 'h-4'
      )}
      aria-hidden="true"
    >
      {[0, 0.18, 0.32].map((delay, index) => (
        <span
          key={index}
          className={cn(
            'rounded-full bg-current [animation:kava-eq_0.9s_ease-in-out_infinite]',
            compact ? 'w-[2.5px]' : 'w-[3px]',
            index === 1
              ? compact
                ? 'h-3.5'
                : 'h-4'
              : compact
                ? 'h-2.5'
                : 'h-3'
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
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(measure);
    if (resizeObserver) {
      if (containerRef.current) {
        resizeObserver.observe(containerRef.current);
      }
      if (contentRef.current) {
        resizeObserver.observe(contentRef.current);
      }
    } else {
      window.addEventListener('resize', measure);
    }

    return () => {
      if (resizeObserver) {
        resizeObserver.disconnect();
      } else {
        window.removeEventListener('resize', measure);
      }
    };
  }, [text]);

  if (!marquee.active) {
    return (
      <div
        title={text}
        ref={containerRef}
        className={cn('min-w-0 overflow-hidden', className)}
      >
        <span ref={contentRef} className="block truncate">
          {text}
        </span>
      </div>
    );
  }

  return (
    <div
      title={text}
      ref={containerRef}
      className={cn(
        'kava-marquee min-w-0 overflow-hidden whitespace-nowrap',
        className
      )}
    >
      <div
        className={cn(
          'inline-flex min-w-max items-center gap-10 whitespace-nowrap will-change-transform [animation:kava-marquee_var(--kava-marquee-duration)_linear_infinite]',
          activeClassName
        )}
        style={
          {
            '--kava-marquee-distance': `-${marquee.distance}px`,
            '--kava-marquee-duration': `${marquee.duration}s`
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
  onOpenQueue,
  onListen,
  miniMode = false,
  miniModeForced = false,
  onToggleMiniMode,
  miniPlayerAlwaysOnTop = false,
  onToggleMiniPlayerAlwaysOnTop,
  preferredSelection = null
}: PlaybackBarProps) {
  const { t } = useTranslation();
  const items = useQueueItems();
  useEffect(watchStreamQueue, []);
  const loadedAudio = useRef<LibraryEntry | null>(null);
  const networkAudio = useRef<AbortController | null>(null);
  const [onlineReady, setOnlineReady] = useState<AbortController | null>(null);
  useEffect(
    () => () => {
      networkAudio.current?.abort();
      networkAudio.current = null;
      loadedAudio.current = null;
    },
    []
  );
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
  } = usePlayerStore(
    useShallow((state) => ({
      currentId: state.currentId,
      queue: state.queue,
      status: state.status,
      engine: state.engine,
      shuffle: state.shuffle,
      repeat: state.repeat,
      volume: state.volume,
      progressSec: state.progressSec,
      durationSec: state.durationSec,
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
    }))
  );

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioKey = usePreviewStore((s) => decoderKey(s, currentId));
  const video = useVideoStore((s) => s.current);
  const docked = useVideoStore((s) => s.mode === 'bar');
  const seekTimeout = useRef(0);
  const seekVersion = useRef(0);
  const volumeTimeout = useRef(0);
  useEffect(
    () => () => {
      clearTimeout(seekTimeout.current);
      seekTimeout.current = 0;
      ++seekVersion.current;
    },
    [currentId, engine]
  );
  useEffect(() => () => clearTimeout(volumeTimeout.current), []);

  useEffect(() => {
    let last = 0;
    const save = (state = usePlayerStore.getState()) => {
      if (
        !state.currentId ||
        state.engine === 'video' ||
        state.engine === 'none' ||
        state.privateQueue ||
        isDiscreet(state.currentId) ||
        state.status === 'loading'
      )
        return;
      audioCheckpoint(state.currentId, state.progressSec, state.durationSec);
    };
    const flush = () => save();
    const unsubscribe = usePlayerStore.subscribe((current, previous) => {
      if (current.currentId !== previous.currentId) {
        save(previous);
        last = 0;
      }
      if (!current.currentId || current.status === 'loading') return;
      if (
        Math.abs(current.progressSec - last) >= 15 ||
        (current.status === 'paused' && previous.status !== 'paused') ||
        (current.status === 'idle' && previous.status === 'playing')
      ) {
        save(current);
        last = current.progressSec;
      }
    });
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      unsubscribe();
    };
  }, []);

  const itemsById = useMemo(
    () => new Map(items.filter(canPlay).map((item) => [item.id, item])),
    [items]
  );
  const currentEntry = video ?? (currentId ? itemsById.get(currentId) : null);
  const preferredEntry = useMemo(
    () =>
      preferredSelection
        ? (items.find((item) => item.id === preferredSelection.id) ?? null)
        : null,
    [items, preferredSelection]
  );

  const queuedEntries = useMemo(
    () =>
      queue
        .map((id) => itemsById.get(id))
        .filter((entry): entry is LibraryEntry => Boolean(entry)),
    [itemsById, queue]
  );

  const previewEntry =
    currentEntry ?? queuedEntries[0] ?? preferredEntry ?? null;

  const startPlayback = useCallback(
    async (entry: LibraryEntry, desiredQueue?: string[]) => {
      if (!canPlay(entry)) {
        toast.error(t('library.page.toasts.fileMissing'), {
          description: t('library.page.toasts.fileMissingDescription')
        });
        return;
      }

      const ids = desiredQueue?.length
        ? desiredQueue
        : items
            .filter((item) => item.kind === entry.kind && canPlay(item))
            .map((item) => item.id);
      await startMedia(entry, ids, undefined, true);
    },
    [items, t]
  );

  useEffect(() => {
    if (engine !== 'mediaElement') {
      networkAudio.current?.abort();
      networkAudio.current = null;
      const element = audioRef.current;
      if (element?.hasAttribute('src')) {
        element.pause();
        element.removeAttribute('src');
        element.load();
      }
      loadedAudio.current = null;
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
      const end = currentId ? atEnd(currentId) : undefined;
      if (typeof end === 'number') {
        audio.currentTime = end;
        void audio.play().catch(() => pause());
        return;
      }
      if (currentId) finished(currentId);
      if (end === 'stop') {
        audio.currentTime = 0;
        return;
      }
      const nextId = next(false, itemsById);
      if (!nextId) {
        setStatus('idle');
        setProgress(0);
        return;
      }
      const entry = itemsById.get(nextId);
      if (!entry) {
        setStatus('idle');
        return;
      }
      void startPlayback(entry, queue);
    };
    const handlePlay = () => {
      play();
    };
    const handlePause = () => {
      if (
        !audio.ended &&
        !audio.error &&
        loadedAudio.current &&
        usePlayerStore.getState().status === 'playing'
      ) {
        pause();
      }
    };
    const handleError = () => {
      if (!loadedAudio.current) return;
      loadedAudio.current = null;
      networkAudio.current?.abort();
      networkAudio.current = null;
      setOnlineReady(null);
      toast.error(t('library.player.errors.playFailedTitle'), {
        description: t('library.player.errors.html5Description')
      });
      setStatus('idle');
    };

    audio.addEventListener('timeupdate', handleTime);
    audio.addEventListener('durationchange', handleDuration);
    audio.addEventListener('ended', handleEnded);
    audio.addEventListener('play', handlePlay);
    audio.addEventListener('pause', handlePause);
    audio.addEventListener('error', handleError);

    return () => {
      audio.removeEventListener('timeupdate', handleTime);
      audio.removeEventListener('durationchange', handleDuration);
      audio.removeEventListener('ended', handleEnded);
      audio.removeEventListener('play', handlePlay);
      audio.removeEventListener('pause', handlePause);
      audio.removeEventListener('error', handleError);
    };
  }, [
    itemsById,
    currentId,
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
    if (engine !== 'mediaElement') {
      return;
    }
    const audio = audioRef.current;
    if (!audio) {
      return;
    }
    if (!currentEntry || !canPlay(currentEntry)) {
      networkAudio.current?.abort();
      networkAudio.current = null;
      loadedAudio.current = null;
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      setProgress(0);
      setDuration(0);
      return;
    }
    // A failed item may be retried without changing the current id. A
    // repaired link can also change its target while keeping that id.
    if (status === 'idle') return;
    const previous = loadedAudio.current && activeCard(loadedAudio.current);
    if (previous?.id === currentEntry.id) {
      if (isRemote(previous)) {
        // Let an existing stream finish when its copy becomes available.
        if (
          !isRemote(currentEntry) ||
          (previous.webpageUrl === currentEntry.webpageUrl &&
            previous.videoId === currentEntry.videoId &&
            previous.part === currentEntry.part)
        )
          return;
      } else if (!isRemote(currentEntry) && previous.path === currentEntry.path)
        return;
    }

    networkAudio.current?.abort();
    networkAudio.current = null;
    setOnlineReady(null);
    loadedAudio.current = currentEntry;
    const initial = usePlayerStore.getState().progressSec;
    if (isRemote(currentEntry)) {
      const controller = new AbortController();
      networkAudio.current = controller;
      audio.removeAttribute('src');
      audio.load();
      const seek = () => {
        if (initial > 0 && initial < audio.duration)
          audio.currentTime = initial;
      };
      audio.addEventListener('loadedmetadata', seek, {
        once: true,
        signal: controller.signal
      });
      void attachNetwork(audio, currentEntry, initial, controller.signal)
        .then(() => {
          if (!controller.signal.aborted) setOnlineReady(controller);
        })
        .catch((error) => {
          if (controller.signal.aborted) return;
          controller.abort();
          networkAudio.current = null;
          loadedAudio.current = null;
          setStatus('idle');
          toast.error(
            error instanceof Error
              ? error.message
              : i18n.t('listening.linkError')
          );
        });
    } else {
      if (isTauriApp()) audio.crossOrigin = 'anonymous';
      audio.src = resolveMediaSource(currentEntry.path);
      audio.load();
      audio.currentTime = initial;
    }
    setDuration(
      Number.isFinite(currentEntry.durationSec ?? NaN)
        ? (currentEntry.durationSec ?? 0)
        : 0
    );
  }, [currentEntry, engine, setDuration, setProgress, setStatus, status]);

  useAudioLevel(currentEntry, itemsById, audioRef);

  useEffect(() => {
    if (engine !== 'mediaElement') {
      return;
    }
    const audio = audioRef.current;
    if (!audio || !currentEntry) {
      return;
    }
    if (status === 'playing') {
      if (networkAudio.current && onlineReady !== networkAudio.current) return;
      const playPromise = audio.play();
      if (playPromise) {
        playPromise.catch((error) => {
          if (
            error.name === 'AbortError' ||
            usePlayerStore.getState().currentId !== currentEntry.id
          )
            return;
          console.error('playback-bar: audio element play failed', error);
          toast.error(t('library.player.errors.playFailedTitle'), {
            description: t('library.player.errors.html5Description')
          });
          setStatus('idle');
        });
      }
    } else if (status === 'paused') {
      if (!audio.paused) {
        audio.pause();
      }
    } else if (status === 'idle') {
      if (!audio.paused) {
        audio.pause();
      }
      audio.currentTime = 0;
      setProgress(0);
    }
  }, [currentEntry, engine, setProgress, setStatus, status, t, onlineReady]);

  useEffect(() => {
    if (
      !currentId ||
      engine !== 'mpv' ||
      status === 'idle' ||
      status === 'loading'
    )
      return;
    let cancelled = false;
    let timer: number | undefined;
    const tick = async () => {
      try {
        if (pausingForCast(currentId)) return;
        const originalSeek = seekVersion.current;
        const snapshot = await playerState();
        const latest = usePlayerStore.getState();
        if (
          cancelled ||
          pausingForCast(currentId) ||
          latest.currentId !== currentId ||
          latest.status !== status ||
          originalSeek !== seekVersion.current ||
          seekTimeout.current ||
          volumeTimeout.current
        )
          return;
        const transition = nativeHandoff(snapshot, itemsById);
        if (transition === 'accept') {
          // mpv has already switched files. Claim the successor without restarting the decoder.
          finished(currentId);
          next(false, itemsById);
          applySnapshot(
            snapshot.state === 'ended'
              ? { ...snapshot, state: 'playing' }
              : snapshot
          );
          return;
        }
        if (transition === 'discard') {
          // A late edit or timer won the race with mpv. Retire the outdated song and resolve the current queue.
          await discardUnexpectedAudio(currentId);
          if (cancelled || usePlayerStore.getState().currentId !== currentId)
            return;
          snapshot.state = 'ended';
        }
        if (snapshot.state === 'error')
          toast.error(t('library.player.errors.playFailedTitle'));
        if (snapshot.state === 'ended') {
          const end = atEnd(currentId);
          if (typeof end === 'number') {
            const entry = itemsById.get(currentId);
            if (entry) void startMedia(entry, queue, end);
            return;
          }
          if (currentId) finished(currentId);
          if (end === 'stop') return;
          const id = next(false, itemsById);
          const entry = id && itemsById.get(id);
          if (entry) void startPlayback(entry, queue);
          else {
            setStatus('idle');
            setProgress(0);
          }
        } else {
          applySnapshot(snapshot);
        }
      } catch (error) {
        if (!cancelled)
          console.error('playback-bar: unable to refresh backend state', error);
      } finally {
        if (!cancelled)
          timer = window.setTimeout(
            tick,
            status === 'paused'
              ? 4000
              : frequentTicks()
                ? 80
                : closeToJoin()
                  ? 140
                  : 1000
          );
      }
    };
    void tick();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    applySnapshot,
    currentId,
    engine,
    status,
    next,
    queue,
    itemsById,
    setStatus,
    setProgress,
    startPlayback,
    t
  ]);

  const handleTogglePlay = useCallback(() => {
    if (!previewEntry) {
      return;
    }

    if (video) {
      useVideoStore.getState().controls?.toggle();
      return;
    }
    if (currentEntry && engine === 'none') {
      void startMedia(
        currentEntry,
        queue,
        usePlayerStore.getState().progressSec
      );
      return;
    }
    if (!currentEntry && !queue.length && preferredSelection?.play) {
      preferredSelection.play(previewEntry);
      return;
    }
    if (!currentEntry || currentEntry.kind === 'video') {
      void startPlayback(previewEntry, queue);
      return;
    }

    if (status === 'loading') return;
    if (status === 'playing') void pauseAudio();
    else if (status === 'paused') void resumeAudio();
    else void startPlayback(currentEntry, queue);
  }, [
    currentEntry,
    previewEntry,
    preferredSelection,
    video,
    queue,
    startPlayback,
    status,
    engine
  ]);

  const handleSeek = useCallback(
    (value: number, origin?: 'cast') => {
      if (!currentEntry) {
        return;
      }
      if (origin !== 'cast' && engine !== 'video') localSeekDuringCast();
      if (engine === 'none') {
        setProgress(value);
        return;
      }
      if (engine === 'video') {
        useVideoStore.getState().controls?.seek(value);
        return;
      }
      if (engine !== 'mediaElement') {
        const nextPosition = Math.max(0, value);
        setProgress(nextPosition);
        const version = ++seekVersion.current;
        clearTimeout(seekTimeout.current);
        seekTimeout.current = window.setTimeout(async () => {
          // A local command may have taken over while the Cast seek was queued.
          const canRestore = () => {
            const state = usePlayerStore.getState();
            return (
              state.currentId === currentEntry.id &&
              state.engine === engine &&
              state.status === 'paused' &&
              state.progressSec === nextPosition
            );
          };
          try {
            if (origin === 'cast' && !canRestore()) return;
            const snapshot = await playerSeek(Math.round(nextPosition * 1000));
            if (
              version === seekVersion.current &&
              (origin !== 'cast' || canRestore()) &&
              usePlayerStore.getState().currentId === currentEntry.id
            ) {
              applySnapshot(snapshot);
            }
          } catch {
            if (version === seekVersion.current)
              toast.error(t('library.player.errors.playFailedTitle'));
          } finally {
            if (version === seekVersion.current) seekTimeout.current = 0;
          }
        }, 55);
        return;
      }
      const audio = audioRef.current;
      if (!audio) {
        return;
      }
      const nextPosition = Math.max(
        0,
        Math.min(
          value,
          Number.isFinite(audio.duration) ? audio.duration : value
        )
      );
      audio.currentTime = nextPosition;
      setProgress(nextPosition);
    },
    [applySnapshot, currentEntry, engine, setProgress, t]
  );

  usePlaybackTools(currentEntry, audioRef, handleSeek, handleTogglePlay);
  useCastPlayback(currentEntry, audioRef, loadedAudio, handleSeek);

  const handleVolume = useCallback(
    (value: number) => {
      const normalized = Math.min(Math.max(value, 0), 1);
      if (engine !== 'mediaElement') {
        setVolume(normalized);
        clearTimeout(volumeTimeout.current);
        volumeTimeout.current = window.setTimeout(() => {
          volumeTimeout.current = 0;
          if (usePlayerStore.getState().engine !== 'mpv') return;
          void playerSetVolume(
            Math.round(usePlayerStore.getState().volume * 100)
          ).catch(() =>
            toast.error(t('library.player.errors.playFailedTitle'))
          );
        }, 40);
        return;
      }

      setVolume(normalized);
    },
    [engine, setVolume, t]
  );

  const handlePrevious = useCallback(() => {
    const previousId = previous(itemsById);
    if (!previousId) {
      return;
    }
    const entry = itemsById.get(previousId);
    if (!entry) {
      return;
    }
    void startPlayback(entry, queue);
  }, [itemsById, previous, queue, startPlayback]);

  const handleNext = useCallback(() => {
    const nextId = next(true, itemsById);
    if (!nextId) {
      return;
    }
    const entry = itemsById.get(nextId);
    if (!entry) {
      return;
    }
    void startPlayback(entry, queue);
  }, [itemsById, next, queue, startPlayback]);

  const lastAudibleVolume = useRef(0.7);
  useEffect(() => {
    if (volume > 0.01) lastAudibleVolume.current = volume;
  }, [volume]);
  const isMuted = volume <= 0.01;
  const RepeatIcon = repeat === 'one' ? Repeat1 : Repeat;
  const queueIndex = queuedEntries.findIndex((entry) => entry.id === currentId);
  const canGoBack =
    queuedEntries.length > 1 && (queueIndex > 0 || repeat === 'all');
  const canGoForward =
    queuedEntries.length > 1 &&
    (queueIndex < queuedEntries.length - 1 || repeat === 'all');
  const network = useNetworkTracks(previewEntry?.id);
  const labels = previewEntry
    ? deriveMediaLabels(previewEntry)
    : {
        title: t('playbackBar.idleTitle'),
        subtitle: t('workspace.idle')
      };
  const subtitle = [network?.label, labels.subtitle]
    .filter(Boolean)
    .join(' · ');
  const effectiveDuration = currentEntry
    ? durationSec || currentEntry.durationSec || 0
    : 0;
  const effectiveProgress = currentEntry ? progressSec : 0;
  const favorite = useFavoriteStore((s) =>
    previewEntry ? s.ids.has(previewEntry.id) : false
  );
  const toggleFavorite = useFavoriteStore((s) => s.toggle);
  const isActivelyPlaying = Boolean(currentEntry) && status === 'playing';

  useDesktopCommands({
    active: !!currentEntry && status !== 'loading' && status !== 'idle',
    playing: isActivelyPlaying,
    toggle: handleTogglePlay,
    mute: () => handleVolume(isMuted ? lastAudibleVolume.current : 0),
    next: canGoForward ? handleNext : undefined,
    previous: canGoBack ? handlePrevious : undefined
  });
  useMediaSession({
    entry: video ? null : currentEntry,
    playing: isActivelyPlaying,
    duration: effectiveDuration,
    position: effectiveProgress,
    toggle: handleTogglePlay,
    seek: handleSeek,
    next: canGoForward ? handleNext : undefined,
    previous: canGoBack ? handlePrevious : undefined
  });

  const transport = (
    <>
      <ControlButton
        label={t('playbackBar.previous')}
        onClick={handlePrevious}
        disabled={!canGoBack}
      >
        <SkipBack fill="currentColor" />
      </ControlButton>
      <button
        type="button"
        onClick={handleTogglePlay}
        disabled={!previewEntry || status === 'loading'}
        className="k-main-play"
        aria-label={
          status === 'playing'
            ? t('library.actions.pause')
            : t('library.actions.play')
        }
      >
        {status === 'playing' ? (
          <Pause fill="currentColor" />
        ) : (
          <Play fill="currentColor" />
        )}
      </button>
      <ControlButton
        label={t('playbackBar.next')}
        onClick={handleNext}
        disabled={!canGoForward}
      >
        <SkipForward fill="currentColor" />
      </ControlButton>
    </>
  );
  const timeline = (
    <div className="k-player-timeline">
      <span dir="ltr">{formatTime(effectiveProgress)}</span>
      {currentEntry && !miniMode && <QuickLoop entry={currentEntry} />}
      <SeekPreview entry={currentEntry} duration={effectiveDuration}>
        <input
          type="range"
          min={0}
          style={
            {
              '--kava-fill':
                (effectiveDuration
                  ? Math.min(100, (100 * effectiveProgress) / effectiveDuration)
                  : 0) + '%'
            } as CSSProperties
          }
          aria-label={t('manager.seek')}
          aria-valuetext={formatTime(effectiveProgress)}
          max={effectiveDuration || 0}
          step={0.5}
          value={Math.min(effectiveProgress, effectiveDuration || 0)}
          onChange={(event) => handleSeek(Number(event.target.value))}
          disabled={
            !currentEntry ||
            (engine === 'video' && !video) ||
            effectiveDuration <= 0
          }
          className="kava-range kava-range-seek h-2 w-full cursor-pointer appearance-none rounded-full"
        />
      </SeekPreview>
      <span dir="ltr">{formatTime(effectiveDuration)}</span>
    </div>
  );
  const artwork = (
    <span className="k-player-art">
      <MediaArtwork
        source={previewEntry?.artworkPath}
        phoneArtwork={previewEntry?.phoneStream?.artwork}
        kind={previewEntry?.kind}
        title={labels.title}
        mediaPath={previewEntry?.path}
        revision={previewEntry?.sizeBytes}
      />
    </span>
  );

  // Keep a single audio element mounted throughout window and layout changes.
  return (
    <>
      <audio
        key={engine === 'mediaElement' ? audioKey : null}
        ref={audioRef}
        preload="metadata"
        className="hidden"
        aria-hidden="true"
      />
      {miniMode ? (
        <MiniPlayerFrame onRestore={onToggleMiniMode}>
          <div className="mini-track">
            {artwork}
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-2">
                {isActivelyPlaying && <PlaybackIndicator compact />}
                <MarqueeTitle
                  text={labels.title}
                  className="k-player-title flex-1"
                />
              </div>
              <span className="k-player-artist" title={subtitle}>
                {subtitle}
              </span>
            </div>
            <div className="k-player-buttons">
              {transport}
              <DesktopCastStop />
              {onToggleMiniPlayerAlwaysOnTop ? (
                <ControlButton
                  label={
                    miniPlayerAlwaysOnTop
                      ? t('playbackBar.unpinWindow')
                      : t('playbackBar.pinWindow')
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
                      ? t('playbackBar.restoreWindow')
                      : t('playbackBar.expandWindow')
                  }
                  onClick={onToggleMiniMode}
                >
                  <Maximize2 className="h-4 w-4" strokeWidth={2.1} />
                </ControlButton>
              ) : null}
            </div>
          </div>
          {timeline}
        </MiniPlayerFrame>
      ) : (
        <div className={cn('k-player', docked && 'with-video')}>
          <div className="k-player-track">
            <button
              type="button"
              className="k-player-cover"
              onClick={onListen}
              disabled={!previewEntry}
              aria-label={
                video
                  ? t('workspace.video.return') + ' · ' + labels.title
                  : t('workspace.listening')
              }
              title={t(
                video ? 'workspace.video.return' : 'workspace.listening'
              )}
            >
              {docked ? <span className="video-slot" /> : artwork}
              <span className="min-w-0 text-start">
                {isActivelyPlaying ? (
                  <MarqueeTitle
                    text={labels.title}
                    className="k-player-title"
                  />
                ) : (
                  <strong
                    className="k-player-title block truncate"
                    title={labels.title}
                  >
                    {labels.title}
                  </strong>
                )}
                <span className="k-player-artist" title={subtitle}>
                  {subtitle}
                </span>
              </span>
            </button>
            {currentEntry && <ListeningButton entry={currentEntry} />}
            {previewEntry && isRemote(previewEntry) && (
              <KeepOfflineButton entry={previewEntry} compact />
            )}
            {previewEntry && !previewEntry.preview && (
              <ControlButton
                label={t(favorite ? 'manager.unfavorite' : 'manager.favorite')}
                active={favorite}
                onClick={() => void toggleFavorite(previewEntry.id, !favorite)}
              >
                <Heart fill={favorite ? 'currentColor' : 'none'} />
              </ControlButton>
            )}
          </div>

          <div className="k-player-center">
            <div className="k-player-buttons">
              <ControlButton
                label={t('playbackBar.shuffle')}
                active={shuffle}
                onClick={toggleShuffle}
              >
                <Shuffle />
              </ControlButton>
              {transport}
              <ControlButton
                label={t('playbackBar.repeat')}
                active={repeat !== 'off'}
                onClick={cycleRepeat}
              >
                <RepeatIcon />
              </ControlButton>
            </div>
            {timeline}
          </div>

          <div className="k-player-options">
            {currentEntry && !currentEntry.phoneStream && (
              <DesktopCastButton entry={currentEntry} />
            )}
            <ControlButton label={t('manager.playQueue')} onClick={onOpenQueue}>
              <ListMusic />
            </ControlButton>
            <ControlButton
              label={isMuted ? t('playbackBar.unmute') : t('playbackBar.mute')}
              onClick={() =>
                handleVolume(isMuted ? lastAudibleVolume.current : 0)
              }
            >
              {isMuted ? <VolumeX /> : <Volume2 />}
            </ControlButton>
            <input
              type="range"
              min={0}
              max={1}
              step={0.02}
              style={{ '--kava-fill': volume * 100 + '%' } as CSSProperties}
              aria-label={t('manager.volume')}
              aria-valuetext={Math.round(volume * 100) + '%'}
              value={volume}
              onChange={(event) => handleVolume(Number(event.target.value))}
              className="kava-range kava-range-volume"
            />
            {video && (
              <ControlButton
                label={t('workspace.video.return')}
                onClick={onListen}
              >
                <Maximize2 />
              </ControlButton>
            )}
            {video && (
              <ControlButton
                label={t('common.actions.close')}
                onClick={useVideoStore.getState().close}
              >
                <X />
              </ControlButton>
            )}
            {!video && onToggleMiniMode && (
              <ControlButton
                label={t('playbackBar.miniPlayer')}
                onClick={onToggleMiniMode}
              >
                <PictureInPicture2 />
              </ControlButton>
            )}
          </div>
        </div>
      )}
    </>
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
  active,
  children
}: ControlButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="k-playback-action"
      aria-label={label}
      aria-pressed={active}
      title={label}
    >
      {children}
    </button>
  );
}
