import { create } from 'zustand';
import type { LibraryEntry } from './libraryStore';
import { usePlayerStore } from './playerStore';
import { interruptAudio, pauseAudio, startAudio } from '@/lib/audioPlayback';

type VideoState = {
  current: LibraryEntry | null;
  mode: 'viewer' | 'bar' | 'pip';
  controls: { toggle: () => void; seek: (seconds: number) => void } | null;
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
    set({ current: null, controls: null, mode: 'viewer' });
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
  offset = 0,
  fromQueue = false
) {
  if (!entry.path) return;
  const video = useVideoStore.getState();
  if (entry.kind === 'audio') {
    if (video.current) video.close();
    return startAudio(entry, queue, offset);
  }
  const player = usePlayerStore.getState();
  if (video.current?.id === entry.id) {
    if (!fromQueue && video.mode === 'bar') video.setMode('viewer');
    if (player.status !== 'playing') video.controls?.toggle();
    return;
  }
  interruptAudio();
  const ids = queue.includes(entry.id) ? queue : [entry.id, ...queue];
  player.load(entry.id, ids, 'video');
  useVideoStore.setState({
    current: entry,
    mode: fromQueue && video.mode !== 'viewer' ? 'bar' : 'viewer',
    controls: null
  });
}
