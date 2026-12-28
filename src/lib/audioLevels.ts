import {
  levelAdjustment,
  mixPolicy,
  type Category,
  type GainMode,
  type Loudness,
  type Loop,
  type Mixing,
  type ReplayGain,
  type Sleep
} from './playbackTools.ts';
import type { LibraryEntry } from '../store/libraryStore.ts';

export type LevelPreferences = Mixing & { mode: GainMode };
export type LevelSample = Loudness & { duration: number };
type QueueOrder = { queue: string[]; currentId: string | null; repeat: string };
export type Join = {
  current: LibraryEntry;
  next?: LibraryEntry;
  queue: QueueOrder;
  here: Category;
  there: Category;
  prefs: LevelPreferences;
  loop?: Loop;
  timer?: Sleep;
  discreet?: boolean;
  albumA?: string;
  albumB?: string;
};

export function parseLevelPreferences(
  prefs?: Partial<LevelPreferences>
): LevelPreferences {
  const mode = prefs?.mode;
  return {
    mode: mode === 'album' || mode === 'track' ? mode : 'off',
    enabled: prefs?.enabled === true,
    fade: Number.isFinite(prefs?.fade)
      ? Math.min(12, Math.max(0, prefs!.fade!))
      : 0
  };
}

export const revisionOf = (entry: LibraryEntry) =>
  JSON.stringify([entry.id, entry.path, entry.sizeBytes, entry.createdAt]);

export type Measurement = LevelSample & { revision: string; album?: string };

export function syncSamples(
  samples: Map<string, Measurement>,
  library: ReadonlyMap<string, LibraryEntry>,
  albumOf: (entry: LibraryEntry) => string | undefined
) {
  let changed: Map<string, Measurement> | undefined;
  for (const [id, sample] of samples) {
    const entry = library.get(id);
    if (!entry || entry.missing || sample.revision !== revisionOf(entry)) {
      (changed ??= new Map(samples)).delete(id);
      continue;
    }
    const album = albumOf(entry);
    if (sample.album !== album)
      (changed ??= new Map(samples)).set(id, { ...sample, album });
  }
  return changed ?? samples;
}

export function albumKey(tags: {
  album?: string | null;
  artist?: string | null;
}) {
  const name = tags.album?.normalize().trim().toLowerCase();
  return name
    ? JSON.stringify([
        name,
        tags.artist?.normalize().trim().toLowerCase() || ''
      ])
    : undefined;
}

// Each correction is target dB minus mean dB. Aggregate energy, not decibels.
export function albumLevel(samples: LevelSample[]): Loudness | undefined {
  let total = 0;
  let energy = 0;
  let peak = 0;
  for (const sample of samples) {
    if (
      !Number.isFinite(sample.gain) ||
      !Number.isFinite(sample.peak) ||
      sample.peak <= 0
    )
      continue;
    const duration =
      Number.isFinite(sample.duration) && sample.duration > 0
        ? sample.duration
        : 1;
    energy += 10 ** (-sample.gain / 10) * duration;
    peak = Math.max(peak, sample.peak);
    total += duration;
  }
  return total && energy > 0
    ? { gain: -10 * Math.log10(energy / total), peak }
    : undefined;
}

export function levelInfo(
  mode: GainMode,
  tags: ReplayGain = {},
  track?: Loudness,
  album?: Loudness
) {
  const grouped = mode === 'album' && (Number.isFinite(tags.album) || !!album);
  const source = grouped ? tags.album : tags.track;
  const measured = grouped ? album : track;
  const db = levelAdjustment(
    mode === 'off' ? mode : grouped ? 'album' : 'track',
    tags,
    measured
  );
  return {
    db,
    grouped,
    source: Number.isFinite(source)
      ? 'ReplayGain'
      : measured
        ? 'measurement'
        : undefined
  };
}

export function followingId({ queue, currentId, repeat }: QueueOrder) {
  if (!currentId || repeat === 'one') return;
  const index = queue.indexOf(currentId);
  if (index < 0) return;
  return queue[index + 1] ?? (repeat === 'all' ? queue[0] : undefined);
}

export function nextMusic(options: Join) {
  const {
    current,
    next,
    queue,
    here,
    there,
    prefs,
    loop,
    timer,
    discreet,
    albumA,
    albumB
  } = options;
  if (
    discreet ||
    loop ||
    timer?.kind === 'title' ||
    timer?.kind === 'chapter' ||
    current.preview ||
    next?.preview ||
    !next ||
    current.id !== queue.currentId ||
    next.id !== followingId(queue)
  )
    return;
  return mixPolicy(
    current,
    next,
    here,
    there,
    prefs,
    !!albumA && albumA === albumB
  );
}

export function fadeEnvelope(
  at: number,
  duration: number,
  incoming: number,
  outgoing: number
) {
  if (!Number.isFinite(duration) || !Number.isFinite(at) || duration <= 0)
    return 1;
  return Math.max(
    0,
    Math.min(
      1,
      incoming > 0 ? at / Math.min(incoming, duration / 3) : 1,
      outgoing > 0 ? (duration - at) / Math.min(outgoing, duration / 3) : 1
    )
  );
}

// HTMLMediaElement volume cannot exceed unity. Keep the user's slider independent.
export function effectiveVolume(user: number, db: number, envelope = 1) {
  return Math.min(1, Math.max(0, user * 10 ** (db / 20))) * envelope;
}

const samePath = (a: string, b: string) =>
  a.replaceAll('\\', '/').toLowerCase() ===
  b.replaceAll('\\', '/').toLowerCase();

export function handoff(
  options: Join,
  snapshot: { path: string; joined?: { from: string; id: string } }
) {
  const { joined } = snapshot;
  if (!joined || joined.from !== options.queue.currentId) return 'ignore';
  return options.next?.id === joined.id &&
    samePath(options.next.path, snapshot.path) &&
    nextMusic(options) !== undefined
    ? 'accept'
    : 'discard';
}
