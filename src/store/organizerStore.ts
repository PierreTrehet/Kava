import { create } from 'zustand';
import { i18n } from '@/lib/i18n';
import { toast } from 'sonner';
import { useDesk } from './deskStore';
import { reconcileListening } from './listeningStore';
import { mergePreferences, reconcileReferences } from '@/lib/mediaReferences';
import { invokeCommand } from '@/lib/invokeCommand';
import { isTauriApp } from '@/lib/tauri';
import {
  updateRuleTags,
  type RuleTagChange,
  type AllDetails,
  type Details
} from '@/lib/curation';
import { refreshLibrary } from '@/lib/onlineMedia';
import { useLibraryStore, type LibraryEntry } from './libraryStore';
import { relinkPlayer } from './playerRelink';
import { useQueueStore } from './queueStore';
import { useFavoriteStore } from './favoriteStore';
import { usePlaybackPositions } from './playbackPositions';
import { fetchFavorites } from '@/pages/Library/ipc';

type Change = [string, Details | null];
type FileTags = {
  artist?: string;
  album?: string;
  publisher?: string;
  disc?: number;
  track?: number;
};
type Catalog = {
  details: AllDetails;
  originals: Record<string, FileTags>;
  previous: Change[];
  previousRules: RuleTagChange[];
  refresh: () => Promise<void>;
  apply: (
    changes: Change[],
    options?: { undo?: boolean; rules?: RuleTagChange[] }
  ) => Promise<void>;
  loadTags: (ids: string[], force?: boolean) => Promise<void>;
};
const mockOriginals = new Map<string, LibraryEntry>();
const mockDetails: AllDetails = {};
const read = () =>
  invokeCommand<AllDetails>('organizer_details', {}, () => ({
    ...mockDetails
  }));
let request = 0;
export const useOrganizer = create<Catalog>((set, get) => ({
  details: {},
  originals: {},
  previous: [],
  previousRules: [],
  refresh: async () => {
    const ticket = ++request;
    const details = await read();
    if (ticket === request) set({ details });
  },
  apply: async (changes, { undo = false, rules = [] } = {}) => {
    const related = undo ? get().previousRules : rules;
    const setTags = (reverse: boolean) => {
      if (!related.length) return;
      const desk = useDesk.getState();
      desk.set({ views: updateRuleTags(desk.views, related, reverse) });
    };
    const before = get().details;
    const previous: Change[] = changes.map(([id]) => [id, before[id] ?? null]);
    // Do the synchronous preferences write before the database edit.
    // A quota error cannot leave the media and saved filters inconsistent.
    setTags(undo);
    try {
      await invokeCommand<void>('organizer_edit', { changes }, (m) => {
        const all = new Map(m.getBrowserLibraryItems().map((x) => [x.id, x]));
        for (const [id, value] of changes) {
          const base = all.get(id);
          if (!base) continue;
          if (!mockOriginals.has(id))
            mockOriginals.set(id, base as LibraryEntry);
          const saved = mockOriginals.get(id)!;
          if (value) mockDetails[id] = value;
          else delete mockDetails[id];
          m.updateBrowserLink(id, {
            title: value?.title || saved.title,
            uploader: value?.artist || saved.uploader,
            artworkPath: value?.artwork || saved.artworkPath
          });
        }
      });
    } catch (error) {
      setTags(!undo);
      throw error;
    }
    set({ previous: undo ? [] : previous, previousRules: undo ? [] : related });
    await Promise.all([get().refresh(), refreshLibrary()]);
  },
  loadTags: async (ids, force = false) => {
    const known = get().originals;
    const find = force ? ids : ids.filter((id) => !known[id]);
    if (!find.length) return;
    const found: Record<string, FileTags> = {};
    for (let i = 0; i < find.length; i += 400)
      Object.assign(
        found,
        await invokeCommand<Record<string, FileTags>>(
          'organizer_tags',
          { ids: find.slice(i, i + 400), force },
          () => ({})
        )
      );
    set((s) => ({ originals: { ...s.originals, ...found } }));
  }
}));

