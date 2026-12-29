import { canPlay, isRemote } from '@/lib/hybrid';
import { setOutput } from '@/lib/htmlLevels';
import { useVideoLevel } from './useAudioLevel';
import { finished, isDiscreet, useDesk } from '@/store/deskStore';
import {
  useListening,
  useCurrentTrack,
  useProfile,
  categoryFor,
  languageScope,
  chooseTrack,
  rememberInfo
} from '@/store/listeningStore';
import { captionLibrary } from '@/lib/captionLibrary';
import { makeVtt } from '@/lib/captions';
import { langKey } from '@/lib/playbackTools';
import { QuickLoop, SeekPreview } from './SeekPreview';
import { embedded, selectedStreams, subtitlesFor } from './captionPlayback';
import { atEnd } from './listeningControl';
import { ListeningButton } from './ListeningPanel';
import { DesktopCastButton } from './DesktopCast';
import { localSeekDuringCast } from './DesktopCastSession';
import { KeepOfflineButton } from './KeepOfflineButton';
import { attachNetwork, useNetworkTracks } from '@/lib/networkPlayback';
import { Select } from '@/components/ui/Select';
import * as Dialog from '@radix-ui/react-dialog';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react';
import { useMediaSession } from '@/hooks/useMediaSession';
import { useTranslation } from 'react-i18next';
import { i18n } from '@/lib/i18n';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import {
  ArrowLeft,
  Keyboard,
  SlidersHorizontal,
  Captions,
  ExternalLink,
  Expand,
  LoaderCircle,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  RotateCw,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut,
  X
} from 'lucide-react';
import { toast } from 'sonner';
import { openPath } from '@/lib/ipc';
import { formatTime } from '@/lib/mediaFormat';
import { cn } from '@/lib/cn';
import { startMedia, useVideoStore } from '@/store/videoStore';
import { decoderEntry } from '@/store/streamPreview';
import { usePlaybackPositions } from '@/store/playbackPositions';
import type { LibraryEntry } from '@/store/libraryStore';
import { useQueueItems } from '@/components/conversion/dropPlayback';
import { usePlayerStore } from '@/store/playerStore';
import { attachStream, shouldAdapt, type VideoInfo } from './videoStream';

import { sourceText } from '@/components/icons/SourceLabel';
import { SourceIcon } from '@/components/icons/SourceIcon';
import { UNKNOWN_SOURCE_LABEL } from '@/lib/sourceLabels';
import { MediaArtwork } from '@/components/media/MediaArtwork';
import './video.css';

const control = 'video-control';
const videoSpeeds = [0.5, 0.75, 1, 1.25, 1.4, 1.5, 1.75, 2];

