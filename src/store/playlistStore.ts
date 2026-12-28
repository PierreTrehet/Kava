import { create } from 'zustand';
import {
  editLibraryPlaylist,
  fetchLibraryPlaylists,
  type LibraryPlaylistDTO
} from '@/pages/Library/ipc';
import { setDownloadPlaylist } from '@/lib/ipc';
import {
  applyPlaylistChange,
  type PlaylistEdit,
  type PlaylistReceipt
} from '@/lib/playlistChanges';
import { isTauriApp } from '@/lib/tauri';
import { useQueueStore } from './queueStore';
import { useLibraryStore } from './libraryStore';

export type Playlist = LibraryPlaylistDTO;

// Each item keeps one primary playlist for older API clients. Display all
// memberships in the library, transfers and their search results.
const namesBySnapshot = new WeakMap<Playlist[], ReadonlyMap<string, string>>();
export function usePlaylistNames() {
  return usePlaylistStore((s) => {
    const cached = namesBySnapshot.get(s.playlists);
    if (cached) return cached;
    const names = new Map<string, string>();
    for (const list of s.playlists)
      for (const id of list.itemIds) {
        const name = names.get(id);
        names.set(id, name ? name + ' · ' + list.name : list.name);
      }
    namesBySnapshot.set(s.playlists, names);
    return names;
  });
}

type PlaylistStore = {
  playlists: Playlist[];
  hydrate: () => Promise<void>;
  refresh: () => Promise<void>;
  edit: (edit: PlaylistEdit) => Promise<PlaylistReceipt>;
  assign: (ids: string[], id: string | null) => Promise<string | null>;
  removeItems: (ids: string[]) => void;
};

// The downloads and library screens share the same ordered writes. A failed
// request rejects its caller without breaking the next operation.
let tail: Promise<void> = Promise.resolve();
function serialize<T>(operation: () => Promise<T>) {
  const pending = tail.then(operation);
  tail = pending.then(
    () => undefined,
    () => undefined
  );
  return pending;
}

export const usePlaylistStore = create<PlaylistStore>((set, get) => {
  let load: Promise<void> | undefined;
  const hydrate = () => {
    load ??= fetchLibraryPlaylists()
      .then((playlists) => set({ playlists }))
      .catch((err) => {
        load = undefined;
        throw err;
      });
    return load;
  };

  const apply = (change: Parameters<typeof applyPlaylistChange>[2]) => {
    const library = useLibraryStore.getState();
    const update = applyPlaylistChange(get().playlists, library.items, change);
    if (update.items !== library.items) library.setItems(update.items);
    set({ playlists: update.playlists });
    // The desktop backend emits a single batch. Browser fixtures have no events.
    if (!isTauriApp()) void useQueueStore.getState().refresh();
  };

  return {
    playlists: [],
    hydrate,
    refresh: () =>
      serialize(async () => {
        // The worker may have created a playlist after either view was opened.
        if (load) await load;
        load = undefined;
        await hydrate();
      }),
    edit: (edit) =>
      serialize(async () => {
        await hydrate();
        const receipt = await editLibraryPlaylist(edit);
        if (edit.action === 'classify') apply({ ...edit, ...receipt });
        else if ('ids' in edit)
          apply({ ...receipt, action: edit.action, ids: edit.ids });
        else apply({ ...receipt, action: edit.action });
        return receipt;
      }),
    assign: (ids, id) =>
      serialize(async () => {
        await hydrate();
        const response = await setDownloadPlaylist({ ids, playlistId: id });
        apply({
          action: 'assign',
          ids,
          id: response.playlistId ?? null,
          updatedAt: new Date().toISOString()
        });
        return response.playlistName ?? null;
      }),
    removeItems: (ids) => {
      if (!ids.length) return;
      const removed = new Set(ids);
      set({
        playlists: get().playlists.map((list) => {
          const itemIds = list.itemIds.filter((id) => !removed.has(id));
          return list.itemIds.length === itemIds.length
            ? list
            : { ...list, itemIds, updatedAt: new Date().toISOString() };
        })
      });
    }
  };
});
