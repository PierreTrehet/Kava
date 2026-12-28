import type { LibraryEntry as Media } from '../store/libraryStore.ts';
import type { Playlist } from '../store/playlistStore.ts';
import type { QueueItem } from '../pages/Downloads/types.ts';
import type { AllDetails } from './curation.ts';
import { canPlay } from './hybrid.ts';
import { searchText } from './mediaFormat.ts';

type Queue = { currentId: string | null; queue: string[] };
type Playback = Queue & {
  queueEdited: boolean;
  progressSec: number;
  durationSec: number;
  shuffle: boolean;
  originalOrder: string[] | null;
  repeat: 'one' | 'all' | 'off';
};
export type Session = Playback & { updatedAt: number };
export type Marker = {
  id: string;
  mediaId: string;
  time: number;
  end?: number;
  text: string;
  color?: string;
};
export type SessionScope = 'all' | 'rest' | 'selection';
export type Completion = 'done' | 'reset' | 'hide' | 'show';
export const marksFor = (markers: Marker[], id: string) =>
  markers.filter((m) => m.mediaId === id).sort((a, b) => a.time - b.time);

type Cursor = { currentId: string | null; status: string; progressSec: number };

// A paused decoder can flush its old cursor again when the window goes into
// the background or the track is unloaded. Only a new playback action may
// supersede an explicit dismissal, reset or completion on that title.
export function createCheckpointGuard() {
  let held: { id: string; clearPosition: boolean } | undefined;
  return {
    hold(id: string, action: 'dismiss' | 'reset' | 'done') {
      held = {
        id,
        clearPosition:
          action !== 'dismiss' || (held?.id === id && held.clearPosition)
      };
    },
    session: (id: string) => held?.id !== id,
    position: (id: string) => held?.id !== id || !held.clearPosition,
    observe(next: Cursor, old: Cursor) {
      if (!held || next.currentId !== held.id) return;
      if (
        next.currentId !== old.currentId ||
        (next.status !== old.status &&
          (next.status === 'playing' || next.status === 'loading')) ||
        (next.status === 'playing' && next.progressSec !== old.progressSec) ||
        (next.status === 'paused' &&
          old.status === 'paused' &&
          next.progressSec !== old.progressSec)
      )
        held = undefined;
    }
  };
}

export const checkpoints = createCheckpointGuard();

export function sessionQueue(
  player: Queue,
  known: Set<string>,
  scope: SessionScope,
  selection?: Set<string>
) {
  const i = player.currentId ? player.queue.indexOf(player.currentId) : -1;
  const picked =
    scope === 'rest'
      ? player.queue.slice(i + 1)
      : scope === 'selection'
        ? player.queue.filter((id) => selection?.has(id))
        : player.queue;
  const ids = [
    ...new Set(
      picked.filter((id) => known.has(id) && !id.startsWith('preview-'))
    )
  ];
  return { ids, excluded: picked.length - ids.length };
}
export function snapshotOf(
  p: Playback,
  known: Set<string>,
  discreet = false
): Session | undefined {
  if (
    discreet ||
    !p.currentId ||
    !known.has(p.currentId) ||
    p.currentId.startsWith('preview-')
  )
    return;
  const { ids } = sessionQueue(p, known, 'all');
  if (!ids.includes(p.currentId)) ids.unshift(p.currentId);
  const full = new Set(ids);
  return {
    currentId: p.currentId,
    queue: ids,
    progressSec: p.progressSec,
    durationSec: p.durationSec,
    repeat: p.repeat,
    queueEdited: p.queueEdited,
    shuffle: p.shuffle,
    originalOrder: p.originalOrder?.filter((id) => full.has(id)) ?? null,
    updatedAt: Date.now()
  };
}
export function restoreSession(p: Session, items: Media[]) {
  const playable = new Map(items.filter(canPlay).map((e) => [e.id, e]));
  const missing = p.queue.filter((id) => !playable.has(id));
  const queue = p.queue.filter((id) => playable.has(id));
  const active =
    p.currentId && playable.has(p.currentId) ? p.currentId : queue[0];
  const e = playable.get(active);
  if (!e) return { missing, restored: undefined };
  const durationSec =
    e.durationSec || (active === p.currentId ? p.durationSec : 0);
  const progressSec =
    active === p.currentId &&
    Number.isFinite(p.progressSec) &&
    p.progressSec > 0 &&
    (!durationSec || p.progressSec < durationSec)
      ? p.progressSec
      : 0;
  const originalOrder =
    p.originalOrder?.filter((id) => playable.has(id)) ?? null;
  return {
    missing,
    restored: {
      currentId: active,
      queue,
      queueEdited: p.queueEdited,
      progressSec,
      durationSec,
      shuffle: p.shuffle,
      originalOrder,
      repeat: p.repeat,
      status: 'paused' as const,
      engine: 'none' as const
    }
  };
}

export function markTransition(
  state: { done: string[]; hidden: string[] },
  id: string,
  action: Completion
) {
  const done = new Set(state.done),
    hidden = new Set(state.hidden);
  if (action === 'done') done.add(id);
  if (action === 'reset') done.delete(id);
  if (action === 'hide') hidden.add(id);
  else hidden.delete(id);
  return {
    done: [...done],
    hidden: [...hidden],
    clear: action === 'done' || action === 'reset'
  };
}

export function groupMatches<F extends { id: string; name: string }>(
  q: string,
  all: Media[],
  lists: Playlist[],
  folders: F[],
  jobs: QueueItem[],
  details: AllDetails
) {
  const terms = searchText(q).split(/\s+/g).filter(Boolean);
  const score = (text: string) => {
    const normalized = searchText(text);
    if (!terms.every((v) => normalized.includes(v))) return -1;
    return normalized.startsWith(terms[0]) ? 0 : 1;
  };
  const ids = new Set<string>();
  const found: Media[] = [],
    others: Media[] = [];
  const artists = new Map<string, { name: string; ids: string[] }>();
  for (const e of all) {
    const d = details[e.id];
    const rank = score(
      [
        e.title,
        e.uploader,
        d?.artist,
        d?.album,
        ...(d?.contributors ?? []),
        ...(d?.tags ?? []),
        d?.notes,
        e.path.split(/[\\/]/).at(-1)
      ].join(' ')
    );
    if (rank >= 0) {
      (rank ? others : found).push(e);
      ids.add(e.id);
    }
    for (const name of new Set([
      e.uploader,
      d?.artist,
      ...(d?.contributors ?? [])
    ])) {
      if (!name || score(name) < 0) continue;
      const key = searchText(name);
      let row = artists.get(key);
      if (!row) {
        row = { name, ids: [] };
        artists.set(key, row);
      }
      row.ids.push(e.id);
    }
  }
  const playlists = lists.flatMap((l) => {
    const reveal = l.itemIds.find((id) => ids.has(id));
    return reveal || score(l.name) >= 0 ? [{ ...l, reveal }] : [];
  });
  return {
    media: [...found, ...others],
    artists: [...artists.values()],
    playlists,
    folders: folders.filter(
      (f) =>
        score(f.name) >= 0 ||
        all.some((e) => e.folderId === f.id && ids.has(e.id))
    ),
    transfers: jobs.filter(
      (j) =>
        score(
          [
            j.meta?.title,
            j.meta?.uploader,
            j.playlistName,
            j.folderName,
            j.sourceLabel,
            j.outPath?.split(/[\\/]/).at(-1)
          ].join(' ')
        ) >= 0
    )
  };
}
