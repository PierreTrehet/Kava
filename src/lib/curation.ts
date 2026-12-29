import { containsPrivateText, safeMetadata } from './shareableText.ts';
import { sourceOf } from './sourceLabels.ts';
import { stablePage, isRemote } from './hybrid.ts';
import { searchText } from './mediaFormat.ts';
import type { LibraryEntry as Entry } from '../store/libraryStore.ts';

export type Details = {
  title?: string | null;
  artist?: string | null;
  album?: string | null;
  notes?: string | null;
  artwork?: string | null;
  contributors?: string[];
  tags?: string[];
  updatedAt?: string;
  disc?: number | null;
  track?: number | null;
  hideSource?: boolean;
};
export type AllDetails = Record<string, Details>;
export type EditFields = Partial<
  Record<
    | 'title'
    | 'artist'
    | 'album'
    | 'disc'
    | 'track'
    | 'notes'
    | 'artwork'
    | 'contributors'
    | 'tags',
    string
  >
>;

export function parseLabels(raw: string) {
  const seen = new Set<string>();
  return raw
    .split(/[,;\n]/)
    .map((v) => v.trim())
    .filter((v) => {
      const key = v.toLowerCase();
      if (!v || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

export function renameTag(tags: string[], old: string, name: string) {
  return parseLabels(
    tags
      .map((tag) => (tag.toLowerCase() === old.toLowerCase() ? name : tag))
      .join(',')
  );
}

export type RuleTagChange = { id: string; before: string[]; after: string[] };
type WithRule = { id: string; rule: Rule };
export const sameTags = (a: string[] = [], b: string[] = []) =>
  a.length === b.length && a.every((tag, i) => tag === b[i]);

export function planRuleTags(
  views: WithRule[],
  from: string,
  to: string
): RuleTagChange[] {
  return views.flatMap(({ id, rule }) => {
    const before = rule.tags ?? [];
    if (!before.some((tag) => tag.toLowerCase() === from.toLowerCase()))
      return [];
    return [{ id, before, after: renameTag(before, from, to) }];
  });
}

// Restore the exact tag set for each affected rule, including tag merges
// and deletions. Preserve other fields and any subsequent manual edits.
export function updateRuleTags<T extends WithRule>(
  views: T[],
  plan: RuleTagChange[],
  undo = false
): T[] {
  const changes = new Map(plan.map((entry) => [entry.id, entry]));
  return views.map((view) => {
    const match = changes.get(view.id);
    if (!match || !sameTags(view.rule.tags, undo ? match.after : match.before))
      return view;
    return {
      ...view,
      rule: { ...view.rule, tags: undo ? match.before : match.after }
    };
  });
}

export function editDetails(
  previous: Details = {},
  fields: EditFields,
  addLabels = false,
  reset = false
): Details {
  const updated = { ...previous };
  for (const key of ['title', 'artist', 'album', 'notes', 'artwork'] as const) {
    if (reset && key !== 'notes') delete updated[key];
    else if (key in fields) updated[key] = fields[key]?.trim() || null;
  }
  for (const key of ['disc', 'track'] as const) {
    if (reset) delete updated[key];
    else if (key in fields)
      updated[key] =
        Math.min(99999, Math.max(0, Math.trunc(Number(fields[key]) || 0))) ||
        null;
  }
  for (const key of ['tags', 'contributors'] as const) {
    if (reset && key === 'contributors') delete updated[key];
    else if (key in fields)
      updated[key] = parseLabels(
        [
          ...(addLabels && key === 'tags' ? (previous.tags ?? []) : []),
          fields[key] ?? ''
        ].join(',')
      );
  }
  return updated;
}

export function compareVersion(
  a: Entry,
  b: Entry,
  hashA?: string,
  hashB?: string
) {
  if (hashA && hashB && hashA === hashB && a.sizeBytes === b.sizeBytes)
    return 'identical';
  if (
    a.webpageUrl &&
    (a.part ?? 0) === (b.part ?? 0) &&
    stablePage(a.webpageUrl) &&
    stablePage(a.webpageUrl) === stablePage(b.webpageUrl) &&
    (!a.videoId ||
      !b.videoId ||
      a.videoId === a.id ||
      b.videoId === b.id ||
      a.videoId === b.videoId)
  )
    return 'source';
  if (searchText(a.title) && searchText(a.title) === searchText(b.title))
    return 'title';
  return null;
}

export function indexCreators(
  items: Entry[],
  details: AllDetails,
  publishers: Record<string, string> = {}
) {
  const rows = new Map<
    string,
    { name: string; roles: Set<string>; ids: Set<string>; albums: Set<string> }
  >();
  for (const item of items) {
    const d = details[item.id];
    const add = (label: string | null | undefined, role: string) => {
      if (!label?.trim()) return;
      const key = searchText(label);
      let group = rows.get(key);
      if (!group) {
        group = {
          name: label,
          roles: new Set(),
          ids: new Set(),
          albums: new Set()
        };
        rows.set(key, group);
      }
      group.ids.add(item.id);
      group.roles.add(role);
      if (d?.album) group.albums.add(d.album);
    };
    add(
      publishers[item.id] ?? item.uploader,
      item.webpageUrl ? 'Compte' : 'Artiste'
    );
    add(d?.artist, 'Artiste');
    for (const creator of d?.contributors ?? []) add(creator, 'Participation');
  }
  const collator = new Intl.Collator(undefined, {
    numeric: true,
    sensitivity: 'base'
  });
  return [...rows.values()]
    .map((r) => ({
      name: r.name,
      roles: [...r.roles],
      ids: [...r.ids],
      albums: [...r.albums]
    }))
    .sort((a, b) => collator.compare(a.name, b.name));
}
export function orderedTracks(items: Entry[], details: AllDetails) {
  const collator = new Intl.Collator(undefined, {
    numeric: true,
    sensitivity: 'base'
  });
  const number = (e: Entry) =>
    details[e.id]?.track ??
    (Number(/^(?:CD\d+[-. ]+)?(\d{1,4})\b/i.exec(e.title)?.[1]) || Infinity);
  return items.slice().sort((a, b) => {
    const x = details[a.id],
      y = details[b.id];
    return (
      collator.compare(x?.album ?? '', y?.album ?? '') ||
      (x?.disc ?? 1) - (y?.disc ?? 1) ||
      number(a) - number(b) ||
      collator.compare(a.title, b.title)
    );
  });
}

export type Rule = {
  q?: string;
  tags?: string[];
  kind?: 'audio' | 'video' | 'all';
  minutes?: number;
  favorite?: boolean;
  similar?: boolean;
  status?: 'started' | 'new' | 'done' | 'all';
  unlisted?: boolean;
  location?: 'local' | 'link' | 'missing' | 'all';
  artist?: string;
  album?: string;
  folderId?: string;
  playlistId?: string;
  source?: string;
  format?: string;
};
export function formatOf(entry: Entry) {
  if (entry.phoneStream?.webStream) return 'en ligne';
  if (entry.phoneStream) return entry.phoneStream.format.toLowerCase();
  if (entry.missing) return 'indisponible';
  if (!entry.path && entry.savedLink) return 'en ligne';
  return (
    entry.path.split('.').pop()?.toLowerCase() ||
    (entry.kind === 'audio' ? 'mp3' : 'mp4')
  );
}
export type Flags = {
  similar?: boolean;
  done?: boolean;
  started?: boolean;
  listed?: boolean;
  favorite?: boolean;
  lists?: Set<string>;
};
export function matchRule(
  item: Entry,
  d: Details = {},
  r: Rule,
  flags: Flags = {}
) {
  if (
    (r.kind && r.kind !== 'all' && r.kind !== item.kind) ||
    (r.favorite && !flags.favorite) ||
    (r.unlisted && flags.listed)
  )
    return false;
  if (
    (r.status === 'started' && (!flags.started || flags.done)) ||
    (r.status === 'done' && !flags.done) ||
    (r.status === 'new' && (flags.started || flags.done))
  )
    return false;
  if (r.similar && !flags.similar) return false;
  if (
    (r.folderId &&
      (r.folderId === '__none'
        ? !!item.folderId
        : r.folderId !== item.folderId)) ||
    (r.playlistId && !flags.lists?.has(r.playlistId))
  )
    return false;
  if (
    (r.source && r.source !== sourceOf(item)) ||
    (r.format && formatOf(item) !== r.format.toLowerCase())
  )
    return false;
  if (
    (r.location === 'local' && (!item.path || item.missing)) ||
    (r.location === 'link' && !isRemote(item)) ||
    (r.location === 'missing' && !item.missing)
  )
    return false;
  if (r.minutes && (item.durationSec || 0) < r.minutes * 60) return false;
  if (
    r.tags?.some(
      (tag) => !d.tags?.some((v) => v.toLowerCase() === tag.toLowerCase())
    )
  )
    return false;
  if (
    r.artist &&
    ![item.uploader, d.artist, ...(d.contributors ?? [])].some(
      (v) => v && searchText(v) === searchText(r.artist!)
    )
  )
    return false;
  if (r.album && searchText(d.album || '') !== searchText(r.album))
    return false;
  if (!r.q) return true;
  const content = searchText(
    [
      item.title,
      item.uploader,
      item.source,
      item.sourceLabel,
      item.path,
      item.folderName,
      item.playlistName,
      d.album,
      d.artist,
      d.notes,
      ...(d.contributors ?? []),
      ...(d.tags ?? [])
    ].join(' ')
  );
  return searchText(r.q)
    .split(/\s+/)
    .every((v) => content.includes(v));
}

export function reorder<T>(items: T[], from: number, to: number) {
  if (from < 0 || to < 0 || from >= items.length || to >= items.length)
    return items;
  const moved = items.slice();
  moved.splice(to, 0, ...moved.splice(from, 1));
  return moved;
}
export function mergeLists(a: string[], b: string[], alternate = false) {
  const left = new Set(a),
    right = new Set(b);
  const union = new Set<string>();
  if (alternate) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if (i < a.length) union.add(a[i]);
      if (i < b.length) union.add(b[i]);
    }
  } else for (const id of [...a, ...b]) union.add(id);
  return {
    union: [...union],
    common: [...left].filter((id) => right.has(id)),
    first: [...left].filter((id) => !right.has(id)),
    second: [...right].filter((id) => !left.has(id))
  };
}

export function composeForTime(
  input: Entry[],
  seconds: number,
  recent = new Set<string>()
) {
  const eligible = [
    ...new Map(
      input.filter((i) => i.path && !i.missing).map((i) => [i.id, i])
    ).values()
  ];
  const items: Entry[] = [];
  let remaining = Math.max(0, seconds),
    unknown = 0;
  for (const item of eligible.sort(
    (a, b) => Number(recent.has(a.id)) - Number(recent.has(b.id))
  )) {
    const length = Math.ceil(item.durationSec || 0);
    if (length < 1) {
      unknown++;
      continue;
    }
    if (length <= remaining) {
      items.push(item);
      remaining -= length;
    }
  }
  return { items, remaining, unknown };
}

export function offlinePlan(
  selection: (Entry | undefined)[],
  maxBytes = 0,
  maxSeconds = 0
) {
  let bytes = 0,
    seconds = 0,
    absent = 0,
    links = 0,
    unknownBytes = 0,
    unknownTime = 0,
    ready = 0,
    pendingBytes = 0,
    pendingSeconds = 0;
  const seen = new Set<string>();
  for (const item of selection) {
    if (!item) {
      absent++;
      continue;
    }
    const key = item.path
      ? item.path.replace(/\\/g, '/').toLowerCase()
      : item.id;
    if (seen.has(key)) continue;
    seen.add(key);
    if (isRemote(item)) {
      links++;
      if (item.sizeBytes) pendingBytes += item.sizeBytes;
      else unknownBytes++;
      if (item.durationSec) pendingSeconds += item.durationSec;
      else unknownTime++;
      continue;
    } else if (!item.path || item.missing) {
      absent++;
      continue;
    } else ready++;
    if (item.sizeBytes) bytes += item.sizeBytes;
    else unknownBytes++;
    if (item.durationSec) seconds += item.durationSec;
    else unknownTime++;
  }
  return {
    bytes,
    seconds,
    pendingBytes,
    pendingSeconds,
    absent,
    links,
    unknownBytes,
    unknownTime,
    ready,
    overBudget: !!(
      (maxBytes && bytes + pendingBytes > maxBytes) ||
      (maxSeconds && seconds + pendingSeconds > maxSeconds)
    )
  };
}

export function splitPath(raw: string) {
  const parts: string[] = [];
  for (const x of raw.split(/[\\/]+/)) {
    if (!x || x === '.') continue;
    if (x === '..' && parts.length && parts.at(-1) !== '..') parts.pop();
    else parts.push(x);
  }
  return parts;
}
// A local M3U8 necessarily contains paths. Check names separately so the drive
// prefix and folder separators don't cause every Windows path to be rejected.
export function canExportM3u(item: Pick<Entry, 'path' | 'missing'>) {
  const path = item.path;
  if (!path || item.missing || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(path)) return false;
  if (/^(?:[a-z][\w+.-]*:|[\\/]{2})/i.test(path) && !/^[a-z]:[\\/]/i.test(path))
    return false;
  return !path.split(/[\\/]+/).some(containsPrivateText);
}
export function exportM3u(items: Entry[], output: string) {
  const folder = splitPath(output).slice(0, -1);
  const lines = ['#EXTM3U'];
  for (const item of items) {
    if (!canExportM3u(item)) continue;
    const orig = splitPath(item.path);
    let prefix = 0;
    while (
      prefix < Math.min(folder.length, orig.length) &&
      folder[prefix].toLowerCase() === orig[prefix].toLowerCase()
    )
      prefix++;
    const path = prefix
      ? '../'.repeat(folder.length - prefix) + orig.slice(prefix).join('/')
      : item.path;
    lines.push(
      '#EXTINF:' +
        Math.round(item.durationSec || -1) +
        ',' +
        safeMetadata(item.title, ''),
      path.startsWith('#') ? './' + path : path
    );
  }
  return lines.join('\r\n') + '\r\n';
}
export type ListEntry = {
  id?: string;
  label: string;
  reason?: 'network' | 'ambiguous' | 'missing';
};
export function m3uEntries(
  text: string,
  source: string,
  items: Entry[]
): ListEntry[] {
  const lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r\n|\r|\n/g)
    .map((l) => l.trim());
  if (lines.some((x) => /^#EXT-X-/i.test(x)))
    throw new Error(
      'Ce fichier est un manifeste de diffusion HLS. Analysez l’adresse du flux dans Transferts.'
    );
  const byPath = new Map<string, string | null>(),
    byName = new Map<string, string | null>();
  const key = (raw: string) =>
    splitPath(raw).join('/').toLowerCase().normalize('NFC');
  const base = splitPath(source).slice(0, -1).join('/');
  for (const item of items) {
    if (!item.path) continue;
    const path = key(item.path),
      name = path.split('/').at(-1)!;
    if (!item.missing) byPath.set(path, byPath.has(path) ? null : item.id);
    byName.set(name, byName.has(name) || item.missing ? null : item.id);
  }
  return lines
    .filter((x) => x && !x.startsWith('#'))
    .map((label) => {
      if (
        /^(?:[a-z][\w+.-]+:|[\\/]{2})/i.test(label) &&
        !/^[a-z]:[\\/]/i.test(label)
      )
        return { reason: 'network', label: 'Adresse externe ignorée' };
      const raw =
        /^[a-z]:[\\/]/i.test(label) || !base ? label : base + '/' + label;
      const found = byPath.get(key(raw));
      if (found) return { id: found, label };
      const partial = byName.get(key(label).split('/').at(-1)!);
      if (!base && partial && !/[\\/]/.test(label))
        return { id: partial, label };
      return { label, reason: partial === null ? 'ambiguous' : 'missing' };
    });
}
