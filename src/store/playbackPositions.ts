import { create } from 'zustand';

const storageKey = 'kava.media.positions.v1';
type Bookmark = { id: string; position: number; duration: number };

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
  remove: (ids: string[]) => void;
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
    save: (id, position, duration) =>
      set((state) => {
        const keep =
          Number.isFinite(position) &&
          Number.isFinite(duration) &&
          position >= 3 &&
          position < duration - Math.min(6, duration * 0.1);
        const old = state.records.find((entry) => entry.id === id);
        if ((!old && !keep) || (old?.position === position && old.duration === duration)) return state;
        const records = state.records.filter((entry) => entry.id !== id);
        if (keep) records.unshift({ id, position, duration });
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
