import { create } from 'zustand';
import type { LibraryEntry } from './libraryStore';
import { pauseAudio } from '@/lib/audioPlayback';

type VideoState = {
  current: LibraryEntry | null;
  queue: LibraryEntry[];
  floating: boolean;
  setFloating: (active: boolean) => void;
  open: (entry: LibraryEntry, queue?: LibraryEntry[]) => void;
  close: () => void;
};

export const useVideoStore = create<VideoState>((set) => ({
  current: null,
  floating: false,
  setFloating: (floating) => set({ floating }),
  queue: [],
  open: (entry, queue = []) => {
    if (!entry.path || entry.kind !== 'video') return;
    void pauseAudio();
    const videos = queue.filter((item) => item.kind === 'video' && item.path);
    set({
      current: entry,
      floating: false,
      queue: videos.some((item) => item.id === entry.id)
        ? videos
        : [entry, ...videos]
    });
  },
  close: () => set({ current: null, floating: false, queue: [] })
}));
