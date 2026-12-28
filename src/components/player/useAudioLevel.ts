import { isTauri } from '@tauri-apps/api/core';
import { useEffect, useMemo, useRef, type RefObject } from 'react';
import {
  albumKey,
  fadeEnvelope,
  followingId,
  nextMusic,
  syncSamples,
  type Join
} from '@/lib/audioLevels';
import { categoryOf } from '@/lib/playbackTools';
import { inspectLevels, type QueueIndex } from '@/lib/audioPlan';
import { prepareAudio } from '@/lib/audioPlayback';
import { disposeOutput, setOutput } from '@/lib/htmlLevels';
import { useDesk } from '@/store/deskStore';
import { albumOf, measuredLevel, useLevels } from '@/store/levelStore';
import type { LibraryEntry } from '@/store/libraryStore';
import { useListening } from '@/store/listeningStore';
import { useOrganizer, withTags } from '@/store/organizerStore';
import { usePlayerStore } from '@/store/playerStore';

function useCorrection(entry?: LibraryEntry | null) {
  const id = entry?.id ?? '';
  const prefs = useLevels((s) => s.prefs);
  const samples = useLevels((s) => s.samples);
  const tags = useListening((s) => s.metadata[id]?.gain);
  const original = useOrganizer((s) => s.originals[id]);
  const details = useOrganizer((s) => s.details[id]);
  return useMemo(() => {
    if (
      prefs.mode === 'off' ||
      !entry ||
      !entry.path ||
      entry.preview ||
      entry.missing
    )
      return 0;
    return measuredLevel(
      entry,
      prefs,
      samples,
      albumKey(withTags(details, original)),
      tags
    ).db;
  }, [entry, prefs, samples, tags, original, details]);
}

function useLevelLifetime(
  ref: RefObject<HTMLMediaElement | null>,
  key?: string,
  engine?: string
) {
  useEffect(() => {
    const element = ref.current;
    return () => {
      if (element && !element.isConnected) {
        element.pause();
        element.removeAttribute('src');
        element.load();
        disposeOutput(element);
      }
    };
  }, [ref, key, engine]);
}

export function useVideoLevel(
  entry: LibraryEntry,
  ref: RefObject<HTMLVideoElement | null>
) {
  const db = useCorrection(entry);
  useLevelLifetime(ref, entry.id);
  return db;
}

export function useAudioLevel(
  current: LibraryEntry | null | undefined,
  index: QueueIndex,
  ref: RefObject<HTMLAudioElement | null>
) {
  const engine = usePlayerStore((s) => s.engine);
  const status = usePlayerStore((s) => s.status);
  const queue = usePlayerStore((s) => s.queue);
  const repeat = usePlayerStore((s) => s.repeat);
  const volume = usePlayerStore((s) => s.volume);
  const duration = usePlayerStore((s) => s.durationSec);
  const prefs = useLevels((s) => s.prefs);
  const entry = current?.kind === 'audio' ? current : undefined;
  const id = entry?.id;
  const nextId = useMemo(
    () => followingId({ queue, repeat, currentId: id ?? null }),
    [id, queue, repeat]
  );
  const next = nextId ? index.get(nextId) : undefined;
  const correction = useCorrection(entry);
  const successor = useCorrection(next);
  const discreet = useDesk(
    (s) =>
      s.discreet ||
      (!!s.privateId && (s.privateId === id || s.privateId === nextId))
  );
  const loop = useListening((s) => s.loop);
  const timer = useListening((s) => s.timer);
  const categories = useListening((s) => s.categories);
  const details = useOrganizer((s) => s.details);
  const originals = useOrganizer((s) => s.originals);
  const enabled = prefs.enabled || prefs.mode !== 'off';
  const wasEnabled = useRef(false);
  const ready = status === 'playing' || status === 'paused';
  const options = useMemo<Join | undefined>(() => {
    if (!entry || !prefs.enabled) return;
    const album = (e: LibraryEntry) =>
      albumKey(withTags(details[e.id], originals[e.id]));
    return {
      current: entry,
      next,
      prefs,
      queue: { queue, repeat, currentId: entry.id },
      here: categoryOf(entry, categories[entry.id]),
      there: next ? categoryOf(next, categories[next.id]) : 'music',
      albumA: album(entry),
      albumB: next && album(next),
      timer,
      loop,
      discreet
    };
  }, [
    entry,
    next,
    prefs,
    queue,
    repeat,
    timer,
    loop,
    categories,
    details,
    originals,
    discreet
  ]);
  const fade = options && nextMusic(options);

  useLevelLifetime(ref, id, engine);

  useEffect(() => {
    const { samples } = useLevels.getState();
    const current = syncSamples(samples, index, albumOf);
    if (current !== samples) useLevels.setState({ samples: current });
  }, [index, details, originals]);

  useEffect(() => {
    if (
      entry &&
      enabled &&
      !discreet &&
      ready &&
      (engine === 'mpv' || engine === 'mediaElement')
    ) {
      void inspectLevels(entry, fade === undefined ? undefined : next);
    }
  }, [entry, next, fade, prefs.mode, enabled, discreet, ready, engine]);

  useEffect(() => {
    if (
      !entry ||
      engine !== 'mpv' ||
      !ready ||
      (!enabled && !wasEnabled.current)
    )
      return;
    wasEnabled.current = enabled;
    void prepareAudio(entry, index);
  }, [
    entry,
    engine,
    ready,
    status,
    enabled,
    index,
    correction,
    successor,
    options,
    duration
  ]);

  // On the HTML fallback there is still only one audible element. The edge timer sleeps
  // through the body of a track. A manual change never inherits a previous fade-in.
  const incoming = useRef<{ id: string; seconds: number } | undefined>(
    undefined
  );
  useEffect(() => {
    const audio = ref.current;
    if (incoming.current?.id !== id) incoming.current = undefined;
    if (!audio || !entry || engine !== 'mediaElement') return;
    const enter =
      options && !options.loop && !options.discreet && options.here === 'music'
        ? (incoming.current?.seconds ?? 0)
        : 0;
    const exit = fade ?? 0;
    const ended = () => {
      if (next && exit > 0) incoming.current = { id: next.id, seconds: exit };
    };
    let handle: number | undefined;
    const update = () => {
      window.clearTimeout(handle);
      const at = audio.currentTime;
      const length = audio.duration;
      const shape = fadeEnvelope(at, length, enter, exit);
      // A running network stream may share an identity with a newly saved local file.
      const db =
        !isTauri() || audio.crossOrigin === 'anonymous' ? correction : 0;
      setOutput(audio, volume, db, shape);
      if (
        !audio.paused &&
        Number.isFinite(length) &&
        length > 0 &&
        !audio.ended
      ) {
        const near = at < enter || (exit > 0 && length - at <= exit);
        if (near) handle = window.setTimeout(update, 35);
        else if (exit > 0)
          handle = window.setTimeout(
            update,
            Math.max(
              40,
              ((length - at - exit) * 1000) / Math.max(0.25, audio.playbackRate)
            )
          );
      }
    };
    const events = ['play', 'pause', 'ratechange', 'seeked', 'durationchange'];
    events.forEach((event) => audio.addEventListener(event, update));
    audio.addEventListener('ended', ended, true);
    update();
    return () => {
      window.clearTimeout(handle);
      events.forEach((event) => audio.removeEventListener(event, update));
      audio.removeEventListener('ended', ended, true);
    };
  }, [ref, id, entry, next, engine, correction, volume, options, fade]);
}
