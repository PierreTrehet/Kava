import { searchText } from '../../lib/mediaFormat.ts';

export type ArchiveStatus = 'ready' | 'present' | 'unsupported' | 'missing';
export type ArchiveFormat = 'zip' | 'folder' | 'parts';
type ArchiveParts = { bytes: number; size: number };

export function portableMode(
  direction: 'import' | 'export',
  format: ArchiveFormat
) {
  if (direction === 'import')
    return format === 'zip' ? 'importZip' : 'importFolder';
  return { zip: 'exportZip', folder: 'exportFolder', parts: 'exportParts' }[
    format
  ];
}

export function partSizes({ bytes, size }: ArchiveParts) {
  const count = Math.ceil(bytes / size);
  const full = count - 1;
  return { count, full, last: bytes - full * size };
}

export type ArchiveReview = {
  name: string;
  parts?: ArchiveParts;
  groups: { name: string; count: number }[];
  entries: {
    title: string;
    bytes: number;
    kind: string;
    status: ArchiveStatus;
  }[];
  volumes: { name: string; required: number; available: number | null }[];
};

export function portableCounts(entries: ArchiveReview['entries']) {
  const totals = { ready: 0, present: 0, missing: 0, unsupported: 0, bytes: 0 };
  for (const item of entries) {
    totals[item.status] += 1;
    if (item.status === 'ready') totals.bytes += item.bytes;
  }
  return totals;
}

export function canPublishArchive(
  plan: Pick<ArchiveReview, 'groups' | 'entries'>,
  exporting: boolean,
  counts = portableCounts(plan.entries)
) {
  if (counts.ready + counts.present > 0) return true;
  // Empty playlists are valid. Never turn a selection where every file
  // failed into an apparently successful, empty export.
  return (
    (!exporting || plan.entries.length === 0) &&
    plan.groups.some((group) => group.count === 0)
  );
}

export function selectedLists(chosen: string[], lists: { id: string }[]) {
  const active = new Set(lists.map((list) => list.id));
  return chosen.filter((id) => active.has(id));
}

export function listPage<T extends { name?: string; title?: string }>(
  rows: T[],
  query: string,
  offset: number,
  size: number
) {
  const needle = searchText(query);
  const matches = needle
    ? rows.filter((row) =>
        searchText(row.name ?? row.title ?? '').includes(needle)
      )
    : rows;
  const total = matches.length;
  const start = Math.max(
    0,
    Math.min(offset, Math.floor((total - 1) / size) * size)
  );
  return { start, total, items: matches.slice(start, start + size) };
}
