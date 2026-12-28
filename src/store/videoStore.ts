import { create } from 'zustand';
import { canPlay } from '@/lib/hybrid';
import type { LibraryEntry } from './libraryStore';
import { usePlayerStore } from './playerStore';
import { deferDuringRelink } from './playerRelink';
import { rememberStream } from './streamPreview';
import { interruptAudio, pauseAudio, startAudio } from '@/lib/audioPlayback';

type VideoState = {
  current: LibraryEntry | null;
  initialPosition?: number;
  mode: 'viewer' | 'bar' | 'pip';
  controls: {
    toggle: () => void;
    seek: (seconds: number) => void;
    time?: () => number;
    castState?: () => { paused: boolean; position: number } | null;
  } | null;
  setMode: (mode: VideoState['mode']) => void;
  close: () => void;
};

export const useVideoStore = create<VideoState>((set, get) => ({
  current: null,
  mode: 'viewer',
  controls: null,
  setMode: (mode) => {
    if (mode === 'bar' && document.fullscreenElement)
      void document.exitFullscreen().catch(() => undefined);
    set({ mode });
  },
  close: () => {
    const player = usePlayerStore.getState();
    if (get().current?.id === player.currentId) {
      player.setStatus('idle');
      player.setProgress(0);
    }
    set({
      current: null,
      initialPosition: undefined,
      controls: null,
      mode: 'viewer'
    });
  }
}));

export function pauseMedia() {
  const video = useVideoStore.getState();
  if (!video.current) return pauseAudio();
  if (usePlayerStore.getState().status === 'playing') video.controls?.toggle();
}

// The queue and its cursor belong to the player, regardless of the decoder.
export function startMedia(
  entry: LibraryEntry,
  queue: string[],
  offset?: number,
  fromQueue = false
): void | Promise<void> {
  if (!canPlay(entry)) return;
  const wait = deferDuringRelink(entry, queue, (linked, ids) =>
    startMedia(linked, ids, offset, fromQueue)
  );
  if (wait) return wait;
  rememberStream(entry);
  const video = useVideoStore.getState();
  const before = usePlayerStore.getState();
  if (
    before.currentId === entry.id &&
    before.engine === 'none' &&
    offset === undefined
  )
    offset = before.progressSec;
  if (entry.kind === 'audio') {
    if (video.current) video.close();
    return startAudio(entry, queue, offset);
  }
  const player = usePlayerStore.getState();
  const at =
    offset !== undefined &&
    Number.isFinite(offset) &&
    offset >= 0 &&
    offset < (entry.durationSec || Infinity)
      ? offset
      : undefined;
  if (video.current?.id === entry.id) {
    if (at !== undefined) {
      player.replaceQueue(queue);
      video.controls?.seek(at);
    }
    if (!fromQueue && video.mode === 'bar') video.setMode('viewer');
    if (player.status !== 'playing') video.controls?.toggle();
    return;
  }
  interruptAudio();
  const ids = queue.includes(entry.id) ? queue : [entry.id, ...queue];
  player.load(entry.id, ids, 'video', at);
  useVideoStore.setState({
    current: entry,
    initialPosition: at,
    mode: fromQueue && video.mode !== 'viewer' ? 'bar' : 'viewer',
    controls: null
  });
}
