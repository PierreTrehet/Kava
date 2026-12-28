import { invoke } from '@tauri-apps/api/core';
import { isTauriApp } from '@/lib/tauri';
import { i18n } from '@/lib/i18n';
import { isRemote } from '@/lib/hybrid';
import { create } from 'zustand';
import { toast } from 'sonner';
import { isDiscreet } from '@/store/deskStore';
import { useLibraryStore, type LibraryEntry } from '@/store/libraryStore';
import { usePlayerStore } from '@/store/playerStore';
import { decoderEntry } from '@/store/streamPreview';
import { pauseMedia, useVideoStore } from '@/store/videoStore';
import { playerState } from '@/pages/Library/player-ipc';
import { useLayoutEffect, type RefObject } from 'react';

type Snapshot = {
  session: string;
  id: string;
  phase: 'waiting' | 'preparing' | 'loading' | 'playing' | 'paused' | 'ended';
  position?: number | null;
  reason?:
    | 'stopped'
    | 'finished'
    | 'error'
    | 'expired'
    | 'cancelled'
    | 'disconnected'
    | null;
};
type Issue =
  'busy' | 'chrome' | 'network' | 'media' | 'gone' | 'failed' | 'disconnected';
type View = {
  panel?: string;
  issue?: Issue;
  phase?: Exclude<Snapshot['phase'], 'ended'> | 'starting' | 'stopping';
  position?: number;
};
export const useDesktopCast = create<View>(() => ({}));
type Local = {
  entry?: LibraryEntry | null;
  audio: RefObject<HTMLAudioElement | null>;
  loaded: RefObject<LibraryEntry | null>;
  seek: (value: number, origin: 'cast') => void;
};
type Transfer = {
  entry: LibraryEntry;
  engine: ReturnType<typeof usePlayerStore.getState>['engine'];
  session?: string;
  timer?: number;
  stopping?: boolean;
  restore: boolean;
  prepared?: boolean;
  pausedAt?: number;
  position?: number;
};
// PlaybackBar stays mounted behind the video surface. Neither the modal nor
// the other Cast triggers own a timer or a copy of the playback session.
let local: Local | undefined;
let active: Transfer | undefined;

// pauseAudio marks the store as paused before the serialized native command.
// Ignore an in-flight mpv poll from that interval until we verify the decoder.
export const pausingForCast = (id: string) =>
  active?.entry.id === id && active.prepared && active.pausedAt === undefined;

function inLibrary(entry: LibraryEntry) {
  return useLibraryStore
    .getState()
    .items.some(
      (item) =>
        item.id === entry.id &&
        item.path === entry.path &&
        !item.missing &&
        !item.preview
    );
}

function elementState() {
  const state = usePlayerStore.getState();
  if (state.engine === 'video')
    return useVideoStore.getState().controls?.castState?.();
  const audio = local?.audio.current;
  if (!audio || audio.error || audio.ended || audio.readyState < 1) return null;
  return { paused: audio.paused, position: audio.currentTime };
}

function loadedAudio(entry: LibraryEntry) {
  const loaded = local?.loaded.current;
  return (
    loaded?.id === entry.id &&
    loaded.path === entry.path &&
    !loaded.preview &&
    !isRemote(loaded)
  );
}
export function available(entry: LibraryEntry) {
  const p = usePlayerStore.getState();
  const video = useVideoStore.getState().current;
  const format =
    entry.kind === 'video'
      ? /\.(?:mp4|m4v|webm)$/i
      : /\.(?:mp3|m4a|m4b|flac|wav|ogg|opus|aac)$/i;
  return (
    isTauriApp() &&
    !!entry.path &&
    !entry.preview &&
    !entry.missing &&
    /^[a-z]:[\\/]/i.test(entry.path) &&
    format.test(entry.path) &&
    p.currentId === entry.id &&
    (p.status === 'playing' || p.status === 'paused') &&
    (entry.kind === 'video'
      ? p.engine === 'video' &&
        video?.id === entry.id &&
        decoderEntry(video).path === entry.path
      : !video &&
        (p.engine === 'mpv' ||
          (p.engine === 'mediaElement' && loadedAudio(entry)))) &&
    (p.engine === 'mpv' || !!elementState()) &&
    inLibrary(entry)
  );
}
function report(code: unknown) {
  const issue: Issue =
    code === 'busy' ||
    code === 'chrome' ||
    code === 'network' ||
    code === 'media' ||
    code === 'gone' ||
    code === 'disconnected'
      ? code
      : 'failed';
  if (useDesktopCast.getState().panel) useDesktopCast.setState({ issue });
  else toast.error(i18n.t('cast.' + issue), { id: 'desktop-cast' });
}
export async function startCast(entry: LibraryEntry, address: string) {
  if (active) return;
  if (!available(entry)) return report('media');
  const task: Transfer = {
    entry,
    engine: usePlayerStore.getState().engine,
    restore: true
  };
  active = task;
  useDesktopCast.setState({
    phase: 'starting',
    issue: undefined,
    position: undefined
  });
  try {
    const discreet =
      isDiscreet(entry.id) || usePlayerStore.getState().privateQueue;
    const state = await invoke<Snapshot>('desktop_cast', {
      action: {
        type: 'start',
        id: entry.id,
        address,
        language: i18n.language,
        discreet
      }
    });
    task.session = state.session;
    if (task.stopping) return revoke(task);
    await consume(task, state);
  } catch (error) {
    if (active === task) complete(task, task.stopping ? undefined : error);
  }
}

