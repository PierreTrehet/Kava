import { safeMetadata } from './shareableText.ts';
import { z } from 'zod';
import type { AllDetails } from './curation.ts';
import type { DeskPreferences } from '../store/deskStore.ts';
import type { Bookmark } from '../store/playbackPositions.ts';
import type { Playlist } from '../store/playlistStore.ts';

const identifier = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_.-]{0,180}$/i)
  .refine(
    (v) => !['constructor', 'prototype', '__proto__'].includes(v.toLowerCase())
  );
const ids = z
  .array(identifier)
  .max(100000)
  .transform((a) => [...new Set(a)]);
const order = z.number().int().nonnegative().max(99999);
const when = z.number().nonnegative().max(8640000000000000);
const color = z.string().regex(/^#[\da-f]{6}$/i);
const scrub = (value: string) => safeMetadata(value);
const label = z.string().max(512).transform(scrub);
const labels = z.array(label).max(128);
const nonEmpty = label.refine((v) => !!v);
const detail = z.object({
  title: label.nullish(),
  artist: label.nullish(),
  album: label.nullish(),
  track: order.nullish(),
  disc: order.nullish(),
  contributors: labels.optional(),
  tags: labels.optional(),
  hideSource: z.boolean().optional()
});
const rule = z.object({
  q: label.optional(),
  tags: labels.optional(),
  kind: z.enum(['all', 'audio', 'video']).optional(),
  minutes: z.number().nonnegative().max(1e7).optional(),
  favorite: z.boolean().optional(),
  similar: z.boolean().optional(),
  status: z.enum(['all', 'started', 'done', 'new']).optional(),
  unlisted: z.boolean().optional(),
  location: z.enum(['all', 'local', 'link', 'missing']).optional(),
  artist: label.optional(),
  album: label.optional(),
  folderId: z
    .union([identifier, z.literal('__none'), z.literal('')])
    .optional(),
  playlistId: z.union([identifier, z.literal('')]).optional(),
  source: label.optional(),
  format: label.optional()
});
const archive = z
  .object({
    format: z.literal('kava-library'),
    version: z.literal(1),
    createdAt: when,
    media: z
      .array(
        z.object({
          id: identifier,
          sha256: z
            .string()
            .regex(/^[\da-f]{64}$/)
            .optional()
        })
      )
      .max(100000),
    playlists: z
      .array(z.object({ id: identifier, name: nonEmpty, itemIds: ids }))
      .max(10000),
    favorites: ids,
    pins: ids,
    hidden: ids,
    done: ids,
    details: z.record(identifier, detail),
    positions: z
      .array(
        z
          .object({
            id: identifier,
            position: z.number().positive(),
            duration: z.number().positive(),
            updatedAt: when.optional()
          })
          .refine((r) => r.position < r.duration)
      )
      .max(200),
    marks: z
      .array(
        z
          .object({
            id: identifier,
            mediaId: identifier,
            time: z.number().nonnegative().max(1e9),
            end: z.number().positive().max(1e9).optional(),
            text: z.string().max(8000).transform(scrub),
            color: color.optional()
          })
          .refine((m) => m.end === undefined || m.end > m.time)
      )
      .max(50000),
    views: z
      .array(z.object({ id: identifier, name: nonEmpty, rule }))
      .max(5000),
    universes: z
      .array(
        z.object({
          id: identifier,
          title: nonEmpty,
          description: label,
          color,
          cover: identifier.optional(),
          playlists: ids
        })
      )
      .max(5000)
  })
  .superRefine((value, ctx) => {
    const unique = (a: { id: string }[]) =>
      a.length === new Set(a.map((r) => r.id)).size;
    const media = new Set(value.media.map((m) => m.id)),
      lists = new Set(value.playlists.map((l) => l.id));
    const references = [
      ...value.favorites,
      ...value.hidden,
      ...value.done,
      ...Object.keys(value.details),
      ...value.positions.map((v) => v.id),
      ...value.marks.map((m) => m.mediaId),
      ...value.universes.flatMap((g) => (g.cover ? [g.cover] : []))
    ];
    if (
      ![
        value.media,
        value.playlists,
        value.marks,
        value.views,
        value.universes,
        value.positions
      ].every(unique) ||
      references.some((k) => !media.has(k)) ||
      value.playlists.some((p) => p.itemIds.some((k) => !media.has(k))) ||
      value.pins.some((k) => !lists.has(k)) ||
      value.universes.some((g) => g.playlists.some((k) => !lists.has(k)))
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'Références invalides ou dupliquées.'
      });
    }
  });

