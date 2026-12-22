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
export type PickRow = MediaFacets & { item: LibraryEntry };
export const NO_COLLECTION = '__none';
export const clearFacets: MediaFacets = {
  playlist: '',
  folder: '',
  source: ''
};

export function indexMedia(
  items: LibraryEntry[],
  sourceOf: (item: LibraryEntry) => string
) {
  return items.map((item) => ({
    item,
    playlist: item.playlistId || NO_COLLECTION,
    folder: item.folderId || NO_COLLECTION,
    source: sourceOf(item)
  }));
}

export function pickerGroups(
  rows: PickRow[],
  key: keyof MediaFacets,
  label: (row: PickRow) => string,
  locale: string
) {
  const labels = new Map<string, string>();
  for (const row of rows) {
    if (!labels.has(row[key])) labels.set(row[key], label(row));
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
    const p = !filters.playlist || row.playlist === filters.playlist;
    const f = !filters.folder || row.folder === filters.folder;
    const s = !filters.source || row.source === filters.source;
    if (p && f && s) {
      counts.kind.all++;
      counts.kind[row.item.kind]++;
    }
    if (kind !== 'all' && row.item.kind !== kind) continue;
    if (f && s) add(counts.playlist, row.playlist);
    if (p && s) add(counts.folder, row.folder);
    if (p && f) add(counts.source, row.source);
    if (p && f && s) results.push(row);
  }
  return { results, counts };
}