function sameDecoder(task: Transfer) {
  const p = usePlayerStore.getState();
  const entry = task.entry;
  if (
    p.currentId !== entry.id ||
    p.engine !== task.engine ||
    local?.entry?.id !== entry.id ||
    local.entry.path !== entry.path ||
    p.status === 'idle' ||
    p.status === 'loading'
  )
    return false;
  if (task.engine === 'video') {
    const video = useVideoStore.getState().current;
    return video?.id === entry.id && decoderEntry(video).path === entry.path;
  }
  return task.engine === 'mpv' || loadedAudio(entry);
}

function pausedHere(task: Transfer) {
  const p = usePlayerStore.getState();
  if (
    !sameDecoder(task) ||
    p.status !== 'paused' ||
    task.pausedAt === undefined
  )
    return false;
  const state =
    task.engine === 'mpv'
      ? { paused: true, position: p.progressSec }
      : elementState();
  return !!state?.paused && Math.abs(state.position - task.pausedAt) < 0.75;
}

async function checkNative(task: Transfer) {
  const actual = await playerState();
  const path = (value: string) => value.replaceAll('\\', '/').toLowerCase();
  if (
    actual.engine !== 'mpv' ||
    actual.kind !== 'audio' ||
    path(actual.path) !== path(task.entry.path)
  )
    throw 'failed';
  return actual;
}

async function pauseForTv(task: Transfer) {
  if (!available(task.entry) || !sameDecoder(task)) throw 'media';
  if (task.engine === 'mpv') {
    const before = await checkNative(task);
    if (active !== task || task.stopping || !sameDecoder(task)) return;
    if (before.state !== 'paused' && before.state !== 'playing') throw 'failed';
    if (usePlayerStore.getState().status === 'paused') {
      if (before.state !== 'paused') throw 'failed';
      return before.positionMs / 1000;
    }
    await pauseMedia();
    if (active !== task || task.stopping || !sameDecoder(task)) return;
    const actual = await checkNative(task);
    if (active !== task || task.stopping || !sameDecoder(task)) return;
    // pauseAudio reports command errors itself. Undo its optimistic local
    // state, which also revokes the request, without a second notification.
    if (actual.state === 'playing') {
      usePlayerStore.getState().applySnapshot(actual);
      return;
    }
    if (actual.state !== 'paused') throw 'failed';
    return actual.positionMs / 1000;
  }
  // A video toggle on an already paused element would start it. Let the
  // local pause event settle when its React state is a frame behind.
  if (!elementState()?.paused) await pauseMedia();
  const since = performance.now();
  while (
    active === task &&
    !task.stopping &&
    sameDecoder(task) &&
    performance.now() - since < 4000
  ) {
    const sample = elementState();
    if (sample?.paused && usePlayerStore.getState().status === 'paused')
      return sample.position;
    await new Promise((resolve) => window.setTimeout(resolve, 30));
  }
  throw 'failed';
}

function complete(task: Transfer, issue?: unknown) {
  if (active !== task) return;
  window.clearTimeout(task.timer);
  active = undefined;
  const resume = task.position;
  const state = usePlayerStore.getState();
  if (
    task.restore &&
    resume !== undefined &&
    resume !== task.pausedAt &&
    pausedHere(task) &&
    inLibrary(task.entry)
  ) {
    // Seeking exactly to EOF can advance the local queue in some decoders.
    const limit =
      state.durationSec > 0 ? Math.max(0, state.durationSec - 0.1) : Infinity;
    local?.seek(Math.min(resume, limit), 'cast');
  }
  useDesktopCast.setState({
    phase: undefined,
    position: undefined,
    issue: undefined,
    ...(issue ? {} : { panel: undefined })
  });
  if (issue) report(issue);
}

