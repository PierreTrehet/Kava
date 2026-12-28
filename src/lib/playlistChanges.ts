import type { LibraryPlaylistDTO } from '@/pages/Library/ipc';

type MembershipEdit = {
  action: 'classify';
  ids: string[];
  targets: Record<string, boolean>;
  create?: string;
};

export type PlaylistEdit =
  | MembershipEdit
  | { action: 'create' | 'collect'; name: string; ids: string[] }
  | { action: 'add' | 'exclude' | 'order'; id: string; ids: string[] }
  | { action: 'rename'; id: string; name: string }
  | { action: 'delete'; id: string };

export type PlaylistReceipt = Pick<
  LibraryPlaylistDTO,
  'id' | 'name' | 'updatedAt'
>;

type Change =
  | (PlaylistReceipt & MembershipEdit)
  | { action: 'assign'; id: string | null; ids: string[]; updatedAt: string }
  | (PlaylistReceipt & { action: 'create' | 'collect'; ids: string[] })
  | {
      action: 'add' | 'exclude' | 'order';
      id: string;
      ids: string[];
      updatedAt: string;
    }
  | (PlaylistReceipt & { action: 'rename' | 'delete' });

type Member = {
  id: string;
  playlistId?: string | null;
  playlistName?: string | null;
};

// Apply the acknowledged edit without reading all playlists or rescanning disk.
// Assign and Create are moves. Collect and Add leave all other lists alone.
// Validate a proposed order against the entire list, including unresolved IDs.
export function applyPlaylistChange<T extends Member>(
  playlists: LibraryPlaylistDTO[],
  items: T[],
  change: Change
) {
  const selected = new Set('ids' in change ? change.ids : []);
  const next: LibraryPlaylistDTO[] = [];
  if (change.action === 'classify') {
    const known = new Set(playlists.map((p) => p.id));
    if (Object.keys(change.targets).some((id) => !known.has(id)))
      throw new Error('Playlist introuvable');
  }
  for (const list of playlists) {
    if (list.id === change.id && change.action === 'delete') continue;
    if (list.id === change.id && change.action === 'rename') {
      next.push({ ...list, name: change.name, updatedAt: change.updatedAt });
      continue;
    }
    if (change.action === 'order' && change.id === list.id) {
      if (
        selected.size !== list.itemIds.length ||
        selected.size !== change.ids.length ||
        list.itemIds.some((id) => !selected.has(id))
      )
        throw new Error('Le contenu de la playlist a changé.');
      next.push({
        ...list,
        itemIds: change.ids.slice(),
        updatedAt: change.updatedAt
      });
      continue;
    }
    if (change.action === 'classify') {
      if (!Object.hasOwn(change.targets, list.id)) {
        next.push(list);
        continue;
      }
      const ids = change.targets[list.id]
        ? [...new Set([...list.itemIds, ...selected])]
        : list.itemIds.filter((id) => !selected.has(id));
      next.push(
        ids.length === list.itemIds.length
          ? list
          : { ...list, itemIds: ids, updatedAt: change.updatedAt }
      );
      continue;
    }
    if (
      !selected.size ||
      change.action === 'collect' ||
      (change.id !== list.id &&
        ['order', 'add', 'exclude'].includes(change.action))
    ) {
      next.push(list);
      continue;
    }
    const ids =
      change.id === list.id && change.action !== 'exclude'
        ? [...new Set([...list.itemIds, ...selected])]
        : list.itemIds.filter((key) => !selected.has(key));
    next.push(
      ids.length === list.itemIds.length
        ? list
        : { ...list, itemIds: ids, updatedAt: change.updatedAt }
    );
  }
  if (
    change.action === 'create' ||
    change.action === 'collect' ||
    (change.action === 'classify' && change.create)
  ) {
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
    if (
      !selected.has(entry.id) &&
      !(change.id && entry.playlistId === change.id)
    )
      return entry;
    const owner = owners.get(entry.id);
    if (owner?.id === entry.playlistId && owner?.name === entry.playlistName)
      return entry;
    changed = true;
    return { ...entry, playlistId: owner?.id, playlistName: owner?.name };
  });
  return { playlists: next, items: changed ? updated : items };
}
