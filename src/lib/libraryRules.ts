import type { LibraryEntry as Media } from '../store/libraryStore.ts';
import { isRemote } from './hybrid.ts';
import { splitPath, type ListEntry } from './curation.ts';
import type { PendingList } from '../store/deskStore.ts';
import type { PlaylistEdit } from './playlistChanges.ts';

export function storageTotals(items: Media[], copyIds?: string[]) {
  const knownCopies = copyIds ? new Set(copyIds) : undefined;
  const isCopy = (item: Media) =>
    !!item.savedLink && (knownCopies?.has(item.id) ?? true);
  const paths = new Set<string>();
  let originals = 0,
    copies = 0,
    online = 0,
    missing = 0,
    unknown = 0;
  const entries: Media[] = [];
  for (const item of items) {
    if (isRemote(item)) online++;
    if (item.missing) missing++;
    if (!item.path || item.missing) continue;
    const key = item.path.replace(/\\/g, '/').toLowerCase();
    if (paths.has(key)) continue;
    paths.add(key);
    entries.push(item);
    if (!item.sizeBytes) unknown++;
    else if (isCopy(item)) copies += item.sizeBytes;
    else originals += item.sizeBytes;
  }
  return { originals, copies, online, missing, unknown, entries, isCopy };
}

export type Volumes = {
  audio: number | null;
  video: number | null;
  shared?: boolean;
};
export function allowance(selection: Media[], volumes?: Volumes) {
  let audio = 0,
    video = 0,
    unknown = 0,
    estimated = 0;
  for (const item of selection) {
    if (!isRemote(item)) continue;
    const audioOnly = item.kind === 'audio';
    let bytes = item.sizeBytes;
    if (!bytes) {
      if (!item.durationSec) {
        unknown++;
        continue;
      }
      // Store neither remote tokens nor a guessed content length in the catalog.
      bytes = Math.ceil(
        (item.durationSec * (audioOnly ? 192000 : 5000000)) / 8
      );
      estimated++;
    }
    if (audioOnly) audio += bytes;
    else video += bytes;
  }
  const free = (required: number, available?: number | null) => {
    if (!required) return true;
    if (available == null) return undefined;
    return available >= required * 2.05 + 8 * 1024 * 1024;
  };
  const checks = volumes?.shared
    ? [free(audio + video, volumes.audio ?? volumes.video)]
    : [free(audio, volumes?.audio), free(video, volumes?.video)];
  const enough = checks.includes(false)
    ? false
    : unknown || checks.includes(undefined)
      ? undefined
      : true;
  return { audio, video, estimated, unknown, enough };
}

export function orderFromSource(ids: string[], source: string[]) {
  const keep = new Set(ids);
  return [...new Set([...source.filter((id) => keep.has(id)), ...ids])];
}

export function moveIntoGroup<T extends { id: string; playlists: string[] }>(
  groups: T[],
  next: string | null,
  id: string
) {
  return groups.map((g) => {
    if (g.id === next)
      return g.playlists.includes(id)
        ? g
        : { ...g, playlists: [...g.playlists, id] };
    return g.playlists.includes(id)
      ? { ...g, playlists: g.playlists.filter((i) => i !== id) }
      : g;
  });
}

/** A pending M3U8 is resolved against its original directory, using only the local index. */
export function pendingImport(
  input: ListEntry[],
  files: { id: string; path: string; missing?: boolean }[],
  directory = ''
) {
  const byPath = new Map<string, string | null>();
  const byName = new Map<string, string | null>();
  const available = new Set<string>();
  const key = (raw: string) =>
    splitPath(raw).join('/').toLowerCase().normalize('NFC');
  const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
  for (const file of files) {
    if (!file.path) continue;
    const path = key(file.path);
    const name = nameOf(path);
    byName.set(name, file.missing || byName.has(name) ? null : file.id);
    if (file.missing) continue;
    available.add(file.id);
    byPath.set(path, byPath.has(path) ? null : file.id);
  }
  // When the picker supplies no folder, a lone filename can be reviewed by
  // name. Otherwise even a bare name is relative to the original playlist.
  for (const row of input) {
    if (row.reason !== 'network' && /[\\/]/.test(row.label)) {
      byName.set(nameOf(key(row.label)), null);
    }
  }
  const chosen = new Set<string>();
  let duplicates = 0,
    ignored = 0,
    missing = 0;
  const rows: ListEntry[] = input.map((row) => {
    if (row.reason === 'network') {
      ignored++;
      return row;
    }
    const absolute = /^[a-z]:[\\/]/i.test(row.label);
    const path = key(
      absolute || !directory ? row.label : directory + '/' + row.label
    );
    let id = row.id && available.has(row.id) ? row.id : byPath.get(path);
    if (!directory && id === undefined && !row.id && !/[\\/]/.test(row.label))
      id = byName.get(nameOf(path));
    if (!id) {
      missing++;
      return {
        label: row.label,
        reason: id === null ? 'ambiguous' : 'missing'
      };
    }
    if (chosen.has(id)) duplicates++;
    chosen.add(id);
    return { label: row.label, id };
  });
  return { ids: [...chosen], rows, duplicates, ignored, missing };
}

export async function savePendingImport(options: {
  draft: PendingList;
  preview: ReturnType<typeof pendingImport>;
  previous: PendingList[];
  current?: { id: string; itemIds: string[] };
  edit: (change: PlaylistEdit) => Promise<{ id: string }>;
  persist: (pending: PendingList[]) => void;
  tooMany: string;
}) {
  const { draft, preview, previous, current, edit, persist } = options;
  const rows = preview.rows.filter((row) => row.reason !== 'network');
  const others = previous.filter((list) => list.id !== draft.id);
  const { ids } = preview;
  let playlistId = current?.id;
  const waiting = (id?: string) => [
    { ...draft, rows, playlistId: id },
    ...others
  ];
  if (preview.missing) {
    // Both draft and playlist IDs are UUIDs. Reserve space for the receipt
    // before changing any playlist, including the actual browser quota.
    const pending = waiting(playlistId ?? (ids.length ? draft.id : undefined));
    if (JSON.stringify(pending).length > 900000)
      throw new Error(options.tooMany);
    persist(pending);
  }
  try {
    if (ids.length && current) {
      const known = new Set(current.itemIds);
      const additions = ids.filter((id) => !known.has(id));
      if (additions.length)
        await edit({ action: 'add', id: current.id, ids: additions });
      // Preserve items added independently while some paths were still missing.
      await edit({
        action: 'order',
        id: current.id,
        ids: [...new Set([...ids, ...current.itemIds])]
      });
    } else if (ids.length) {
      const receipt = await edit({
        action: 'collect',
        name: draft.name.trim(),
        ids
      });
      playlistId = receipt.id;
    }
  } catch (error) {
    if (preview.missing) persist(previous);
    throw error;
  }
  if (!preview.missing && others.length !== previous.length) persist(others);
  if (preview.missing && !current && playlistId) persist(waiting(playlistId));
  return playlistId;
}