async function command(
  task: Transfer,
  type: 'ready' | 'status' | 'stop',
  position?: number
) {
  const state = await invoke<Snapshot>('desktop_cast', {
    action: {
      type,
      session: task.session,
      ...(position === undefined ? {} : { position })
    }
  });
  if (state.session !== task.session || state.id !== task.entry.id)
    throw 'gone';
  return state;
}

function observe(task: Transfer, s: Snapshot) {
  // A receiver failing during LOAD can report its default clock. Preserve
  // the actual local pause until the first real receiver progress arrives.
  if (
    s.phase === 'ended' &&
    s.position === 0 &&
    task.position === undefined &&
    (s.reason === 'error' || s.reason === 'disconnected')
  )
    return;
  if (
    task.pausedAt !== undefined &&
    s.position != null &&
    Number.isFinite(s.position) &&
    s.position >= 0 &&
    (s.phase === 'playing' ||
      s.phase === 'paused' ||
      (s.phase === 'ended' && s.reason !== 'cancelled'))
  )
    task.position = s.position;
}

async function revoke(task: Transfer, issue?: unknown) {
  try {
    const state = await command(task, 'stop');
    observe(task, state);
  } catch (error) {
    if (task.restore && error !== 'gone') issue ??= error;
  }
  complete(task, issue);
}

export function stopCast(restore = true, issue?: unknown) {
  const task = active;
  if (!task) return;
  if (!restore) task.restore = false;
  if (task.stopping) return;
  task.stopping = true;
  window.clearTimeout(task.timer);
  useDesktopCast.setState({ phase: 'stopping' });
  // If start is still in flight, revoke its ticket the instant it arrives.
  if (task.session) void revoke(task, issue);
}

export function localSeekDuringCast() {
  if (active?.prepared) stopCast(false);
}

async function consume(task: Transfer, s: Snapshot) {
  if (active !== task || task.stopping) return;
  if (s.id !== task.entry.id || !sameDecoder(task)) return stopCast(false);
  observe(task, s);
  if (s.phase === 'ended') {
    const problem =
      s.reason === 'error'
        ? 'failed'
        : s.reason === 'disconnected'
          ? 'disconnected'
          : s.reason === 'expired'
            ? 'gone'
            : undefined;
    return complete(task, problem);
  }
  useDesktopCast.setState({ phase: s.phase, position: task.position });
  if (s.phase === 'preparing' && !task.prepared) {
    task.prepared = true;
    try {
      const at = await pauseForTv(task);
      if (active !== task || task.stopping) return;
      if (at === undefined || !Number.isFinite(at) || at < 0) throw 'failed';
      task.pausedAt = at;
      if (!pausedHere(task)) return stopCast(false);
      await consume(task, await command(task, 'ready', at));
    } catch (error) {
      if (active === task && !task.stopping) stopCast(false, error);
    }
    return;
  }
  task.timer = window.setTimeout(
    async () => {
      if (active !== task || task.stopping) return;
      try {
        await consume(task, await command(task, 'status'));
      } catch (error) {
        if (active === task && !task.stopping) stopCast(true, error);
      }
    },
    s.phase === 'playing' || s.phase === 'paused' ? 1000 : 450
  );
}

export function useCastPlayback(
  entry: Local['entry'],
  audio: Local['audio'],
  loaded: Local['loaded'],
  seek: Local['seek']
) {
  useLayoutEffect(() => {
    local = { entry, audio, loaded, seek };
  });
  useLayoutEffect(() => {
    const leave = () => stopCast(false);
    const player = usePlayerStore.subscribe((state, previous) => {
      const task = active;
      if (!task) return;
      const changed =
        state.currentId !== task.entry.id ||
        state.engine !== task.engine ||
        state.status === 'loading' ||
        state.status === 'idle';
      const resumed =
        task.prepared &&
        previous.status === 'paused' &&
        state.status === 'playing';
      if (
        changed ||
        resumed ||
        (task.pausedAt !== undefined &&
          Math.abs(task.pausedAt - state.progressSec) > 0.75)
      )
        leave();
    });
    const library = useLibraryStore.subscribe((state, previous) => {
      if (active && state.items !== previous.items && !inLibrary(active.entry))
        leave();
    });
    window.addEventListener('pagehide', leave);
    return () => {
      window.removeEventListener('pagehide', leave);
      player();
      library();
      local = undefined;
      leave();
    };
  }, []);
}
