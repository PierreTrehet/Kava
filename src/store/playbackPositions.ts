import { create } from 'zustand';
import { checkpoints } from '../lib/listening.ts';

const storageKey = 'kava.media.positions.v1';
export type Bookmark = { id: string; position: number; duration: number; updatedAt?: number };

function readBookmarks(): Bookmark[] {
  try {
    const saved = JSON.parse(
      localStorage.getItem(storageKey) ?? localStorage.getItem('kava.video.positions.v1') ?? '[]'
    );
    return Array.isArray(saved)
      ? saved
          .filter(
            (value) =>
              typeof value?.id === 'string' &&
              Number.isFinite(value.position) &&
              Number.isFinite(value.duration) &&
              value.position > 0 &&
              value.duration > value.position
          )
          .slice(0, 200)
      : [];
  } catch {
    return [];
  }
}

export const usePlaybackPositions = create<{
  records: Bookmark[];
  save: (id: string, position: number, duration: number) => void;
  saveSynced: (id: string, millis: number, duration: number, updatedAt: number) => void;
  remove: (ids: string[]) => void;
  restore: (records: Bookmark[])=>void;
}>((set) => {
  const persist = (records: Bookmark[]) => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(records));
    } catch {
      /* session only */
    }
    return { records };
  };
  return {
    records: readBookmarks(),
    restore:records=>set(persist(records.slice(0,200))),
    // A confirmed sync is an explicit choice. Local periodic checkpoints have
    // stricter start/end thresholds and must not silently discard that choice.
    saveSynced: (id, millis, duration, updatedAt) =>
      set((state) => {
        if (
          !id || !Number.isSafeInteger(millis) || !Number.isSafeInteger(duration) ||
          millis < 0 || millis >= duration || !Number.isSafeInteger(updatedAt) || updatedAt < 0
        ) return state;
        const records = state.records.filter((entry) => entry.id !== id);
        if (millis > 0)
          records.unshift({ id, position: millis / 1000, duration: duration / 1000, updatedAt });
        return persist(records.slice(0, 200));
      }),
    save: (id, position, duration) =>
      set((state) => {
        if (!checkpoints.position(id)) return state;
        const keep =
          Number.isFinite(position) &&
          Number.isFinite(duration) &&
          position >= 3 &&
          position < duration - Math.min(6, duration * 0.1);
        const old = state.records.find((entry) => entry.id === id);
        if ((!old && !keep) || (old?.position === position && old.duration === duration)) return state;
        const records = state.records.filter((entry) => entry.id !== id);
        if (keep) records.unshift({ id, position, duration, updatedAt: Date.now() });
        return persist(records.slice(0, 200));
      }),
    remove: (ids) =>
      set((state) => {
        const remove = new Set(ids);
        return persist(state.records.filter((entry) => !remove.has(entry.id)));
      })
  };
});

// Long mixes, podcasts and audiobooks opt into resume through the library.
// Normal play and automatic advances still start songs at the beginning.
export const LONG_AUDIO_SECONDS = 600;
export function audioCheckpoint(id: string, position: number, duration: number) {
  if (duration < LONG_AUDIO_SECONDS || position < 10 || !Number.isFinite(duration)) return;
  usePlaybackPositions.getState().save(id, position, duration);
}