export function withTags(d: Details = {}, tags: FileTags = {}): Details {
  return {
    ...d,
    album: d.album || tags.album,
    artist: d.artist || tags.artist,
    track: d.track || tags.track,
    disc: d.disc || tags.disc
  };
}

export type Origin = {
  title?: string;
  uploader?: string;
  input?: string;
  outputs: string[];
  format?: string;
  imported: boolean;
  originalSource?: string;
};
export type Inspection = {
  audio?: boolean;
  bitrate?: number;
  height?: number;
  size: number;
  hash?: string;
  format: string;
  album?: string;
  duration?: number;
};
export const origin = (item: LibraryEntry) =>
  invokeCommand<Origin>('organizer_origin', { id: item.id }, () => {
    const orig = mockOriginals.get(item.id) ?? item;
    return {
      title: orig.title,
      uploader: orig.uploader,
      outputs: [],
      imported: !orig.webpageUrl
    };
  });
export const inspect = (item: LibraryEntry, checksum = false) =>
  invokeCommand<Inspection>(
    'organizer_inspect',
    { id: item.id, checksum },
    () => ({
      size: item.sizeBytes || 0,
      format: item.path.split('.').pop()?.toUpperCase() || '',
      duration: item.durationSec
    })
  );

// Only after a confirmed removal or relink. Scans and loss of access must
// leave local listening data intact in case the original disk returns.
export function reconcileLibraryIds(ids: Set<string>, target?: string) {
  const desk = useDesk.getState();
  const patch = reconcileReferences(desk, ids, target);
  try {
    desk.set(patch);
  } catch {
    useDesk.setState(patch);
    toast.warning(i18n.t('listening.storageFull'));
  }
  reconcileListening(ids, target);
  const invalidate = new Set(ids);
  if (target) invalidate.add(target);
  useOrganizer.setState((s) => ({
    details: mergePreferences(s.details, ids),
    originals: mergePreferences(s.originals, invalidate),
    previous: s.previous.filter(([id]) => !ids.has(id))
  }));
  for (const id of ids) {
    mockOriginals.delete(id);
    delete mockDetails[id];
  }
  const positions = usePlaybackPositions.getState();
  const kept = positions.records.filter((r) => !ids.has(r.id));
  const moved = positions.records.find((r) => ids.has(r.id));
  if (target && moved && !kept.some((r) => r.id === target)) {
    positions.restore(
      positions.records.flatMap((r) =>
        r === moved ? [{ ...r, id: target }] : ids.has(r.id) ? [] : [r]
      )
    );
  } else if (moved) positions.restore(kept);
}

export async function relink(item: LibraryEntry, other: LibraryEntry) {
  if (!isTauriApp())
    throw new Error('Sélectionnez une copie depuis Kava Windows.');
  const linked = await relinkPlayer(other.id, item.id, async () => {
    await invokeCommand('organizer_relink', {
      id: item.id,
      expected: item.path,
      other: other.id,
      path: other.path,
      size: other.sizeBytes
    });
    reconcileLibraryIds(new Set([other.id]), item.id);
    // The queue may advance before the next full catalog refresh.
    const entry = {
      ...item,
      path: other.path,
      sizeBytes: other.sizeBytes,
      missing: false,
      folderId: other.folderId,
      folderName: other.folderName,
      folderPath: other.folderPath,
      folderKind: other.folderKind
    };
    const library = useLibraryStore.getState();
    library.upsert(entry);
    library.remove(other.id);
    return entry;
  });
  if (!linked) throw new Error(i18n.t('desk.relinkPlaying'));
  useFavoriteStore.setState({ ids: new Set(await fetchFavorites()) });
  await Promise.all([refreshLibrary(), useQueueStore.getState().refresh()]);
}
