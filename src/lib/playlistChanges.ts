import type { LibraryPlaylistDTO } from '@/pages/Library/ipc';

export type PlaylistEdit =
  | { action: 'create'; name: string; ids: string[] }
  | { action: 'rename'; id: string; name: string }
  | { action: 'delete'; id: string };

export type PlaylistReceipt = Pick<LibraryPlaylistDTO, 'id' | 'name' | 'updatedAt'>;

type Change =
  | { action: 'assign'; id: string | null; ids: string[]; updatedAt: string }
  | (PlaylistReceipt & { action: 'create'; ids: string[] })
  | (PlaylistReceipt & { action: 'rename' | 'delete' });

type Member = { id: string; playlistId?: string | null; playlistName?: string | null };

// Apply the acknowledged edit without reading all playlists or rescanning disk.
// Membership is exclusive. Keep the order of existing tracks and append new ones
// once in the order chosen by the user, just like AppState::assign_playlist.
export function applyPlaylistChange<T extends Member>(
  playlists: LibraryPlaylistDTO[],
  items: T[],
  change: Change
) {
  const selected = new Set('ids' in change ? change.ids : []);
  const next: LibraryPlaylistDTO[] = [];
  for (const list of playlists) {
    if (list.id === change.id && change.action === 'delete') continue;
    if (list.id === change.id && change.action === 'rename') {
      next.push({ ...list, name: change.name, updatedAt: change.updatedAt });
      continue;
    }
    if (!selected.size) {
      next.push(list);
      continue;
    }
    const ids =
      change.id === list.id
        ? [...new Set([...list.itemIds, ...selected])]
        : list.itemIds.filter((key) => !selected.has(key));
    next.push(
      ids.length === list.itemIds.length ? list : { ...list, itemIds: ids, updatedAt: change.updatedAt }
    );
  }
  if (change.action === 'create') {
    next.push({
      id: change.id,
      name: change.name,
      itemIds: [...selected],
      createdAt: change.updatedAt,
      updatedAt: change.updatedAt
    });
  }
  // Old collections can contain an id in several lists. SQLite takes the
  // first assignment. Removing the first must reveal the next one, if any.
  const owners = new Map<string, LibraryPlaylistDTO>();
  for (const list of next) {
    for (const key of list.itemIds) {
      if (!owners.has(key)) owners.set(key, list);
    }
  }
  let changed = false;
  const updated = items.map((entry) => {
    if (!selected.has(entry.id) && !(change.id && entry.playlistId === change.id)) return entry;
    const owner = owners.get(entry.id);
    if (owner?.id === entry.playlistId && owner?.name === entry.playlistName) return entry;
    changed = true;
    return { ...entry, playlistId: owner?.id, playlistName: owner?.name };
  });
  return { playlists: next, items: changed ? updated : items };
}
