import { create } from 'zustand';

type RepeatMode = 'off' | 'all' | 'one';
type Playable = { has: (id: string) => boolean };
type PlayerStatus = 'idle' | 'loading' | 'playing' | 'paused';
type PlaybackEngine = 'video' | 'none' | 'mediaElement' | 'mpv';

type PlayerSnapshotPayload = {
  state: 'idle' | 'playing' | 'paused' | 'stopped' | 'error' | 'ended';
  positionMs: number;
  durationMs: number;
  volume: number;
  path: string;
  kind: 'audio' | 'video';
  usingVlc: boolean;
  engine?: PlaybackEngine;
};

type PlayerStore = {
  currentId: string | null;
  queue: string[];
  originalOrder: string[] | null;
  queueEdited: boolean;
  // Kept only in memory. Advancing, shuffling or editing a queue cannot
  // turn a private listening session into a public one.
  privateQueue: boolean;
  status: PlayerStatus;
  engine: PlaybackEngine;
  shuffle: boolean;
  repeat: RepeatMode;
  volume: number;
  progressSec: number;
  durationSec: number;
  load: (
    id: string,
    queue: string[],
    engine?: PlaybackEngine,
    start?: number
  ) => void;
  replaceQueue: (queue: string[]) => void;
  unload: () => void;
  discard: (ids: Set<string>) => void;
  enqueue: (ids: string[], next: boolean) => void;
  removeUpcoming: (id: string) => void;
  moveUpcoming: (id: string, target: string) => void;
  shiftUpcoming: (id: string, direction: -1 | 1) => void;
  play: () => void;
  pause: () => void;
  setStatus: (status: PlayerStatus) => void;
  setProgress: (value: number) => void;
  setDuration: (value: number) => void;
  setVolume: (value: number) => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  next: (manual?: boolean, playable?: Playable) => string | null;
  previous: (playable?: Playable) => string | null;
  applySnapshot: (snapshot: PlayerSnapshotPayload) => void;
};

const cycleRepeatMode = (mode: RepeatMode): RepeatMode => {
  switch (mode) {
    case 'off':
      return 'all';
    case 'all':
      return 'one';
    case 'one':
    default:
      return 'off';
  }
};

// Shuffle once per queue, so "Up next", media keys and Previous agree.
// Keep the track already playing, then visit each other track exactly once.
function mix(ids: string[], current: string | null) {
  const rest = ids.filter((id) => id !== current);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  if (current && ids.includes(current)) rest.unshift(current);
  return rest;
}

function reorder(
  ids: string[],
  current: string | null,
  insert: Set<string>,
  next: boolean
) {
  const remaining = ids.filter((id) => !insert.has(id));
  const at = next
    ? current
      ? remaining.indexOf(current) + 1
      : 0
    : remaining.length;
  return [...remaining.slice(0, at), ...insert, ...remaining.slice(at)];
}

// The catalog can change while a queue is playing. Look up a real target
// before changing the cursor, without dropping the rest of the user's order.
function neighbour(
  { queue, currentId, repeat }: PlayerStore,
  direction: 1 | -1,
  playable?: Playable
) {
  let index = currentId ? queue.indexOf(currentId) : direction === 1 ? -1 : 0;
  for (let n = 0; n < queue.length; n++) {
    index += direction;
    if (index < 0 || index >= queue.length) {
      if (repeat !== 'all') return null;
      index = direction === 1 ? 0 : queue.length - 1;
    }
    if (!playable || playable.has(queue[index])) return queue[index];
  }
  return null;
}

function savedVolume() {
  try {
    const value = Number(localStorage.getItem('kava.audio.volume') ?? '0.8');
    return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0.8;
  } catch {
    return 0.8;
  }
}