export type LibraryBackup = z.output<typeof archive>;
type BackupInput = Pick<
  DeskPreferences,
  'views' | 'universes' | 'marks' | 'done' | 'hidden'
> & {
  items: { id: string }[];
  lists: Playlist[];
  favorites: string[];
  positions: Bookmark[];
  pins: string[];
  details: AllDetails;
  hashes?: Record<string, string>;
};
export function makeBackup(source: BackupInput): LibraryBackup {
  const media = source.items.map(({ id }) => ({
    id,
    sha256: source.hashes?.[id]
  }));
  const present = new Set(media.map((r) => r.id)),
    linked = new Set(source.lists.map((l) => l.id));
  const keep = (keys: string[]) => keys.filter((k) => present.has(k));
  const payload = archive.safeParse({
    format: 'kava-library',
    version: 1,
    createdAt: Date.now(),
    media,
    playlists: source.lists.map((l) => ({
      id: l.id,
      name: l.name,
      itemIds: keep(l.itemIds)
    })),
    favorites: keep(source.favorites),
    hidden: keep(source.hidden),
    done: keep(source.done),
    pins: source.pins.filter((k) => linked.has(k)),
    views: source.views,
    marks: source.marks.filter((r) => present.has(r.mediaId)),
    positions: source.positions.filter((r) => present.has(r.id)),
    universes: source.universes.map((g) => ({
      ...g,
      cover: g.cover && present.has(g.cover) ? g.cover : undefined,
      playlists: g.playlists.filter((k) => linked.has(k))
    })),
    details: Object.fromEntries(
      Object.entries(source.details).filter(([id]) => present.has(id))
    )
  });
  if (!payload.success)
    throw new Error(
      'Certaines références sont invalides ou trop longues. Vérifiez la bibliothèque et ses sélections avant l’export.'
    );
  return payload.data;
}
export function parseBackup(text: string): LibraryBackup {
  if (text.length > 16 * 1024 * 1024)
    throw new Error('Cette sauvegarde dépasse 16 Mio.');
  try {
    return archive.parse(JSON.parse(text.replace(/^\ufeff/, '')));
  } catch {
    throw new Error(
      'Sauvegarde Kava invalide ou version non reconnue. Aucune modification.'
    );
  }
}

export function importPlan(
  source: LibraryBackup,
  items: { id: string; missing?: boolean }[],
  hashes: Record<string, string> = {}
) {
  const byHash = new Map<string, string | null>();
  const present = new Map<string, string | undefined>();
  for (const { id, missing } of items) {
    const hash = missing ? undefined : hashes[id];
    present.set(id, hash);
    if (hash) byHash.set(hash, byHash.has(hash) ? null : id);
  }
  const mapped = new Map<string, string>(),
    unresolved: string[] = [];
  const used = new Set<string>();
  // Archives without a digest (including links) use the original ID. When an
  // archive names a digest, only a readable, verified copy can reserve that ID.
  for (const { id, sha256 } of source.media) {
    if (present.has(id) && (!sha256 || sha256 === present.get(id))) {
      mapped.set(id, id);
      used.add(id);
    }
  }
  for (const { id, sha256 } of source.media) {
    if (mapped.has(id)) continue;
    const found = sha256 && byHash.get(sha256);
    if (found && !used.has(found)) {
      mapped.set(id, found);
      used.add(found);
    } else unresolved.push(id);
  }
  const refs = (ids: string[]) =>
    ids.flatMap((id) => (mapped.has(id) ? [mapped.get(id)!] : []));
  const backup: LibraryBackup = {
    ...source,
    media: source.media
      .filter((m) => mapped.has(m.id))
      .map((m) => ({ ...m, id: mapped.get(m.id)! })),
    favorites: refs(source.favorites),
    done: refs(source.done),
    hidden: refs(source.hidden),
    playlists: source.playlists.map((l) => ({
      ...l,
      itemIds: refs(l.itemIds)
    })),
    positions: source.positions
      .filter((p) => mapped.has(p.id))
      .map((p) => ({ ...p, id: mapped.get(p.id)! })),
    marks: source.marks
      .filter((m) => mapped.has(m.mediaId))
      .map((m) => ({ ...m, mediaId: mapped.get(m.mediaId)! })),
    universes: source.universes.map((g) => ({
      ...g,
      cover: g.cover ? mapped.get(g.cover) : undefined
    })),
    details: Object.fromEntries(
      Object.entries(source.details)
        .filter(([id]) => mapped.has(id))
        .map(([id, value]) => [mapped.get(id)!, value])
    )
  };
  return { backup, unresolved, matched: used.size };
}

