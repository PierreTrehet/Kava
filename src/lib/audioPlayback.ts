import {
  playerLoad,
  playerPause,
  playerPlay,
  playerSetVolume,
  playerStop
} from '@/pages/Library/player-ipc';
import type { LibraryEntry } from '@/store/libraryStore';
import { usePlayerStore } from '@/store/playerStore';
import { toast } from 'sonner';
import { canPlay, isRemote } from './hybrid';
import { i18n } from '@/lib/i18n';
import {
  initialLevel,
  setNativePlan,
  unqueueNative,
  type QueueIndex
} from './audioPlan';

// All play requests (keyboard, list, queue and mini player) use the same
// sequence. A slow previous load must not start playing over a newer choice.
let sequence = 0;
let tail = Promise.resolve();
const serialize = (action: () => Promise<void>) => {
  tail = tail.catch(() => undefined).then(action);
  return tail;
};

let mixWarning = false;
function noMix() {
  if (!mixWarning) {
    mixWarning = true;
    toast.warning(i18n.t('listening.mixUnavailable'));
  }
}

export function prepareAudio(entry: LibraryEntry, index: QueueIndex) {
  const request = sequence;
  return serialize(async () => {
    const player = usePlayerStore.getState();
    if (
      request !== sequence ||
      player.currentId !== entry.id ||
      player.engine !== 'mpv' ||
      player.status === 'idle' ||
      player.status === 'loading'
    )
      return;
    await setNativePlan(entry, index).catch(noMix);
  });
}

export function discardUnexpectedAudio(id: string) {
  const request = sequence;
  return serialize(async () => {
    const player = usePlayerStore.getState();
    if (
      request === sequence &&
      player.currentId === id &&
      player.engine === 'mpv'
    )
      await playerStop();
  });
}

export function startAudio(
  entry: LibraryEntry,
  queue: string[],
  offset?: number
) {
  if (entry.kind !== 'audio' || !canPlay(entry)) return Promise.resolve();
  const start =
    offset !== undefined &&
    Number.isFinite(offset) &&
    offset > 0 &&
    offset < (entry.durationSec ?? Infinity)
      ? offset
      : 0;
  const selected = usePlayerStore.getState();
  if (
    selected.currentId === entry.id &&
    selected.status === 'paused' &&
    offset === undefined
  )
    return resumeAudio();
  const request = ++sequence;
  const ids = queue.includes(entry.id) ? queue : [...queue, entry.id];
  const current = usePlayerStore.getState();
  if (isRemote(entry)) {
    const stopDecoder = current.engine === 'mpv';
    current.load(entry.id, ids, 'mediaElement', start);
    return serialize(async () => {
      if (stopDecoder) await playerStop().catch(() => undefined);
      if (
        request === sequence &&
        usePlayerStore.getState().currentId === entry.id
      )
        usePlayerStore.getState().play();
    });
  }
  current.load(entry.id, ids, 'mpv', start);
  return serialize(async () => {
    if (request !== sequence) return;
    const state = usePlayerStore.getState();
    try {
      const gain = await initialLevel(entry).catch(() => 0);
      if (request !== sequence) return;
      const loaded = await playerLoad(
        entry.path,
        'audio',
        Math.round(start * 1000),
        gain
      );
      if (request !== sequence) return;
      if (loaded.engine === 'mediaElement') {
        state.load(
          entry.id,
          usePlayerStore.getState().queue,
          'mediaElement',
          start
        );
        state.play();
        return;
      }
      const volume = Math.round(usePlayerStore.getState().volume * 100);
      if (loaded.volume !== volume) await playerSetVolume(volume);
      if (request !== sequence) return;
      const snapshot = await playerPlay();
      if (request === sequence) state.applySnapshot(snapshot);
    } catch {
      if (request !== sequence) return;
      // A failing native play command must not leave an audible decoder behind the HTML fallback.
      await playerStop().catch(() => undefined);
      if (request !== sequence) return;
      // The selected path has been scoped by player_load for HTML fallback.
      state.load(
        entry.id,
        usePlayerStore.getState().queue,
        'mediaElement',
        start
      );
      state.play();
    }
  });
}

// Invalidate pending audio before switching the shared queue to video.
export function interruptAudio() {
  ++sequence;
  if (usePlayerStore.getState().engine === 'mpv') {
    void serialize(async () => {
      await playerStop();
    }).catch(() =>
      toast.error(i18n.t('library.player.errors.playFailedTitle'))
    );
  }
}

export function pauseAudio() {
  const state = usePlayerStore.getState();
  if (state.status === 'paused' || state.status === 'idle')
    return Promise.resolve();
  const request = ++sequence;
  state.pause();
  if (state.engine !== 'mpv') return Promise.resolve();
  return serialize(async () => {
    try {
      const snapshot = await playerPause();
      if (request === sequence && snapshot.engine === 'mpv')
        state.applySnapshot(snapshot);
    } catch {
      if (request === sequence)
        toast.error(i18n.t('library.player.errors.playFailedTitle'));
    }
  });
}

export function resumeAudio() {
  const state = usePlayerStore.getState();
  if (!state.currentId || state.status !== 'paused') return Promise.resolve();
  const request = ++sequence;
  state.play();
  if (state.engine !== 'mpv') return Promise.resolve();
  return serialize(async () => {
    if (request !== sequence) return;
    try {
      const snapshot = await playerPlay();
      if (request === sequence) state.applySnapshot(snapshot);
    } catch {
      if (request === sequence) {
        state.pause();
        toast.error(i18n.t('library.player.errors.playFailedTitle'));
      }
    }
  });
}

// On Windows mpv can hold an open handle. Finish any in-flight load and
// release the file before asking the shell to put it in the recycle bin.
export async function releaseAudio(ids: Set<string>) {
  const state = usePlayerStore.getState();
  if (!state.currentId) return;
  if (!ids.has(state.currentId)) {
    if (state.engine === 'mpv' && ids.size)
      await serialize(() => unqueueNative(ids));
    return;
  }
  ++sequence;
  state.unload();
  if (state.engine === 'mpv')
    await serialize(async () => {
      await playerStop();
    });
}
