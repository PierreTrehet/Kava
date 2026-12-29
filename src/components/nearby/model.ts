import type { Bookmark } from '@/store/playbackPositions';
import type { LibraryEntry, PhoneWebStream } from '@/store/libraryStore';
import type { LibraryPlaylistDTO } from '@/pages/Library/ipc';
import type { AllDetails } from '@/lib/curation';
import { stablePage } from '../../lib/hybrid.ts';

import type { JournalEntry } from './messages';

export type Selection = { ids: string[]; playlistIds: string[] };
export type StreamingSelection = Selection & {
  all?: boolean;
  excludedIds?: string[];
};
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
  streaming?: StreamingSelection;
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
  autoStart: boolean;
  manualNetwork: boolean;
  live: Live | null;
  interfaces: NetworkAdapter[] | null;
  peers: Peer[];
  incoming: Incoming[];
  outgoing: Outgoing[];
  journal: (JournalEntry & { time: number })[];
};
export type Control =
  | { type: 'resume' }
  | { type: 'autoStart'; enabled: boolean }
  | { type: 'start' | 'rebind'; address: string }
  | { type: 'stop' | 'invite' | 'cancelInvite' | 'rotate' | 'clearLog' }
  | { type: 'confirm' | 'review'; id: string; accept: boolean }
  | { type: 'forget'; peer: string }
  | { type: 'cast'; peer: string; epoch: string; allow: boolean }
  | { type: 'share'; peer: string; selection: Selection; policy: Policy }
  | { type: 'streaming'; peer: string; selection: StreamingSelection }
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
export type Page =
  'devices' | 'send' | 'streaming' | 'share' | 'exchange' | 'journal';

export type PhoneCatalog = {
  peer: string;
  name: string;
  items: {
    id: string;
    title: string;
    creator: string;
    kind: LibraryEntry['kind'];
    format: string;
    seconds: number;
    size: number;
    localId?: string | null;
    artwork?: string | null;
    webStream?: PhoneWebStream | null;
  }[];
};

export type LocationFilter = 'all' | 'phone' | 'pc';

// Only the native feed supplies webStream. A page cannot be a byte-range file.
function phoneItem(item: PhoneCatalog['items'][number]) {
  if (!item.id.startsWith('preview-phone-')) return false;
  const page = item.webStream;
  if (!page) return item.format !== 'link';
  const { url, part, videoId } = page;
  return (
    item.format === 'link' &&
    item.size === 0 &&
    item.localId == null &&
    (item.kind === 'audio' || item.kind === 'video') &&
    url?.startsWith('https://') &&
    !!stablePage(url) &&
    (videoId == null ||
      (/^[\w.-]{1,120}$/.test(videoId) &&
        (!videoId.startsWith('kava-html5-') ||
          /^kava-html5-v1-[a-f0-9]{64}$/.test(videoId)))) &&
    (part == null ||
      (!!videoId &&
        Number.isSafeInteger(part) &&
        part >= 1 &&
        part <= 1_000_000))
  );
}

export function phoneEntries(phones: PhoneCatalog[]): LibraryEntry[] {
  return phones.flatMap((phone) =>
    phone.items.filter(phoneItem).map((item): LibraryEntry => ({
      id: item.id,
      videoId: item.id,
      title: item.title,
      uploader: item.creator,
      source: 'unknown',
      sourceLabel: phone.name,
      kind: item.kind,
      sizeBytes: item.size,
      durationSec: item.seconds || undefined,
      createdAt: '',
      path: '',
      preview: true,
      phoneStream: {
        peer: phone.peer,
        format: item.format,
        localId: item.localId,
        // Keep the identity separate from saved cards and ordinary previews.
        // An open is always authorized by the native feed using only item.id.
        webStream: item.webStream ?? undefined,
        artwork:
          item.artwork && /^phone-art-[a-f0-9]{32}$/.test(item.artwork)
            ? item.artwork
            : undefined
      }
    }))
  );
}

export const localFile = (entry: LibraryEntry) =>
  !!entry.path && !entry.missing && !entry.preview && !entry.phoneStream;

// Mirror nearby/protocol.rs media_mime and MAX_BYTES. Availability in the
// library and compatibility with the phone are separate conditions.
const streamFormats = {
  audio: new Set([
    'mp3',
    'm4a',
    'm4b',
    'wav',
    'flac',
    'aac',
    'ogg',
    'opus',
    'oga'
  ]),
  video: new Set(['mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi', '3gp', 'ts'])
};