function VideoSurface({
  entry,
  queue,
  sourceRevision
}: {
  entry: LibraryEntry;
  queue: LibraryEntry[];
  sourceRevision?: string;
}) {
  const { t } = useTranslation();
  const close = useVideoStore((s) => s.close);
  const mode = useVideoStore((s) => s.mode);
  const setMode = useVideoStore((s) => s.setMode);
  const docked = mode === 'bar';
  const floating = mode === 'pip';
  const repeat = usePlayerStore((s) => s.repeat);
  const open = (item: LibraryEntry) =>
    startMedia(item, usePlayerStore.getState().queue, undefined, true);

  const [fill, setFill] = useState(false);
  const fingers = useRef(new Map<number, [number, number]>());
  const pinch = useRef(0);
  const ignoreTapUntil = useRef(0);
  const distance = () => {
    const [a, b] = fingers.current.values();
    return Math.hypot(b[0] - a[0], b[1] - a[1]);
  };
  const player = useRef<HTMLVideoElement>(null);
  const correction = useVideoLevel(entry, player);
  const root = useRef<HTMLDivElement>(null);
  const [portal, setPortal] = useState<HTMLDivElement | null>(null);
  const attachRoot = useCallback((element: HTMLDivElement | null) => {
    root.current = element;
    setPortal(element);
  }, []);
  const lastSave = useRef(0);
  const [resume] = useState(
    () =>
      useVideoStore.getState().initialPosition ??
      usePlaybackPositions.getState().records.find((r) => r.id === entry.id)
        ?.position ??
      0
  );
  const [info, setInfo] = useState<VideoInfo>();
  const network = useNetworkTracks(entry.id);
  const opened = decoderEntry(entry);
  const remote = isRemote(opened);
  // Saving a preview changes the visible card and its bookmarks. Keep
  // decoding that stream until an actual source edit asks for a new one.
  const request = sourceRevision ? entry : opened;
  const [prepareAttempt, setPrepareAttempt] = useState(0);
  const [position, setPosition] = useState(resume);
  const [duration, setDuration] = useState(entry.durationSec ?? 0);
  const { speed, back, forward } = useProfile(entry);
  const setSpeed = (speed: number) =>
    useListening.getState().profile(categoryFor(entry), { speed });
  const speeds = videoSpeeds.includes(speed)
    ? videoSpeeds
    : [...videoSpeeds, speed].sort((a, b) => a - b);
  const prefs = useCurrentTrack(entry.id);
  const delay = prefs?.delay ?? 0;
  const revision = useListening((s) => s.revision);
  const captionScale = useListening((s) => s.size);
  const contrast = useListening((s) => s.highContrast);
  const volume = usePlayerStore((s) => s.volume);
  const setVolume = usePlayerStore((s) => s.setVolume);
  const lastVolume = useRef(0.7);
  const toggleMute = () => {
    if (volume) lastVolume.current = volume;
    setVolume(volume ? 0 : lastVolume.current);
  };
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [awake, setAwake] = useState(true);
  const [audio, setAudio] = useState(0);
  const [source, setSource] = useState('off');
  const [missingPreference, setMissingPreference] = useState('');
  const caption = source.startsWith('embedded.') ? Number(source.slice(9)) : -1;
  const external = source !== 'off' && caption < 0;
  const [captionsReady, setCaptionsReady] = useState(0);
  const [drag, setDrag] = useState<number>();
  const [adapted, setAdapted] = useState(false);
  const [offset, setOffset] = useState(0);
  const [reload, setReload] = useState(0);
  const idle = useRef<number>(0);
  const time = useRef({ position: resume, duration: entry.durationSec ?? 0 });
  const wantPlay = useRef(true);
  const index = useMemo(
    () => queue.findIndex((item) => item.id === entry.id),
    [queue, entry.id]
  );
  const previous =
    queue[index - 1] ?? (repeat === 'all' ? queue.at(-1) : undefined);
  const next = queue[index + 1] ?? (repeat === 'all' ? queue[0] : undefined);
  const audioTracks = info?.streams.filter((s) => s.kind === 'audio') ?? [];
  const subtitles = subtitlesFor(info?.streams ?? []);
  const videoTrack = info?.streams.find((s) => s.kind === 'video');

  const [tools, setTools] = useState<'settings' | 'keys'>();
  const [lastCaption, rememberCaption] = useState('');
  const selectText = (next: string) => {
    setSource(next);
    if (next !== 'off') rememberCaption(next);
    chooseTrack(entry.id, { source: next });
    setMissingPreference('');
  };
  useEffect(() => {
    if (prefs?.source !== undefined) {
      setSource(prefs.source);
      if (prefs.source !== 'off') rememberCaption(prefs.source);
    }
  }, [prefs?.source]);
  const show = !fullscreen || awake || !playing || loading || error || !!tools;
  const toggleCaptions = () => {
    if (source !== 'off') {
      selectText('off');
      return;
    }
    if (subtitles.length || lastCaption)
      selectText(lastCaption || embedded(subtitles[0].track));
  };
  const upcoming = queue.slice(index + 1, index + 4);
  useEffect(() => {
    const el = player.current;
    if (!el) return;

    const enter = () => {
      setMode('pip');
      setTools(undefined);
    };
    const leave = () => {
      setMode('viewer');
    };
    el.addEventListener('enterpictureinpicture', enter);
    el.addEventListener('leavepictureinpicture', leave);
    // After a control disappears (restart or a mode change), keep keyboard support.
    const restoreFocus = (event: KeyboardEvent) => {
      if (
        event.target !== document.body ||
        event.defaultPrevented ||
        useVideoStore.getState().mode !== 'viewer'
      )
        return;
      if (
        document.querySelector(
          '[role=dialog]:not([aria-modal="false"]),.rail-shade'
        )
      )
        return;
      root.current?.focus({ preventScroll: true });
      if (event.key === 'Escape') {
        event.preventDefault();
        if (document.fullscreenElement)
          void document.exitFullscreen().catch(() => undefined);
        else setMode('bar');
      }
    };
    window.addEventListener('keydown', restoreFocus);
    return () => {
      el.removeEventListener('enterpictureinpicture', enter);
      el.removeEventListener('leavepictureinpicture', leave);
      window.removeEventListener('keydown', restoreFocus);
    };
  }, [setMode]);
  useEffect(() => {
    if (mode === 'viewer') root.current?.focus({ preventScroll: true });
    else setTools(undefined);
  }, [mode]);
  const wake = () => {
    clearTimeout(idle.current);
    setAwake(true);
    idle.current = window.setTimeout(() => setAwake(false), 3200);
  };
  const privatePlayback = useDesk(
    (s) => s.discreet || s.privateId === entry.id
  );
  const masked = useRef(privatePlayback);
  useLayoutEffect(() => {
    if (privatePlayback) masked.current = true;
  }, [privatePlayback]);
  const savePosition = useCallback(() => {
    if (time.current.duration > 0 && !masked.current && !isDiscreet(entry.id))
      usePlaybackPositions
        .getState()
        .save(entry.id, time.current.position, time.current.duration);
  }, [entry.id]);
  const fail = () => {
    wantPlay.current = false;
    setPlaying(false);
    setLoading(false);
    setError(true);
  };
  const restartStream = useCallback((at: number) => {
    setOffset(at);
    setAdapted(true);
    setReload((n) => n + 1);
  }, []);
  const play = useCallback(() => {
    wantPlay.current = true;
    void player.current?.play().catch((error) => {
      if (error.name === 'NotAllowedError') {
        setLoading(false);
        setAwake(true);
      }
    });
  }, []);
  const retry = () => {
    wantPlay.current = true;
    if (info && !remote) restartStream(position);
    else {
      setError(false);
      setLoading(true);
      setPrepareAttempt((attempt) => attempt + 1);
    }
  };
  const toggle = () => {
    if (error) return retry();
    if (!player.current) return;
    if (player.current.paused) {
      if (player.current.ended && adapted) restartStream(0);
      play();
    } else {
      wantPlay.current = false;
      player.current.pause();
    }
  };
  const seek = (value: number) => {
    const el = player.current;
    if (!el || !info || !duration || !Number.isFinite(value)) return;
    localSeekDuringCast();
    const at = Math.max(0, Math.min(value, duration - 0.05));
    setDrag(undefined);
    setPosition(at);
    time.current.position = at;
    if (adapted) {
      for (let i = 0; i < el.buffered.length; i++) {
        if (
          el.buffered.start(i) <= at - offset &&
          el.buffered.end(i) > at - offset
        ) {
          el.currentTime = at - offset;
          return;
        }
      }
      restartStream(at);
    } else {
      el.currentTime = at;
    }
  };
  const full = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await root.current?.requestFullscreen();
    } catch {
      toast.error(t('manager.actionFailed'));
    }
  };
  const pip = async () => {
    if (!player.current) return;
    try {
      if (document.pictureInPictureElement)
        await document.exitPictureInPicture();
      else await player.current.requestPictureInPicture();
    } catch {
      toast.error(t('manager.actionFailed'));
    }
  };
  const openExternal = async () => {
    try {
      const result = await openPath(entry.path);
      if (!result.ok) throw new Error();
      close();
    } catch {
      toast.error(t('library.player.errors.openExternal'));
    }
  };

  useEffect(() => {
    const onFull = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFull);
    window.addEventListener('pagehide', savePosition);
    return () => {
      document.removeEventListener('fullscreenchange', onFull);
      window.removeEventListener('pagehide', savePosition);
      clearTimeout(idle.current);
      savePosition();
    };
  }, [savePosition]);

  useEffect(() => {
    let alive = true;
    const preparation = remote
      ? Promise.resolve<VideoInfo>({
          path: '',
          durationSec: opened.durationSec,
          streams: []
        })
      : invoke<VideoInfo>('video_prepare', { path: opened.path });
    void preparation
      .then((value) => {
        if (!alive) return;
        if (value.durationSec) {
          setDuration(value.durationSec);
          time.current.duration = value.durationSec;
        }
        rememberInfo(opened, value);
        const selection = selectedStreams(opened, value);
        setAudio(selection.audio);
        setSource(selection.source);
        if (selection.source !== 'off') rememberCaption(selection.source);
        setMissingPreference(selection.missing);
        if (selection.missing)
          toast.info(
            i18n.t('listening.trackFallback', { name: selection.missing })
          );
        const adapt = shouldAdapt(value) || selection.audio !== 0;
        if (adapt) {
          setAdapted(true);
          setOffset(resume);
        }
        setInfo(value);
      })
      .catch(() => {
        if (alive) fail();
      });
    return () => {
      alive = false;
    };
  }, [opened, remote, resume, prepareAttempt]);

  useEffect(() => {
    const el = player.current;
    if (!el || !info) return;
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError(false);
    const initial = remote ? time.current.position : resume;
    const loaded = () => {
      if (
        !adapted &&
        initial &&
        Number.isFinite(el.duration) &&
        initial < el.duration - 1
      )
        el.currentTime = initial;
      if (wantPlay.current) play();
      else setLoading(false);
    };
    const onFail = () => {
      if (signal.aborted) return;
      controller.abort();
      if (!adapted && !remote) restartStream(time.current.position);
      else fail();
    };
    el.addEventListener('loadedmetadata', loaded, { once: true, signal });
    // WebView2 can accept only the audio stream and silently drop the video.
    // Wait for actual frame data before deciding the native path is unusable.
    if (!adapted && info.streams.some((stream) => stream.kind === 'video')) {
      el.addEventListener(
        'loadeddata',
        () => {
          if (!el.videoWidth || !el.videoHeight) onFail();
        },
        { once: true, signal }
      );
    }
    el.addEventListener('error', onFail, { once: true, signal });
    if (remote) {
      void attachNetwork(el, request, initial, signal).catch((error) => {
        if (signal.aborted) return;
        if (error instanceof Error) toast.error(error.message);
        onFail();
      });
    } else if (adapted)
      void attachStream(el, info, offset, audio, signal).catch(onFail);
    else el.src = convertFileSrc(info.path);
    return () => {
      controller.abort();
      el.pause();
      el.removeAttribute('src');
      el.load();
    };
  }, [
    info,
    request,
    remote,
    offset,
    audio,
    adapted,
    reload,
    resume,
    play,
    restartStream,
    sourceRevision
  ]);

  useEffect(() => {
    const el = player.current;
    if (!el) return;
    el.playbackRate = speed;
    el.defaultPlaybackRate = speed;
    setOutput(el, volume, correction);
    el.muted = volume === 0;
  }, [speed, volume, reload, info, correction]);

  useEffect(() => {
    const el = player.current;
    if (!el || !info || source === 'off') return;
    const track = document.createElement('track');
    let active = true;
    let url = '';
    const read = external
      ? captionLibrary
          .get(entry.id, source)
          .then((track) => makeVtt(track.cues))
      : invoke<string>('video_captions', { path: entry.path, track: caption });
    void read
      .then((text) => {
        if (!active) return;
        url = URL.createObjectURL(new Blob([text], { type: 'text/vtt' }));
        track.kind = 'subtitles';
        track.default = true;
        track.src = url;
        track.onload = () => {
          if (!active) return;
          const shift = offset - delay;
          if (shift && track.track.cues) {
            const cues = Array.from(track.track.cues);
            for (const cue of cues) {
              if (cue.endTime <= shift) track.track.removeCue(cue);
              else {
                cue.startTime = Math.max(0, cue.startTime - shift);
                cue.endTime -= shift;
              }
            }
          }
          track.track.mode = 'showing';
          setCaptionsReady((v) => v + 1);
        };
        el.appendChild(track);
        track.track.mode = 'hidden';
      })
      .catch(() => {
        if (active) {
          setSource('off');
          toast.error(t('manager.actionFailed'));
        }
      });
    return () => {
      active = false;
      track.remove();
      if (url) URL.revokeObjectURL(url);
    };
  }, [
    info,
    caption,
    entry.path,
    entry.id,
    source,
    external,
    delay,
    revision,
    offset,
    reload,
    t
  ]);

  useEffect(() => {
    const cues = player.current?.textTracks[0]?.cues;
    if (!cues) return;
    for (const cue of Array.from(cues)) {
      if (
        cue instanceof VTTCue &&
        cue.snapToLines &&
        (cue.line === 'auto' || cue.line === -5)
      ) {
        cue.line = fullscreen && show ? -5 : 'auto';
      }
    }
  }, [captionsReady, show, fullscreen]);

  // The same video element owns the stream in the viewer and in the bar.
  useLayoutEffect(() => {
    useVideoStore.setState({
      controls: {
        toggle,
        seek,
        castState: () => {
          const el = player.current;
          if (
            !el ||
            !info ||
            remote ||
            error ||
            el.error ||
            el.ended ||
            el.readyState < 1
          )
            return null;
          return { paused: el.paused, position: offset + el.currentTime };
        },
        time: () =>
          player.current
            ? offset + player.current.currentTime
            : time.current.position
      }
    });
  });
  useEffect(() => {
    if (
      useVideoStore.getState().current?.id !== entry.id ||
      usePlayerStore.getState().currentId !== entry.id
    )
      return;
    usePlayerStore.setState({
      status: playing
        ? 'playing'
        : loading && wantPlay.current
          ? 'loading'
          : 'paused',
      progressSec: position,
      durationSec: duration
    });
  }, [entry.id, playing, loading, position, duration]);

  useMediaSession({
    entry,
    playing,
    duration,
    position,
    speed,
    toggle,
    seek,
    previous: previous ? () => open(previous) : undefined,
    next: next ? () => open(next) : undefined
  });

  const keyboard = (event: ReactKeyboardEvent) => {
    wake();
    if (
      tools ||
      docked ||
      floating ||
      event.defaultPrevented ||
      !event.currentTarget.contains(event.target as Node)
    )
      return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (document.fullscreenElement) void full();
      else setMode('bar');
      return;
    }
    if (
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      (event.target as Element).closest('select,input')
    )
      return;
    if (
      (event.target as Element).closest('button') &&
      (event.key === ' ' || event.key === 'Enter')
    )
      return;
    switch (event.key.toLowerCase()) {
      case ' ':
      case 'k':
        toggle();
        break;
      case 'arrowright':
      case 'l':
        seek(position + forward);
        break;
      case 'arrowleft':
      case 'j':
        seek(position - back);
        break;
      case 'home':
        seek(0);
        break;
      case 'arrowup':
        setVolume(volume + 0.05);
        break;
      case 'arrowdown':
        setVolume(volume - 0.05);
        break;
      case '?':
        setTools('keys');
        break;
      case 'c':
        toggleCaptions();
        break;
      case 'z':
        setFill((value) => !value);
        break;
      case 'f':
        void full();
        break;
      case 'm':
        toggleMute();
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  const closeTools = () => {
    setTools(undefined);
    root.current?.focus({ preventScroll: true });
  };
  const keyMap = [
    ['J / ←', t('manager.back10')],
    ['K', t('workspace.video.toggle')],
    ['L / →', t('manager.skip10')],
    ['M', t('workspace.video.mute')],
    ['↑ / ↓', t('manager.volume')],
    ['F', t('manager.fullscreen')],
    ['Z', t('framing.fill')],
    ...(subtitles.length ? [['C', t('manager.captions')]] : [])
  ];
  return (
    <div
      ref={attachRoot}
      tabIndex={-1}
      role={mode !== 'viewer' ? undefined : 'dialog'}
      aria-modal={mode !== 'viewer' ? undefined : false}
      aria-labelledby="video-heading"
      aria-describedby="video-details"
      inert={mode !== 'viewer'}
      onKeyDown={keyboard}
      onPointerMove={wake}
      onPointerDown={wake}
      onFocus={wake}
      className={cn(
        'video-screen',
        !show && 'video-sleep',
        docked && 'video-docked',
        floating && 'video-floating'
      )}
    >
      <div className="video-stage">
        <video
          ref={player}
          crossOrigin={remote ? undefined : 'anonymous'}
          style={
            {
              '--caption-scale': captionScale / 100,
              '--caption-background': contrast ? '#000' : 'rgba(7,22,17,.72)'
            } as React.CSSProperties
          }
          aria-label={entry.title}
          playsInline
          preload="auto"
          className={cn(
            'kava-video',
            fill && mode === 'viewer' && 'video-fill'
          )}
          onPointerDown={(event) => {
            if (event.pointerType !== 'touch') return;
            event.currentTarget.setPointerCapture(event.pointerId);
            fingers.current.set(event.pointerId, [
              event.clientX,
              event.clientY
            ]);
            if (fingers.current.size === 2) pinch.current = distance();
          }}
          onPointerMove={(event) => {
            if (!fingers.current.has(event.pointerId)) return;
            fingers.current.set(event.pointerId, [
              event.clientX,
              event.clientY
            ]);
            if (fingers.current.size !== 2 || !pinch.current) return;
            const delta = distance() - pinch.current;
            if (Math.abs(delta) > 24) {
              setFill(delta > 0);
              pinch.current = 0;
            }
          }}
          onLostPointerCapture={(event) => {
            if (fingers.current.size >= 2)
              ignoreTapUntil.current = performance.now() + 400;
            fingers.current.delete(event.pointerId);
          }}
          onClick={(event) => {
            if (performance.now() < ignoreTapUntil.current) return;
            event.currentTarget.focus({ preventScroll: true });
            toggle();
          }}
          onDoubleClick={() => {
            if (performance.now() >= ignoreTapUntil.current) void full();
          }}
          onPlaying={() => {
            setPlaying(true);
            setLoading(false);
            wake();
          }}
          onPause={() => {
            setPlaying(false);
            savePosition();
          }}
          onWaiting={() => setLoading(true)}
          onCanPlay={() => setLoading(false)}
          onDurationChange={(e) => {
            const total = e.currentTarget.duration;
            if (
              Number.isFinite(total) &&
              total > 0 &&
              (!adapted || !time.current.duration)
            ) {
              time.current.duration = total + offset;
              setDuration(total + offset);
            }
          }}
          onTimeUpdate={(e) => {
            if (e.currentTarget.readyState === 0) return;
            const value = offset + e.currentTarget.currentTime;
            time.current.position = value;
            setPosition(value);
            if (Date.now() - lastSave.current >= 5_000) {
              lastSave.current = Date.now();
              savePosition();
            }
          }}
          onEnded={() => {
            const end = atEnd(entry.id);
            if (typeof end === 'number') {
              seek(end);
              play();
              return;
            }
            finished(entry.id);
            time.current.position = 0;
            savePosition();
            wantPlay.current = false;
            setPlaying(false);
            if (end === 'stop') {
              seek(0);
              setPosition(0);
              return;
            }
            if (repeat === 'one' || next?.id === entry.id) {
              seek(0);
              play();
            } else if (next) open(next);
            else setPosition(0);
          }}
        />
        {loading && !error && (
          <div
            role="status"
            aria-label={t('library.page.toasts.videoPreparing')}
            className="pointer-events-none absolute inset-0 flex items-center justify-center"
          >
            <LoaderCircle
              size={42}
              className="animate-spin text-[var(--gold)]"
            />
          </div>
        )}
        {error && (
          <div
            role="alert"
            className="absolute inset-0 m-auto h-fit max-w-md space-y-3 px-5 text-center"
          >
            <p className="text-xl font-bold">
              {t('library.page.toasts.embeddedUnavailableTitle')}
            </p>
            <button
              className={control + ' gap-2 bg-white/15 px-4'}
              onClick={retry}
            >
              <RotateCw size={17} />
              {t('common.actions.retry')}
            </button>
          </div>
        )}
        {resume > 0 && position >= 2 && position < resume + 12 && !error && (
          <button
            className="video-restart"
            onClick={() => {
              root.current?.focus({ preventScroll: true });
              seek(0);
            }}
          >
            <RotateCcw size={16} />
            {t('manager.restart')}
          </button>
        )}
      </div>
      <header className="video-header">
        <button
          className={control}
          aria-label={t('playbackBar.miniPlayer')}
          title={t('playbackBar.miniPlayer')}
          onClick={() => setMode('bar')}
        >
          <ArrowLeft />
        </button>
        <div className="min-w-0 flex-1">
          <h1
            id="video-heading"
            className="k-minor truncate"
            title={entry.title}
          >
            {entry.title}
          </h1>
          <p id="video-details" className="mt-1 truncate text-white/80">
            <SourceIcon source={entry.sourceLabel} className="me-1.5" />
            {[
              entry.uploader,
              entry.phoneStream || entry.sourceLabel === UNKNOWN_SOURCE_LABEL
                ? null
                : sourceText(entry.sourceLabel, t),
              remote
                ? network?.label
                : entry.path.split('.').pop()?.toUpperCase(),
              videoTrack?.width && videoTrack?.height
                ? videoTrack.width + ' × ' + videoTrack.height
                : null,
              videoTrack?.codec?.toUpperCase(),
              adapted ? t('manager.compatible') : null
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
        <ListeningButton entry={entry} video />
        {mode === 'viewer' && !entry.phoneStream && (
          <DesktopCastButton entry={entry} video container={portal} />
        )}
        {remote ? (
          <KeepOfflineButton entry={entry} />
        ) : (
          <button
            className="video-external"
            aria-label={t('manager.external')}
            title={t('manager.external')}
            onClick={() => void openExternal()}
          >
            <ExternalLink size={17} />
            <span>{t('manager.external')}</span>
          </button>
        )}
        <button
          className={control}
          aria-label={t('common.actions.close')}
          title={t('common.actions.close')}
          onClick={close}
        >
          <X />
        </button>
      </header>
      <footer className="video-footer">
        <div className="video-timeline" dir="ltr">
          <span>{formatTime(drag ?? position)}</span>
          <QuickLoop entry={entry} />
          <SeekPreview entry={entry} duration={duration}>
            <input
              type="range"
              className="video-position"
              aria-label={t('manager.seek')}
              aria-valuetext={formatTime(drag ?? position)}
              disabled={error || !info || !duration}
              min={0}
              max={duration || 1}
              step={0.1}
              value={drag ?? Math.min(duration, position)}
              onChange={(event) => setDrag(Number(event.target.value))}
              onPointerUp={(event) => seek(Number(event.currentTarget.value))}
              onPointerCancel={() => setDrag(undefined)}
              onKeyUp={(event) => seek(Number(event.currentTarget.value))}
              onBlur={() => {
                if (drag !== undefined) seek(drag);
              }}
            />
          </SeekPreview>
          <span>{formatTime(duration)}</span>
        </div>
        <div className="video-controls">
          <div className="video-transport">
            {queue.length > 1 && (
              <button
                className={control}
                aria-label={t('playbackBar.previous')}
                disabled={!previous}
                onClick={() => open(previous)}
              >
                <SkipBack size={19} />
              </button>
            )}
            <button
              className={control}
              aria-label={t('manager.back10').replace('10', String(back))}
              title={t('manager.back10').replace('10', String(back))}
              onClick={() => seek(position - back)}
            >
              <RotateCcw size={18} />
            </button>
            <button
              disabled={error || !info}
              aria-label={t(
                playing ? 'library.actions.pause' : 'library.actions.play'
              )}
              onClick={toggle}
              className="video-primary"
            >
              {playing ? (
                <Pause size={22} fill="currentColor" />
              ) : (
                <Play size={22} fill="currentColor" />
              )}
            </button>
            <button
              className={control}
              aria-label={t('manager.skip10').replace('10', String(forward))}
              title={t('manager.skip10').replace('10', String(forward))}
              onClick={() => seek(position + forward)}
            >
              <RotateCw size={18} />
            </button>
            {queue.length > 1 && (
              <button
                className={control}
                aria-label={t('playbackBar.next')}
                disabled={!next}
                onClick={() => open(next)}
              >
                <SkipForward size={19} />
              </button>
            )}
            <button
              className={control}
              aria-label={t(
                !volume ? 'playbackBar.unmute' : 'playbackBar.mute'
              )}
              onClick={toggleMute}
            >
              {!volume ? <VolumeX size={20} /> : <Volume2 size={20} />}
            </button>
            <input
              className="video-volume"
              dir="ltr"
              type="range"
              aria-label={t('manager.volume')}
              min={0}
              max={1}
              step={0.01}
              value={volume}
              onChange={(e) => {
                setVolume(Number(e.target.value));
              }}
            />
          </div>
          <div className="video-actions">
            <Select
              className="video-speed"
              aria-label={t('manager.speed')}
              title={t('manager.speed')}
              value={speed}
              onChange={(event) => setSpeed(Number(event.target.value))}
            >
              {speeds.map((v) => (
                <option key={v} value={v}>
                  {v}×
                </option>
              ))}
            </Select>
            {(subtitles.length > 0 || external || !!lastCaption) && (
              <button
                className={control}
                title={t('manager.captions')}
                aria-label={t('manager.captions')}
                aria-pressed={source !== 'off'}
                onClick={toggleCaptions}
              >
                <Captions />
              </button>
            )}
            <button
              className={control}
              aria-label={t('workspace.video.settings')}
              title={t('workspace.video.settings')}
              onClick={() => setTools('settings')}
            >
              <SlidersHorizontal />
            </button>
            {document.pictureInPictureEnabled && (
              <button
                className={control}
                title={t('manager.pip')}
                aria-label={t('manager.pip')}
                onClick={() => void pip()}
              >
                <PictureInPicture2 size={20} />
              </button>
            )}
            <button
              className={control}
              aria-label={t(
                fullscreen ? 'manager.leaveFullscreen' : 'manager.fullscreen'
              )}
              title={t('manager.fullscreen')}
              onClick={() => void full()}
            >
              {fullscreen ? <Minimize size={20} /> : <Expand size={21} />}
            </button>
          </div>
        </div>
        {!fullscreen && (
          <div className="video-strip">
            <button
              className="video-keys"
              onClick={() => setTools('keys')}
              title={t('workspace.video.keys') + ' (?)'}
              aria-label={t('workspace.video.keys')}
            >
              <Keyboard size={19} />
              <span>{t('workspace.video.keys')}</span>
            </button>
            {upcoming.length > 0 && (
              <nav aria-label={t('manager.upNext')}>
                <strong>{t('manager.upNext')}</strong>
                {upcoming.map((item) => (
                  <button
                    key={item.id}
                    title={item.title}
                    onClick={() => open(item)}
                  >
                    <span className="video-cover">
                      <MediaArtwork
                        title={item.title}
                        source={item.artworkPath}
                        phoneArtwork={item.phoneStream?.artwork}
                        kind={item.kind}
                        mediaPath={item.path}
                        revision={item.sizeBytes}
                      />
                    </span>
                    <span className="truncate">{item.title}</span>
                  </button>
                ))}
              </nav>
            )}
          </div>
        )}
      </footer>
      {tools && (
        <Dialog.Root
          open
          onOpenChange={(visible) => {
            if (!visible) closeTools();
          }}
        >
          <Dialog.Portal container={portal}>
            <Dialog.Overlay className="video-shade" />
            <Dialog.Content
              className={cn(
                'k-panel video-tools',
                tools === 'settings' ? 'video-settings' : 'modal'
              )}
              aria-describedby={undefined}
              onCloseAutoFocus={(e) => {
                e.preventDefault();
                root.current?.focus({ preventScroll: true });
              }}
            >
              <header>
                <Dialog.Title className="k-minor">
                  {t(
                    tools === 'settings'
                      ? 'workspace.video.settings'
                      : 'workspace.video.keys'
                  )}
                </Dialog.Title>
                <Dialog.Close
                  className="k-icon"
                  aria-label={t('common.actions.close')}
                >
                  <X />
                </Dialog.Close>
              </header>
              {tools === 'settings' ? (
                <>
                  <button
                    type="button"
                    className="k-button"
                    aria-pressed={fill}
                    onClick={() => {
                      setFill(!fill);
                      closeTools();
                    }}
                  >
                    {fill ? <ZoomOut /> : <ZoomIn />}
                    {t(fill ? 'framing.fit' : 'framing.fill')}
                  </button>
                  {!!network?.choices.length && (
                    <label>
                      {t('listening.qualityLanguage')}
                      <span className="k-field">
                        <SlidersHorizontal />
                        <Select
                          aria-label={t('listening.qualityLanguage')}
                          value={network.selected}
                          onChange={(e) =>
                            network.select(Number(e.target.value))
                          }
                        >
                          <option value={-1}>{t('listening.auto')}</option>
                          {network.choices.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.label}
                            </option>
                          ))}
                        </Select>
                      </span>
                    </label>
                  )}
                  {missingPreference && (
                    <p role="status" className="k-muted">
                      {t('listening.missingTrack')} · {missingPreference}
                    </p>
                  )}
                  {audioTracks.length > 0 && (
                    <label>
                      {t('manager.audioTrack')}
                      <span className="k-field">
                        <Volume2 />
                        <Select
                          value={audio}
                          disabled={audioTracks.length === 1}
                          aria-label={t('manager.audioTrack')}
                          onChange={(e) => {
                            const selected = Number(e.target.value);
                            setAudio(selected);
                            setMissingPreference('');
                            chooseTrack(entry.id, { audio: selected });
                            const lang = langKey(
                              audioTracks[selected]?.language
                            );
                            if (lang && !isDiscreet(entry.id))
                              useListening
                                .getState()
                                .language(languageScope(entry).key, {
                                  audio: lang
                                });
                            restartStream(position);
                          }}
                        >
                          {audioTracks.map((track, i) => (
                            <option key={track.index} value={i}>
                              {track.label ||
                                t('manager.audioTrack') + ' ' + (i + 1)}
                            </option>
                          ))}
                        </Select>
                      </span>
                    </label>
                  )}
                  {(subtitles.length > 0 || external) && (
                    <label>
                      {t('manager.captions')}
                      <span className="k-field">
                        <Captions />
                        <Select
                          value={external ? -2 : caption}
                          aria-label={t('manager.captions')}
                          onChange={(e) => {
                            const n = Number(e.target.value);
                            if (n === -2) return;
                            selectText(n >= 0 ? embedded(n) : 'off');
                            const lang = langKey(
                              subtitles.find((s) => s.track === n)?.language
                            );
                            if (lang && !isDiscreet(entry.id))
                              useListening
                                .getState()
                                .language(languageScope(entry).key, {
                                  subtitle: lang
                                });
                          }}
                        >
                          <option value={-1}>{t('manager.disable')}</option>
                          {external && (
                            <option value={-2}>
                              {t('listening.attachedTrack')}
                            </option>
                          )}
                          {subtitles.map((track) => (
                            <option key={track.track} value={track.track}>
                              {track.label ||
                                t('manager.captions') + ' ' + (track.track + 1)}
                            </option>
                          ))}
                        </Select>
                      </span>
                    </label>
                  )}
                  <label>
                    {t('manager.speed')}
                    <span className="k-field">
                      <Select
                        value={speed}
                        aria-label={t('manager.speed')}
                        onChange={(e) => setSpeed(Number(e.target.value))}
                      >
                        {speeds.map((v) => (
                          <option key={v} value={v}>
                            {v}×
                          </option>
                        ))}
                      </Select>
                    </span>
                  </label>
                  <button
                    className="k-button soft"
                    onClick={() => setTools('keys')}
                  >
                    <Keyboard />
                    {t('workspace.video.keys')}
                  </button>
                </>
              ) : (
                <>
                  <dl>
                    {keyMap.map(([key, action]) => (
                      <div key={key}>
                        <dt>
                          <kbd className="k-key" dir="ltr">
                            {key}
                          </kbd>
                        </dt>
                        <dd>{action}</dd>
                      </div>
                    ))}
                  </dl>
                  <Dialog.Close className="k-button primary self-end">
                    <ArrowLeft />
                    {t('workspace.video.return')}
                  </Dialog.Close>
                </>
              )}
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      )}
    </div>
  );
}

