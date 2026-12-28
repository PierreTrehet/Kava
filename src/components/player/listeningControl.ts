import { i18n } from '@/lib/i18n';
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { toast } from 'sonner';
import { isDiscreet, useDesk } from '@/store/deskStore';
import { usePlayerStore } from '@/store/playerStore';
import { useVideoStore, pauseMedia, startMedia } from '@/store/videoStore';
import { useListening, profileFor, metadataFor } from '@/store/listeningStore';
import type { LibraryEntry } from '@/store/libraryStore';
import {
  categoryOf,
  clockLabel,
  loopAt,
  speechSeek,
  type Sleep,
  type Span
} from '@/lib/playbackTools';
import { canPlay } from '@/lib/hybrid';
import type { Marker } from '@/lib/listening';

type Controls = { id: string; seek: (pos: number) => void; toggle: () => void };
let active: Controls | undefined;

export const currentTime = (entry: LibraryEntry) =>
  usePlayerStore.getState().currentId === entry.id
    ? usePlayerStore.getState().progressSec
    : 0;
export function jump(entry: LibraryEntry, at: number, play = false) {
  if (!canPlay(entry)) {
    toast.warning(i18n.t('listening.notAvailable'));
    return;
  }
  const p = usePlayerStore.getState();
  const position = Math.max(
    0,
    Math.min(
      at,
      Math.max(
        0,
        ((p.currentId === entry.id && p.durationSec) ||
          entry.durationSec ||
          Infinity) - 0.04
      )
    )
  );
  const { loop } = useListening.getState();
  if (loop && loopAt(loop, entry.id, position) !== undefined)
    useListening.setState({ loop: undefined });
  if (
    active?.id === entry.id &&
    p.currentId === entry.id &&
    p.status !== 'idle'
  ) {
    active.seek(position);
    if (play && p.status === 'paused') active.toggle();
  } else
    void startMedia(
      entry,
      p.queue.includes(entry.id) ? p.queue : [entry.id],
      position
    );
}
export function skipBy(entry: LibraryEntry, delta: number) {
  const p = usePlayerStore.getState();
  jump(entry, speechSeek(p.progressSec, delta, p.durationSec));
}
export function markHere(
  entry: LibraryEntry,
  text: string,
  time = currentTime(entry),
  end?: number,
  old?: string
) {
  if (isDiscreet(entry.id) || entry.preview)
    throw new Error(i18n.t('listening.bookmarkPolicy'));
  const desk = useDesk.getState();
  const label =
    text.trim().slice(0, 8000) ||
    i18n.t('listening.clipAt', { time: clockLabel(time) });
  const row: Marker = {
    id: old ?? crypto.randomUUID(),
    mediaId: entry.id,
    time,
    end,
    text: label
  };
  desk.set({
    marks: old
      ? desk.marks.map((m) => (m.id === old ? row : m))
      : [...desk.marks, row]
  });
  return row;
}
export function playSpan(entry: LibraryEntry, range: Span) {
  if (!canPlay(entry)) return;
  const loop = { id: entry.id, ...range };
  useListening.setState({ anchor: loop, loop });
  jump(entry, range.start, true);
}
export function stopLoop() {
  useListening.setState({ loop: undefined, anchor: undefined });
}
export function boundary(entry: LibraryEntry, b: boolean) {
  const { anchor } = useListening.getState();
  const now = currentTime(entry);
  if (!b) {
    useListening.setState({
      anchor: { id: entry.id, start: now },
      loop: undefined
    });
    toast.success(i18n.t('listening.pointA') + ' · ' + clockLabel(now));
    return;
  }
  if (!anchor || anchor.id !== entry.id || now - anchor.start < 0.25) {
    toast.info(i18n.t('listening.setAFirst'));
    return;
  }
  playSpan(entry, { start: anchor.start, end: now });
  toast.success(
    i18n.t('listening.loop') +
      ' · ' +
      clockLabel(anchor.start) +
      ' – ' +
      clockLabel(now)
  );
}
export function setSleep(timer?: Sleep) {
  const clockKey = timer?.kind === 'clock' ? crypto.randomUUID() : undefined;
  useListening.setState({ timer, clockKey });
  if (isTauri()) {
    const schedule =
      timer?.kind === 'clock'
        ? [clockKey, Math.max(1, Math.round(timer.at - Date.now()))]
        : null;
    void invoke('listening_sleep', { timer: schedule }).catch(() => {
      if (clockKey && useListening.getState().clockKey === clockKey)
        toast.warning(i18n.t('listening.timerNeedsWindow'));
    });
  }
}
export function extendSleep(minutes: number) {
  const { timer } = useListening.getState();
  const now = Date.now();
  const at = Math.max(now, timer?.kind === 'clock' ? timer.at : now);
  setSleep({
    kind: 'clock',
    at: Math.min(now + 86_399_000, at + 60_000 * minutes)
  });
}
function expire() {
  const { timer } = useListening.getState();
  if (!timer) return;
  setSleep();
  stopLoop();
  const p = usePlayerStore.getState();
  if (p.status === 'playing') void pauseMedia();
  toast.info(i18n.t('listening.timerFinished'));
}

/** Gate automatic queue changes in all three playback engines. */
export function atEnd(id: string) {
  const { timer, loop } = useListening.getState();
  if (
    timer &&
    (timer.kind === 'clock' ? timer.at <= Date.now() : timer.id === id)
  ) {
    setSleep();
    stopLoop();
    usePlayerStore.setState({ status: 'idle', progressSec: 0 });
    toast.info(i18n.t('listening.timerFinished'));
    return 'stop';
  }
  if (loop?.id === id) return loop.start;
}

