import { invoke, isTauri } from '@tauri-apps/api/core';
import {
  trackHits,
  type CaptionHit,
  type CaptionTrack,
  type TrackInfo
} from './captions';

export const chapterKey = ':chapters';
type Action =
  | { type: 'chapterStatus'; id: string }
  | { type: 'setChapters'; id: string; cues: CaptionTrack['cues'] }
  | { type: 'list' | 'nearby'; id: string }
  | { type: 'get' | 'remove'; id: string; key: string }
  | { type: 'save'; track: CaptionTrack }
  | { type: 'search'; query: string }
  | { type: 'read'; id: string; name: string }
  | { type: 'clear' };

// The browser development harness keeps its own small, local fixture store.
// The Windows app stores cues and a separate FTS index in its SQLite profile.
async function preview(action: Action) {
  const storage = 'kava.preview.text-tracks';
  const rows: CaptionTrack[] = JSON.parse(
    localStorage.getItem(storage) ?? '[]'
  );
  const write = (data: CaptionTrack[]) =>
    localStorage.setItem(storage, JSON.stringify(data));
  switch (action.type) {
    case 'chapterStatus':
      return rows.some((r) => r.mediaId === action.id && r.key === chapterKey);
    case 'setChapters': {
      const kept = rows.filter(
        (r) => r.mediaId !== action.id || r.key !== chapterKey
      );
      if (action.cues.length)
        kept.push({
          mediaId: action.id,
          key: chapterKey,
          label: '',
          indexed: true,
          cues: action.cues
        });
      return write(kept);
    }
    case 'list':
      return rows
        .filter((r) => r.mediaId === action.id && r.key !== chapterKey)
        .map(({ cues, ...m }) => ({ ...m, count: cues.length }));
    case 'nearby':
      return [];
    case 'read':
      throw new Error('Choisissez un sous-titre sur le disque.');
    case 'search':
      return trackHits(action.query, rows);
    case 'clear':
      return write(
        rows
          .filter((r) => r.key !== chapterKey)
          .map((r) => ({ ...r, indexed: false }))
      );
    case 'remove':
      return write(
        rows.filter((r) => r.mediaId !== action.id || r.key !== action.key)
      );
    case 'get': {
      const match = rows.find(
        (r) => r.mediaId === action.id && r.key === action.key
      );
      if (!match) throw new Error('Piste introuvable.');
      return match;
    }
    case 'save': {
      const row = action.track;
      return write([
        ...rows.filter((r) => r.mediaId !== row.mediaId || r.key !== row.key),
        row
      ]);
    }
  }
}
const send = <T>(action: Action) =>
  isTauri()
    ? invoke<T>('caption_library', { action })
    : (preview(action) as Promise<T>);
export const captionLibrary = {
  chapterStatus: (id: string) => send<boolean>({ type: 'chapterStatus', id }),
  setChapters: (id: string, cues: CaptionTrack['cues']) =>
    send<void>({ type: 'setChapters', id, cues }),
  list: (id: string) => send<TrackInfo[]>({ type: 'list', id }),
  nearby: (id: string) => send<string[]>({ type: 'nearby', id }),
  open: (id: string, name: string) => send<string>({ type: 'read', id, name }),
  get: (id: string, key: string) =>
    send<CaptionTrack>({ type: 'get', id, key }),
  save: (track: CaptionTrack) => send<void>({ type: 'save', track }),
  remove: (id: string, key: string) => send<void>({ type: 'remove', id, key }),
  clear: () => send<void>({ type: 'clear' }),
  search: (query: string) => send<CaptionHit[]>({ type: 'search', query })
};
