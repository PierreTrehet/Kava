import type { LibraryEntry } from '@/store/libraryStore';

export type MediaKind = LibraryEntry['kind'] | 'all';
export type MediaFacets = { playlist: string; folder: string; source: string };
// This context lives only for the current conversion. Reopen the same
// collection on “Change media” without pinning the previous title search.
export type PickerContext = {
  kind: MediaKind;
  filters?: MediaFacets;
  extract?: boolean;
};
export type PickRow = MediaFacets & {
  item: LibraryEntry;
  playlistIds: string[];
};
export const NO_COLLECTION = '__none';
export const clearFacets: MediaFacets = {
  playlist: '',
  folder: '',
  source: ''
};

export function indexMedia(
  items: LibraryEntry[],
  sourceOf: (item: LibraryEntry) => string,
  playlists: readonly { id: string; itemIds: readonly string[] }[] = []
) {
  // A LibraryEntry keeps one legacy playlistId. The hydrated playlist
  // snapshot carries the complete membership without duplicating picker rows.
  const memberships = new Map<string, Set<string>>();
  for (const list of playlists) {
    for (const id of list.itemIds) {
      const ids = memberships.get(id) ?? new Set<string>();
      ids.add(list.id);
      memberships.set(id, ids);
    }
  }
  return items.map((item) => {
    const ids = memberships.get(item.id);
    const playlistIds = ids ? [...ids] : [item.playlistId || NO_COLLECTION];
    return {
      item,
      playlist: playlistIds[0],
      playlistIds,
      folder: item.folderId || NO_COLLECTION,
      source: sourceOf(item)
    };
  });
}

export function pickerGroups(
  rows: PickRow[],
  key: keyof MediaFacets,
  label: (row: PickRow) => string,
  locale: string
) {
  const labels = new Map<string, string>();
  for (const row of rows) {
    if (key === 'playlist') {
      for (const playlist of row.playlistIds)
        if (!labels.has(playlist))
          labels.set(playlist, label({ ...row, playlist }));
    } else if (!labels.has(row[key])) labels.set(row[key], label(row));
  }
  const collator = new Intl.Collator(locale, {
    numeric: true,
    sensitivity: 'base'
  });
  return [...labels].sort(([a, nameA], [b, nameB]) =>
    a === NO_COLLECTION
      ? -1
      : b === NO_COLLECTION
        ? 1
        : collator.compare(nameA, nameB)
  );
}

function add(counts: Map<string, number>, key: string) {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

// Count each option with all other dimensions applied. Switching a source
// must never require clearing its own filter or show misleading counts.
export function filterMedia(
  rows: PickRow[],
  kind: MediaKind,
  filters: MediaFacets,
  matches: (item: LibraryEntry) => boolean
) {
  const results: PickRow[] = [];
  const counts = {
    playlist: new Map<string, number>(),
    folder: new Map<string, number>(),
    source: new Map<string, number>(),
    kind: { all: 0, audio: 0, video: 0 }
  };
  for (const row of rows) {
    if (!matches(row.item)) continue;
    const p = !filters.playlist || row.playlistIds.includes(filters.playlist);
    const f = !filters.folder || row.folder === filters.folder;
    const s = !filters.source || row.source === filters.source;
    if (p && f && s) {
      counts.kind.all++;
      counts.kind[row.item.kind]++;
    }
    if (kind !== 'all' && row.item.kind !== kind) continue;
    if (f && s)
      for (const playlist of row.playlistIds) add(counts.playlist, playlist);
    if (p && s) add(counts.folder, row.folder);
    if (p && f) add(counts.source, row.source);
    if (p && f && s) results.push(row);
  }
  return { results, counts };
}