export default function VideoPlayer() {
  const current = useVideoStore((s) => s.current);
  const ids = usePlayerStore((s) => s.queue);
  const items = useQueueItems();
  const { queue, sourceRevision } = useMemo(() => {
    const byId = new Map(items.map((item) => [item.id, item]));
    // A saved item is reopened by id. Only an explicit change to the
    // reference should reconnect its decoder. Metadata edits, moving it in
    // a playlist and adding a local copy must not interrupt a stream.
    const saved =
      current && isRemote(current) && !current.preview
        ? (byId.get(current.id) ?? current)
        : null;
    const sourceRevision =
      saved &&
      current &&
      (saved.webpageUrl !== current.webpageUrl ||
        saved.part !== current.part ||
        saved.videoId !== current.videoId)
        ? JSON.stringify([saved.webpageUrl, saved.part, saved.videoId])
        : undefined;
    if (current) byId.set(current.id, current);
    return {
      sourceRevision,
      queue: ids
        .map((id) => byId.get(id))
        .filter((item): item is LibraryEntry => canPlay(item))
    };
  }, [ids, items, current]);
  return current ? (
    <VideoSurface
      key={decoderEntry(current).id}
      entry={current}
      queue={queue}
      sourceRevision={sourceRevision}
    />
  ) : null;
}
