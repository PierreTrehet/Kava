import type { LibraryEntry } from '@/store/libraryStore';
import { searchText } from '@/lib/mediaFormat';

export const LIBRARY_SORTS = [
  'recent',
  'title',
  'artist',
  'length',
  'size'
] as const;
export type LibrarySort = (typeof LIBRARY_SORTS)[number];

type LibraryIndex = { title: string; text: string; time: number };
const index = new WeakMap<LibraryEntry, LibraryIndex>();

function indexed(entry: LibraryEntry) {
  let cached = index.get(entry);
  if (!cached) {
    const title = searchText(entry.title);
    cached = {
      title,
      text: searchText(
        [
          title,
          entry.uploader,
          entry.source,
          entry.sourceLabel,
          entry.playlistName,
          entry.folderName,
          entry.path.split(/[\\/]/).pop()
        ].join(' ')
      ),
      time: Date.parse(entry.createdAt) || 0
    };
    index.set(entry, cached);
  }
  return cached;
}

// Same display title does not guarantee identical files. Only present candidates.
export function similarTitles(items: LibraryEntry[]) {
  const seen = new Set<string>();
  const similar = new Set<string>();
  for (const item of items) {
    const { title } = indexed(item);
    if (title && seen.has(title)) similar.add(title);
    seen.add(title);
  }
  return similar;
}

export function matchesLibraryText(
  item: LibraryEntry,
  tokens: readonly string[]
) {
  return tokens.every((token) => indexed(item).text.includes(token));
}

export function libraryResults(
  items: LibraryEntry[],
  query: string,
  favorites: Set<string> | null,
  similar: Set<string> | null,
  sort: LibrarySort,
  collator: Intl.Collator,
  countOnly = false
) {
  const tokens = searchText(query).split(/\s+/).filter(Boolean);
  const result = items.filter((item) => {
    if (favorites && !favorites.has(item.id)) return false;
    if (similar && !similar.has(indexed(item).title)) return false;
    return matchesLibraryText(item, tokens);
  });
  if (countOnly) return result;
  result.sort((a, b) => {
    const title = () => collator.compare(a.title, b.title);
    if (similar) {
      const diff = title();
      if (diff) return diff;
    }
    switch (sort) {
      case 'length':
        return (b.durationSec ?? 0) - (a.durationSec ?? 0) || title();
      case 'size':
        return (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0) || title();
      case 'title':
        return title() || collator.compare(a.uploader, b.uploader);
      case 'artist':
        return collator.compare(a.uploader, b.uploader) || title();
      default:
        return indexed(b).time - indexed(a).time;
    }
  });
  return result;
}

export function readDisplaySetting(key: string) {
  try {
    return localStorage.getItem('kava.library.' + key);
  } catch {
    return null;
  }
}
export function saveDisplaySetting(key: string, value: string) {
  try {
    localStorage.setItem('kava.library.' + key, value);
  } catch {
    /* The in-memory setting remains available for this session. */
  }
}
