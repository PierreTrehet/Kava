import { playerLoad, playerPause, playerPlay, playerSetVolume, playerStop } from '@/pages/Library/player-ipc';
import type { LibraryEntry } from '@/store/libraryStore';
import { usePlayerStore } from '@/store/playerStore';
import { toast } from 'sonner';
import { i18n } from '@/lib/i18n';

// All play requests (keyboard, list, queue and mini player) use the same
// sequence. A slow previous load must not start playing over a newer choice.
let sequence = 0;
let tail = Promise.resolve();
const serialize = (action: () => Promise<void>) => {
  tail = tail.catch(() => undefined).then(action);
  return tail;
};

export function startAudio(entry: LibraryEntry, queue: string[], offset = 0) {
  if (entry.kind !== 'audio' || !entry.path) return Promise.resolve();
  const start =
    Number.isFinite(offset) && offset > 0 && offset < (entry.durationSec ?? Infinity) ? offset : 0;
  const selected = usePlayerStore.getState();
  if (selected.currentId === entry.id && selected.status === 'paused') return resumeAudio();
  const request = ++sequence;
  const ids = queue.includes(entry.id) ? queue : [...queue, entry.id];
  const current = usePlayerStore.getState();
  current.load(entry.id, ids, 'mpv', start);
  return serialize(async () => {
    if (request !== sequence) return;
    const state = usePlayerStore.getState();
    try {
      const loaded = await playerLoad(entry.path, 'audio', Math.round(start * 1000));
      if (request !== sequence) return;
      if (loaded.engine === 'mediaElement') {
        state.load(entry.id, usePlayerStore.getState().queue, 'mediaElement', start);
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
      // The selected path has been scoped by player_load for HTML fallback.
      state.load(entry.id, usePlayerStore.getState().queue, 'mediaElement', start);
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
    }).catch(() => toast.error(i18n.t('library.player.errors.playFailedTitle')));
  }
}

export function pauseAudio() {
  const state = usePlayerStore.getState();
  if (state.status === 'paused' || state.status === 'idle') return Promise.resolve();
  const request = ++sequence;
  state.pause();
  if (state.engine !== 'mpv') return Promise.resolve();
  return serialize(async () => {
    try {
      const snapshot = await playerPause();
      if (request === sequence && snapshot.engine === 'mpv') state.applySnapshot(snapshot);
    } catch {
      if (request === sequence) toast.error(i18n.t('library.player.errors.playFailedTitle'));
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
  if (!state.currentId || !ids.has(state.currentId)) return;
  ++sequence;
  state.unload();
  if (state.engine === 'mpv')
    await serialize(async () => {
      await playerStop();
    });
}