export const usePlayerStore = create<PlayerStore>((set, get) => ({
  currentId: null,
  queue: [],
  originalOrder: null,
  queueEdited: false,
  privateQueue: false,
  status: 'idle',
  engine: 'none',
  shuffle: false,
  repeat: 'off',
  volume: savedVolume(),
  progressSec: 0,
  durationSec: 0,
  load: (id, queue, engine = 'mediaElement', start = 0) => {
    const state = get();
    const sameQueue =
      state.queue === queue ||
      (queue.length === state.queue.length &&
        queue.every((value, i) => value === state.queue[i]));
    set({
      currentId: id,
      queueEdited: sameQueue && state.queueEdited,
      privateQueue: sameQueue && state.privateQueue,
      queue: sameQueue ? state.queue : state.shuffle ? mix(queue, id) : queue,
      originalOrder: state.shuffle
        ? sameQueue
          ? state.originalOrder
          : queue
        : null,
      status: 'loading',
      progressSec: start,
      durationSec: 0,
      engine
    });
  },
  // The decoder can resume the current file without calling load again.
  replaceQueue: (queue) =>
    set((state) => {
      const previous = state.originalOrder ?? state.queue;
      if (
        previous.length === queue.length &&
        previous.every((id, i) => id === queue[i])
      )
        return state;
      return {
        queueEdited: false,
        queue: state.shuffle ? mix(queue, state.currentId) : queue,
        originalOrder: state.shuffle ? queue : null
      };
    }),
  unload: () =>
    set({
      currentId: null,
      engine: 'none',
      status: 'idle',
      progressSec: 0,
      durationSec: 0
    }),
  discard: (ids) =>
    set((state) => ({
      queue: state.queue.filter((id) => !ids.has(id)),
      originalOrder: state.originalOrder?.filter((id) => !ids.has(id)) ?? null
    })),
  enqueue: (ids, next) =>
    set((state) => {
      const insert = new Set(ids.filter((id) => id !== state.currentId));
      if (!insert.size) return state;
      return {
        queueEdited: true,
        queue: reorder(state.queue, state.currentId, insert, next),
        originalOrder:
          state.originalOrder &&
          reorder(state.originalOrder, state.currentId, insert, next)
      };
    }),
  removeUpcoming: (id) => {
    if (id !== get().currentId && get().queue.includes(id)) {
      get().discard(new Set([id]));
      set({ queueEdited: true });
    }
  },
  moveUpcoming: (id, target) =>
    set((state) => {
      if (id === target) return state;
      const from = state.queue.indexOf(id);
      const to = state.queue.indexOf(target);
      const current = state.currentId
        ? state.queue.indexOf(state.currentId)
        : -1;
      if (from <= current || to <= current) return state;
      const queue = state.queue.slice();
      queue.splice(from, 1);
      queue.splice(to, 0, id);
      return { queue, queueEdited: true };
    }),
  shiftUpcoming: (id, direction) =>
    set((state) => {
      const queue = state.queue.slice();
      const i = queue.indexOf(id);
      const current = state.currentId ? queue.indexOf(state.currentId) : -1;
      const j = i + direction;
      if (i <= current || j <= current || j >= queue.length) return state;
      [queue[i], queue[j]] = [queue[j], queue[i]];
      return { queue, queueEdited: true };
    }),
  play: () => set({ status: 'playing' }),
  pause: () => set({ status: 'paused' }),
  setStatus: (status) => set({ status }),
  setProgress: (value) => set({ progressSec: value }),
  setDuration: (value) => set({ durationSec: value }),
  setVolume: (value) => {
    const volume = Math.min(Math.max(value, 0), 1);
    try {
      localStorage.setItem('kava.audio.volume', String(volume));
    } catch {
      /* session only */
    }
    set({ volume });
  },
  applySnapshot: (snapshot) => {
    const normalizedStatus: PlayerStatus =
      snapshot.state === 'playing'
        ? 'playing'
        : snapshot.state === 'paused'
          ? 'paused'
          : 'idle';
    const resolvedEngine: PlaybackEngine = snapshot.engine ?? 'mediaElement';

    set(() => ({
      status: normalizedStatus,
      progressSec: Math.max(snapshot.positionMs, 0) / 1000,
      durationSec: Math.max(snapshot.durationMs, 0) / 1000,
      volume: Math.min(Math.max(snapshot.volume / 100, 0), 1),
      engine: resolvedEngine
    }));
  },
  toggleShuffle: () =>
    set((state) =>
      state.shuffle
        ? {
            shuffle: false,
            queue: state.originalOrder ?? state.queue,
            originalOrder: null
          }
        : {
            shuffle: true,
            queue: mix(state.queue, state.currentId),
            originalOrder: state.queue
          }
    ),
  cycleRepeat: () =>
    set((state) => ({
      repeat: cycleRepeatMode(state.repeat)
    })),
  next: (manual = false, playable) => {
    const state = get();
    const { queue, currentId, repeat } = state;
    if (!queue.length) return null;
    const nextId =
      !manual &&
      repeat === 'one' &&
      currentId &&
      (!playable || playable.has(currentId))
        ? currentId
        : neighbour(state, 1, playable);
    if (!nextId) return null;
    set({
      currentId: nextId,
      status: 'loading',
      progressSec: 0,
      durationSec: 0
    });
    return nextId;
  },
  previous: (playable) => {
    const id = neighbour(get(), -1, playable);
    if (!id) return null;
    set({ currentId: id, status: 'loading', progressSec: 0, durationSec: 0 });
    return id;
  }
}));