const keyed = <T extends { id: string }>(
  current: T[],
  more: T[],
  combine?: (existing: T, incoming: T) => T
) => {
  const rows = new Map(current.map((item) => [item.id, item]));
  for (const item of more) {
    const live = rows.get(item.id);
    rows.set(item.id, live && combine ? combine(live, item) : item);
  }
  return [...rows.values()];
};
const appended = (a: string[], b: string[]) => [...new Set([...a, ...b])];

// Sanitizing protects a file leaving the device. Never round-trip the local
// store through an export or turn a redaction token back into the user's text.
const restoredLabel = (live: string | undefined, incoming: string) =>
  live !== undefined &&
  (incoming === 'Contenu masqué' || incoming === scrub(live))
    ? live
    : incoming;
type LocalSettings = Pick<
  LibraryBackup,
  'pins' | 'marks' | 'views' | 'universes' | 'positions' | 'hidden' | 'done'
>;
export function restoreSettings(
  local: LocalSettings,
  incoming: LibraryBackup
): LocalSettings {
  const positions = new Map(local.positions.map((p) => [p.id, p]));
  for (const r of incoming.positions)
    if (
      !positions.has(r.id) ||
      (positions.get(r.id)?.updatedAt ?? 0) < (r.updatedAt ?? 0)
    )
      positions.set(r.id, r);
  const sorted = [...positions.values()]
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    .slice(0, 200);
  const restored = new Map(
    incoming.universes.flatMap((g) =>
      g.playlists.map((id) => [id, g.id] as const)
    )
  );
  const groups = keyed(local.universes, incoming.universes, (live, g) => ({
    ...g,
    title: restoredLabel(live.title, g.title),
    description: restoredLabel(live.description, g.description),
    cover: g.cover ?? live.cover,
    playlists: appended(g.playlists, live.playlists)
  }));
  const universes = groups.map((g) => ({
    ...g,
    playlists: g.playlists.filter(
      (id) => !restored.has(id) || restored.get(id) === g.id
    )
  }));
  const views = keyed(local.views, incoming.views, (live, view) => {
    const rule = { ...view.rule };
    for (const key of ['q', 'source', 'artist', 'album', 'format'] as const) {
      if (rule[key] !== undefined)
        rule[key] = restoredLabel(live.rule[key], rule[key]);
    }
    if (rule.tags?.includes('Contenu masqué') && live.rule.tags)
      rule.tags = live.rule.tags;
    return { ...view, name: restoredLabel(live.name, view.name), rule };
  });
  const marks = keyed(local.marks, incoming.marks, (live, mark) => ({
    ...mark,
    text:
      live.mediaId === mark.mediaId
        ? restoredLabel(live.text, mark.text)
        : mark.text
  }));
  return {
    pins: appended(local.pins, incoming.pins),
    hidden: appended(local.hidden, incoming.hidden),
    done: appended(local.done, incoming.done),
    views,
    marks,
    universes,
    positions: sorted
  };
}

export function combineBackup(
  local: LibraryBackup,
  incoming: LibraryBackup
): LibraryBackup {
  const existing = new Map(local.playlists.map((l) => [l.id, l]));
  const playlists = incoming.playlists.map((l) => {
    const current = existing.get(l.id);
    return current
      ? { ...current, itemIds: appended(l.itemIds, current.itemIds) }
      : l;
  });
  return {
    ...local,
    ...restoreSettings(local, incoming),
    media: keyed(local.media, incoming.media),
    playlists: keyed(local.playlists, playlists),
    favorites: appended(local.favorites, incoming.favorites),
    details: { ...incoming.details, ...local.details }
  };
}