export const frequentTicks = () => {
  const { timer, loop } = useListening.getState();
  return !!loop || timer?.kind === 'chapter';
};

function setPlaybackRate(element: HTMLMediaElement, speed: number) {
  element.defaultPlaybackRate = speed;
  element.playbackRate = speed;
}

export function usePlaybackTools(
  entry: LibraryEntry | null | undefined,
  audio: RefObject<HTMLAudioElement | null>,
  seek: Controls['seek'],
  toggle: Controls['toggle']
) {
  const id = entry?.id;
  const engine = usePlayerStore((s) => s.engine);
  const status = usePlayerStore((s) => s.status);
  const timer = useListening((s) => s.timer);
  const loop = useListening((s) => s.loop);
  const speed = useListening((s) =>
    entry ? s.profiles[categoryOf(entry, s.categories[entry.id])].speed : 1
  );
  const paused = useRef<{ at: number; id: string; pos: number }>(undefined);

  useLayoutEffect(() => {
    if (!id) return;
    active = { id, seek, toggle };
    return () => {
      active = undefined;
    };
  }, [id, seek, toggle]);
  useEffect(() => {
    if (
      entry &&
      entry.kind === 'audio' &&
      !entry.preview &&
      !isDiscreet(entry.id)
    )
      void metadataFor(entry);
  }, [entry]);
  useEffect(() => {
    const { anchor, loop, timer } = useListening.getState();
    if (anchor && anchor.id !== id)
      useListening.setState({ anchor: undefined });
    if (loop && loop.id !== id) stopLoop();
    if (timer && (!id || (timer.kind !== 'clock' && timer.id !== id)))
      setSleep();
  }, [id]);
  useEffect(() => {
    if (
      !id ||
      !entry ||
      engine === 'video' ||
      engine === 'none' ||
      status === 'idle' ||
      status === 'loading'
    )
      return;
    if (engine === 'mpv' && isTauri()) {
      void invoke('player_speed', { speed }).catch(() =>
        toast.error(i18n.t('listening.invalidSpeed'))
      );
    }
    if (engine === 'mediaElement' && audio.current) {
      setPlaybackRate(audio.current, speed);
    }
  }, [audio, id, entry, engine, speed, status]);
  useEffect(() => {
    if (!entry) return;
    const p = usePlayerStore.getState();
    if (status === 'paused') {
      if (!paused.current || paused.current.id !== entry.id)
        paused.current = { at: Date.now(), id: entry.id, pos: p.progressSec };
      return;
    }
    const previous = paused.current;
    if (status === 'loading') return;
    paused.current = undefined;
    if (
      !previous ||
      status !== 'playing' ||
      previous.id !== entry.id ||
      !profileFor(entry).rewind ||
      Date.now() - previous.at < 600_000 ||
      Math.abs(previous.pos - p.progressSec) > 2 ||
      useListening.getState().loop
    )
      return;
    if (active?.id === entry.id) active.seek(Math.max(0, p.progressSec - 5));
  }, [entry, status]);
  useEffect(() => {
    if (!isTauri()) return;
    const sub = listen<string>('kava-sleep', (event) => {
      if (event.payload === useListening.getState().clockKey) expire();
    });
    return () => {
      void sub.then((stop) => stop());
    };
  }, []);
  useEffect(() => {
    if (timer?.kind !== 'clock') return;
    const t = window.setTimeout(
      () => {
        if (useListening.getState().timer === timer) expire();
      },
      Math.max(1, timer.at - Date.now())
    );
    return () => clearTimeout(t);
  }, [timer]);
  useEffect(() => {
    if (!entry || status !== 'playing' || (!loop && timer?.kind !== 'chapter'))
      return;
    let after = 0;
    const check = () => {
      const p = usePlayerStore.getState();
      if (p.currentId !== entry.id || p.status !== 'playing') return;
      const pos =
        p.engine === 'video'
          ? (useVideoStore.getState().controls?.time?.() ?? p.progressSec)
          : p.engine === 'mediaElement'
            ? (audio.current?.currentTime ?? p.progressSec)
            : p.progressSec;
      if (
        timer?.kind === 'chapter' &&
        timer.id === entry.id &&
        pos >= timer.at
      ) {
        expire();
        return;
      }
      if (!loop || active?.id !== entry.id || performance.now() < after) return;
      const to = loopAt(loop, entry.id, pos);
      if (to !== undefined) {
        after = performance.now() + (p.engine === 'mpv' ? 170 : 70);
        active.seek(to);
      }
    };
    check();
    const interval = window.setInterval(check, 40);
    return () => clearInterval(interval);
  }, [entry, loop, timer, status, audio]);
  useEffect(() => {
    if (!entry) return;
    const keys = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.repeat ||
        (e.target as HTMLElement)?.closest?.(
          'input,textarea,select,[contenteditable=true]'
        ) ||
        document.querySelector('[role=dialog]:not(.video-screen)')
      )
        return;
      if (e.key === '[' || e.key === ']') boundary(entry, e.key === ']');
      else if (e.key === '\\') {
        stopLoop();
        toast.info(i18n.t('listening.loopOff'));
      } else if (e.key.toLowerCase() === 'm' && e.shiftKey) {
        try {
          markHere(entry, '');
          toast.success(i18n.t('listening.markerAdded'));
        } catch {
          toast.info(i18n.t('listening.bookmarkPolicy'));
        }
      } else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  }, [entry]);
}
