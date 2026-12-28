import type { Bookmark } from '@/store/playbackPositions';
import type { LibraryEntry } from '@/store/libraryStore';
import type { LibraryPlaylistDTO } from '@/pages/Library/ipc';

import type { JournalEntry } from './messages';

export type Selection = { ids: string[]; playlistIds: string[] };
export type Handoff = Selection & { queuePosition: number };
export type Policy = {
  stream: boolean;
  links: boolean;
  positions: boolean;
  favorites: boolean;
  metadata: boolean;
  writable: boolean;
};
export type Peer = {
  id: string;
  name: string;
  created: number;
  temporary: boolean;
  selection: Selection;
  policy: Policy;
};
type Pending = {
  id: string;
  name: string;
  comparison: string;
  remember: boolean;
  approved: boolean;
};
export type Code = {
  width: number;
  cells: string;
  manual: string;
  pin: string;
};
export type Invitation = { expires: number } & (Code | { pending: Pending });
export type Live = {
  address: string;
  endpoint: string;
  discovery: boolean;
  invitation: Invitation | null;
  lastSeen: Record<string, number>;
  castEpoch: string;
  cast: Record<string, string | null>;
};
export type Batch = {
  id: string;
  peer: string;
  title: string;
  created: number;
  count: number;
  queuePosition: number | null;
  status: 'waiting' | 'accepted' | 'received' | 'revoked' | 'declined';
};
export type Outgoing = Batch & {
  generated?: boolean;
  confirmed?: number | null;
  origin: string;
  links: boolean;
};
export type Incoming = Batch & {
  items: {
    title: string;
    creator: string;
    size: number;
    format: string;
    kind: string;
    link: boolean;
  }[];
  reviewed: boolean;
  required: number;
  peak: number;
  free: number | null;
  duplicates: number;
  received: number;
  queue: string[];
  playlist: string | null;
};
export type NetworkAdapter = {
  address: string;
  name: string;
  kind: 'wifi' | 'ethernet' | 'virtual' | 'other';
};
export type Status = {
  time: number;
  live: Live | null;
  interfaces: NetworkAdapter[] | null;
  peers: Peer[];
  incoming: Incoming[];
  outgoing: Outgoing[];
  journal: (JournalEntry & { time: number })[];
};
export type Control =
  | { type: 'start' | 'rebind'; address: string }
  | { type: 'stop' | 'invite' | 'cancelInvite' | 'rotate' | 'clearLog' }
  | { type: 'confirm' | 'review'; id: string; accept: boolean }
  | { type: 'forget'; peer: string }
  | { type: 'cast'; peer: string; epoch: string; allow: boolean }
  | { type: 'share'; peer: string; selection: Selection; policy: Policy }
  | {
      type: 'send';
      peer: string;
      selection: Selection;
      links: boolean;
      queuePosition: number | null;
    }
  | { type: 'assign'; peer: string; id: string }
  | { type: 'withdraw' | 'reject'; id: string };
export type BookmarkEvent = {
  id: string;
  millis: number;
  expected: number;
  duration: number;
  updatedAt?: number;
};
export type Task = (
  command: Control,
  success?: string
) => Promise<Status | undefined>;
export type Common = { state: Status; run: Task; busy: boolean };
export type Page = 'devices' | 'send' | 'share' | 'exchange' | 'journal';

export const emptyPolicy: Policy = {
  stream: false,
  links: false,
  positions: false,
  favorites: false,
  metadata: false,
  writable: false
};
export const activeBatch = (value: Batch) =>
  ['waiting', 'accepted'].includes(value.status);

// A PC stream can be shared without ever opening an HTTP route to the TV.
// Bind the confirmation to this particular listening session.
export function tvAccess(live: Live | null, peer: Peer) {
  const selection = peer.selection;
  if (
    !live?.castEpoch ||
    !peer.policy.stream ||
    (!selection.ids.length && !selection.playlistIds.length)
  )
    return null;
  return {
    type: 'cast' as const,
    peer: peer.id,
    epoch: live.castEpoch,
    allow: live.cast[peer.id] === undefined
  };
}

export function networkChoice(
  interfaces: string[],
  live: string | undefined,
  preferred: string
) {
  const choices = interfaces.filter((address) => address !== live);
  return {
    missing: !!live && !interfaces.includes(live),
    choices,
    address: choices.includes(preferred) ? preferred : (choices[0] ?? '')
  };
}
export const manualCode = (value: string) =>
  value
    .toUpperCase()
    .match(/.{1,4}/g)
    ?.join(' ') ?? '';
export const enoughSpace = ({ peak, free }: Pick<Incoming, 'peak' | 'free'>) =>
  !peak || free === null || peak + 32 * 1024 * 1024 <= free;

export function selectionSummary(
  selection: Selection,
  items: LibraryEntry[],
  lists: LibraryPlaylistDTO[]
) {
  const index = new Map(items.map((row) => [row.id, row]));
  const groups = new Map(lists.map((list) => [list.id, list]));
  const selected = new Set(selection.ids);
  let invalid = 0;
  for (const id of selection.playlistIds) {
    const list = groups.get(id);
    if (!list) invalid++;
    else for (const key of list.itemIds) selected.add(key);
  }
  let bytes = 0;
  let unknown = 0;
  let pages = 0;
  let files = 0;
  for (const id of selected) {
    const item = index.get(id);
    if (!item || item.preview) {
      invalid++;
      continue;
    }
    if (item.webpageUrl) pages++;
    if (!item.path || item.missing) continue;
    files++;
    if (item.sizeBytes && item.sizeBytes > 0) bytes += item.sizeBytes;
    else unknown++;
  }
  return { ids: [...selected], bytes, unknown, invalid, pages, files };
}

export function handoff({
  currentId,
  queue,
  progressSec
}: {
  currentId: string | null;
  queue: string[];
  progressSec: number;
}): Handoff | null {
  if (!currentId || !Number.isFinite(progressSec)) return null;
  const start = queue.indexOf(currentId);
  const ids = [...new Set([currentId, ...queue.slice(start + 1)])];
  return {
    ids,
    playlistIds: [],
    queuePosition: Math.max(0, Math.round(progressSec * 1000))
  };
}

export function matchesBookmark(
  update: BookmarkEvent,
  records: Bookmark[],
  activeId: string | null
) {
  if (
    !update?.id ||
    update.id === activeId ||
    !Number.isSafeInteger(update.millis) ||
    !Number.isSafeInteger(update.duration) ||
    update.millis < 0 ||
    update.duration <= 0 ||
    update.millis >= update.duration
  )
    return false;
  const current = records.find((record) => record.id === update.id);
  return Math.round((current?.position ?? 0) * 1000) === update.expected;
}