export function streamableFile(entry: LibraryEntry) {
  if (!localFile(entry)) return false;
  const size = entry.sizeBytes;
  // Older index entries can omit size. Native sharing checks the actual file.
  if (
    size !== undefined &&
    (!Number.isSafeInteger(size) || size <= 0 || size > 128 * 1024 ** 3)
  )
    return false;
  const file = entry.path.split(/[\\/]/).at(-1) ?? '';
  const dot = file.lastIndexOf('.');
  return (
    dot > 0 && streamFormats[entry.kind].has(file.slice(dot + 1).toLowerCase())
  );
}

// A source attached to a local file is never a fallback grant. Rust validates
// the page, its selector and source visibility when indexing and serving it.
function streamable(entry: LibraryEntry, details?: AllDetails) {
  return (
    streamableFile(entry) ||
    (entry.streamPage === true &&
      !!entry.savedLink &&
      !!entry.webpageUrl &&
      !entry.path &&
      !entry.missing &&
      !entry.preview &&
      !entry.phoneStream &&
      !details?.[entry.id]?.hideSource)
  );
}

export function streamingSources(
  entries: LibraryEntry[],
  playlists: LibraryPlaylistDTO[],
  details?: AllDetails
) {
  const items = entries.filter((item) => streamable(item, details));
  const ids = new Set(items.map((item) => item.id));
  const lists = playlists
    .map((list) => ({
      ...list,
      itemIds: list.itemIds.filter((id) => ids.has(id))
    }))
    .filter((list) => list.itemIds.length);
  return { items, ids, lists };
}

// Reuse this for the Send shortcut and the explicit removal of stale grants.
// Neither operation mutates the last saved selection before the user applies it.
export function availableStreaming(
  selection: StreamingSelection,
  source: ReturnType<typeof streamingSources>
) {
  if (selection.all) return wholeLibrary(new Set(selection.excludedIds));
  const lists = new Set(source.lists.map((list) => list.id));
  return streamSelection(
    new Set(selection.ids.filter((id) => source.ids.has(id))),
    new Set(selection.playlistIds.filter((id) => lists.has(id))),
    new Set(selection.excludedIds)
  );
}

// Match links by public page and exact rendition. A page with several
// players requires an identifier, even if their titles and durations agree.
function pageIndex(local: LibraryEntry[]) {
  const pages = new Map<string, Set<string>>();
  function add(
    kind: LibraryEntry['kind'],
    source: PhoneWebStream,
    fromPC = false
  ) {
    const page = stablePage(source.url);
    if (!page) return false;
    const url = new URL(page);
    for (const key of [...url.searchParams.keys()]) {
      if (/^(si|feature|ref_src|ref_url)$/i.test(key))
        url.searchParams.delete(key);
    }
    // Like hybrid.matchCopy, follow an HTML5 player or a story after it
    // moves. Android pins a highlight in the fragment, Windows in videoId.
    const story =
      /^(www\.)?instagram\.com$/.test(url.hostname) &&
      url.pathname.startsWith('/stories/');
    const pinned = story && /^#kava-story=([\w-]{1,11})$/.exec(url.hash)?.[1];
    if (pinned) url.hash = '';
    const id = pinned || source.videoId || '';
    const selector = id.startsWith('kava-html5-v1-')
      ? 'html5'
      : story && id
        ? 'story'
        : (source.part ?? 0);
    if (selector && !id) return false;
    const key = JSON.stringify([kind, url.href, selector]);
    const players = pages.get(key) ?? new Set<string>();
    // A bare URL can match one unnumbered player. Do not let that match
    // erase a conflicting ID on another device.
    if (
      !fromPC &&
      (players.has(id) ||
        (!selector && players.size === 1 && (!id || players.has(''))))
    )
      return false;
    players.add(id);
    pages.set(key, players);
    return true;
  }
  for (const item of local) {
    if (
      item.webpageUrl &&
      !item.missing &&
      !item.preview &&
      (localFile(item) || item.savedLink)
    )
      add(
        item.kind,
        {
          url: item.webpageUrl,
          part: item.part,
          videoId: item.videoId === item.id ? undefined : item.videoId
        },
        true
      );
  }
  return add;
}

// Only the native catalogue can assert a file match. Recheck that the
// indexed PC entry still has a playable file before hiding its phone copy.
export function locationItems(
  local: LibraryEntry[],
  streams: LibraryEntry[],
  location: LocationFilter,
  connected: boolean
) {
  if (!connected) return local;
  if (location === 'pc') return local.filter(localFile);
  if (!streams.length) return location === 'phone' ? [] : local;
  const copies = new Map(
    local.filter(localFile).map((item) => [item.id, item])
  );
  let includePage: ReturnType<typeof pageIndex> | undefined;
  const remote = streams.filter((item) => {
    if (item.phoneStream?.webStream) {
      includePage ??= pageIndex(local);
      return includePage(item.kind, item.phoneStream.webStream);
    }
    const id = item.phoneStream?.localId;
    const copy = id ? copies.get(id) : undefined;
    return (
      !copy ||
      copy.kind !== item.kind ||
      (copy.sizeBytes !== undefined && copy.sizeBytes !== item.sizeBytes)
    );
  });
  return location === 'phone' ? remote : [...local, ...remote];
}

