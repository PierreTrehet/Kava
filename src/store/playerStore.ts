import { create } from "zustand";

type RepeatMode = "off" | "all" | "one";
type PlayerStatus = "idle" | "loading" | "playing" | "paused";
type PlaybackEngine = "none" | "vlc" | "html5";

type PlayerSnapshotPayload = {
  state: "idle" | "playing" | "paused" | "stopped" | "error";
  positionMs: number;
  durationMs: number;
  volume: number;
  path: string;
  kind: "audio" | "video";
  usingVlc: boolean;
};

type PlayerStore = {
  currentId: string | null;
  queue: string[];
  status: PlayerStatus;
  engine: PlaybackEngine;
  htmlElement: HTMLMediaElement | null;
  shuffle: boolean;
  repeat: RepeatMode;
  volume: number;
  progressSec: number;
  durationSec: number;
  load: (id: string, queue: string[], engine?: PlaybackEngine) => void;
  setQueue: (queue: string[]) => void;
  play: () => void;
  pause: () => void;
  setStatus: (status: PlayerStatus) => void;
  setProgress: (value: number) => void;
  setDuration: (value: number) => void;
  setVolume: (value: number) => void;
  setEngine: (engine: PlaybackEngine) => void;
  setHtmlElement: (element: HTMLMediaElement | null) => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  next: () => string | null;
  previous: () => string | null;
  applySnapshot: (snapshot: PlayerSnapshotPayload) => void;
};

const cycleRepeatMode = (mode: RepeatMode): RepeatMode => {
  switch (mode) {
    case "off":
      return "all";
    case "all":
      return "one";
    case "one":
    default:
      return "off";
  }
};

const randomPick = (ids: string[], exclude?: string | null) => {
  const filtered = exclude ? ids.filter((id) => id !== exclude) : ids.slice();
  if (filtered.length === 0) {
    return exclude ?? null;
  }
  const index = Math.floor(Math.random() * filtered.length);
  return filtered[index] ?? null;
};

export const usePlayerStore = create<PlayerStore>((set, get) => ({
  currentId: null,
  queue: [],
  status: "idle",
  engine: "none",
  htmlElement: null,
  shuffle: false,
  repeat: "off",
  volume: 0.8,
  progressSec: 0,
  durationSec: 0,
  load: (id, queue, engine = "vlc") => {
    set({
      currentId: id,
      queue,
      status: "loading",
      progressSec: 0,
      durationSec: 0,
      engine
    });
  },
  setQueue: (queue) =>
    set((state) => ({
      queue,
      currentId: state.currentId && queue.includes(state.currentId) ? state.currentId : queue[0] ?? null
    })),
  play: () => set({ status: "playing" }),
  pause: () => set({ status: "paused" }),
  setStatus: (status) => set({ status }),
  setProgress: (value) => set({ progressSec: value }),
  setDuration: (value) => set({ durationSec: value }),
  setVolume: (value) => set({ volume: Math.min(Math.max(value, 0), 1) }),
  setEngine: (engine) => set({ engine }),
  setHtmlElement: (element) => set({ htmlElement: element }),
  applySnapshot: (snapshot) => {
    const normalizedStatus: PlayerStatus =
      snapshot.state === "playing" ? "playing" : snapshot.state === "paused" ? "paused" : "idle";

    set((state) => ({
      status: normalizedStatus,
      progressSec: Math.max(snapshot.positionMs, 0) / 1000,
      durationSec: Math.max(snapshot.durationMs, 0) / 1000,
      volume: Math.min(Math.max(snapshot.volume / 100, 0), 1),
      engine: snapshot.usingVlc ? "vlc" : state.engine
    }));
  },
  toggleShuffle: () =>
    set((state) => ({
      shuffle: !state.shuffle
    })),
  cycleRepeat: () =>
    set((state) => ({
      repeat: cycleRepeatMode(state.repeat)
    })),
  next: () => {
    const state = get();
    const { queue, currentId, shuffle, repeat } = state;
    if (!queue.length) {
      return null;
    }

    if (repeat === "one" && currentId) {
      set({ status: "loading", progressSec: 0, durationSec: 0 });
      return currentId;
    }

    if (shuffle) {
      const candidate = randomPick(queue, currentId);
      if (!candidate) {
        return null;
      }
      set({ currentId: candidate, status: "loading", progressSec: 0, durationSec: 0 });
      return candidate;
    }

    const index = currentId ? queue.findIndex((id) => id === currentId) : -1;
    let nextIndex = index + 1;
    if (nextIndex >= queue.length) {
      if (repeat === "all") {
        nextIndex = 0;
      } else {
        return null;
      }
    }
    const nextId = queue[nextIndex] ?? null;
    if (!nextId) {
      return null;
    }
    set({ currentId: nextId, status: "loading", progressSec: 0, durationSec: 0 });
    return nextId;
  },
  previous: () => {
    const state = get();
    const { queue, currentId, shuffle, repeat } = state;
    if (!queue.length) {
      return null;
    }

    if (repeat === "one" && currentId) {
      set({ status: "loading", progressSec: 0 });
      return currentId;
    }

    if (shuffle) {
      const candidate = randomPick(queue, currentId);
      if (!candidate) {
        return null;
      }
      set({ currentId: candidate, status: "loading", progressSec: 0, durationSec: 0 });
      return candidate;
    }

    const index = currentId ? queue.findIndex((id) => id === currentId) : 0;
    let prevIndex = index - 1;
    if (prevIndex < 0) {
      if (repeat === "all") {
        prevIndex = queue.length - 1;
      } else {
        return null;
      }
    }
    const prevId = queue[prevIndex] ?? null;
    if (!prevId) {
      return null;
    }
    set({ currentId: prevId, status: "loading", progressSec: 0, durationSec: 0 });
    return prevId;
  }
}));