export function withdrawPhoneItems(
  player: {
    currentId: string | null;
    queue: string[];
    unload: () => void;
    discard: (ids: Set<string>) => void;
  },
  removed: Set<string>
) {
  if (player.currentId && removed.has(player.currentId)) player.unload();
  if (player.queue.some((id) => removed.has(id))) player.discard(removed);
}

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

// Exclusions apply to every selected playlist. Explicit titles still take
// precedence, including titles added through the shortcut from Send.
function streamSelection(
  ids: Set<string>,
  playlists: Set<string>,
  excluded: Set<string>
): StreamingSelection {
  const selection: StreamingSelection = {
    ids: [...ids],
    playlistIds: [...playlists]
  };
  if (playlists.size && excluded.size) {
    const remaining = [...excluded].filter((id) => !ids.has(id));
    if (remaining.length) selection.excludedIds = remaining;
  }
  return selection;
}

export function mergeStreaming(current: StreamingSelection, added: Selection) {
  return streamSelection(
    new Set([...current.ids, ...added.ids]),
    new Set([...current.playlistIds, ...added.playlistIds]),
    new Set(current.excludedIds)
  );
}

export function streamingActive(grant?: StreamingSelection) {
  return !!(grant?.all || grant?.ids.length || grant?.playlistIds.length);
}

// The whole library follows the index. Never serialize its current contents
// or discard an exception because the corresponding title is temporarily absent.
function wholeLibrary(excluded: Set<string>): StreamingSelection {
  const grant: StreamingSelection = { all: true, ids: [], playlistIds: [] };
  if (excluded.size) grant.excludedIds = [...excluded];
  return grant;
}

// Keep the two unsaved choices independent. Even a shortcut containing no
// compatible titles is a manual draft, never consent to share the library.
export function streamingDraft(
  current?: StreamingSelection,
  added?: Selection
) {
  const library = wholeLibrary(new Set(current?.excludedIds));
  return {
    all: !added && (!!current?.all || !streamingActive(current)),
    library,
    // A playlist from Send can include an excluded title. Only an explicitly
    // selected title overrides the saved exception.
    manual: mergeStreaming(
      current && !current.all ? current : library,
      added ?? { ids: [], playlistIds: [] }
    )
  };
}

export function changeStreaming(
  selection: StreamingSelection,
  inherited: ReadonlySet<string>,
  field: keyof Selection,
  changed: string[],
  enable: boolean
) {
  const excluded = new Set(selection.excludedIds);
  if (selection.all) {
    if (field === 'ids') {
      for (const id of changed) {
        if (enable) excluded.delete(id);
        else excluded.add(id);
      }
    }
    return wholeLibrary(excluded);
  }
  const ids = new Set(selection.ids);
  const playlists = new Set(selection.playlistIds);
  for (const id of changed) {
    if (field === 'playlistIds') {
      if (enable) playlists.add(id);
      else playlists.delete(id);
    } else if (enable) {
      excluded.delete(id);
      // Rechecking a playlist title restores membership, without pinning it.
      if (!inherited.has(id)) ids.add(id);
    } else {
      ids.delete(id);
      if (inherited.has(id)) excluded.add(id);
      else excluded.delete(id);
    }
  }
  return streamSelection(ids, playlists, excluded);
}

export function selectionSummary(
  selection: StreamingSelection,
  items: LibraryEntry[],
  lists: LibraryPlaylistDTO[]
) {
  const index = new Map(items.map((row) => [row.id, row]));
  const selected = new Set(selection.all ? [] : selection.ids);
  const excluded = new Set(selection.excludedIds);
  const inherited = new Set<string>();
  let invalid = 0;
  if (selection.all) {
    for (const item of items) {
      if (!excluded.has(item.id) && streamable(item)) selected.add(item.id);
    }
  } else {
    const groups = new Map(lists.map((list) => [list.id, list]));
    for (const id of selection.playlistIds) {
      const list = groups.get(id);
      if (!list) invalid++;
      else
        for (const key of list.itemIds) {
          inherited.add(key);
          if (!excluded.has(key)) selected.add(key);
        }
    }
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
  return {
    ids: [...selected],
    inherited,
    bytes,
    unknown,
    invalid,
    pages,
    files
  };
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
  if (
    !currentId ||
    currentId.startsWith('preview-') ||
    !Number.isFinite(progressSec)
  )
    return null;
  const start = queue.indexOf(currentId);
  const ids = [...new Set([currentId, ...queue.slice(start + 1)])].filter(
    (id) => !id.startsWith('preview-')
  );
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
