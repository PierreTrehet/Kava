import { invoke, isTauri } from '@tauri-apps/api/core';
import type { PlayerSnapshot } from '@/pages/Library/player-ipc';
import { isDiscreet } from '@/store/deskStore';
import { useLevels, albumOf, levelFor } from '@/store/levelStore';
import type { LibraryEntry } from '@/store/libraryStore';
import { categoryFor, metadataFor, useListening } from '@/store/listeningStore';
import { useOrganizer } from '@/store/organizerStore';
import { usePlayerStore } from '@/store/playerStore';
import { followingId, handoff, nextMusic, type Join } from './audioLevels';

export type QueueIndex = ReadonlyMap<string, LibraryEntry>;
const local = (e: LibraryEntry) => !!e.path && !e.preview && !e.missing;
const enabled = () => {
  const { prefs } = useLevels.getState();
  return prefs.enabled || prefs.mode !== 'off';
};

export function planFor(current: LibraryEntry, index: QueueIndex): Join {
  const queue = usePlayerStore.getState();
  const { loop, timer } = useListening.getState();
  const { prefs } = useLevels.getState();
  const id = followingId(queue);
  const next = id ? index.get(id) : undefined;
  return {
    current,
    next,
    queue,
    loop,
    timer,
    prefs,
    here: categoryFor(current),
    there: next ? categoryFor(next) : 'music',
    albumA: albumOf(current),
    albumB: next && albumOf(next),
    discreet: isDiscreet(current.id) || isDiscreet(next?.id)
  };
}

export function closeToJoin() {
  const player = usePlayerStore.getState();
  return (
    useLevels.getState().prefs.enabled &&
    player.durationSec > 0 &&
    player.durationSec - player.progressSec < 4
  );
}

export function nativeHandoff(snapshot: PlayerSnapshot, index: QueueIndex) {
  const { currentId } = usePlayerStore.getState();
  if (!snapshot.joined || snapshot.joined.from !== currentId) return 'ignore';
  const current = index.get(currentId);
  return current ? handoff(planFor(current, index), snapshot) : 'discard';
}

export async function inspectLevels(entry: LibraryEntry, next?: LibraryEntry) {
  if (!enabled()) return;
  const { prefs } = useLevels.getState();
  const files = [entry, next].filter(
    (e): e is LibraryEntry => !!e && local(e) && !isDiscreet(e.id)
  );
  if (!files.length) return;
  const work: Promise<unknown>[] =
    prefs.mode !== 'off' ? files.map(metadataFor) : [];
  if (prefs.mode === 'album' || prefs.enabled) {
    work.push(useOrganizer.getState().loadTags(files.map((f) => f.id)));
  }
  await Promise.allSettled(work);
}

export function setNativePlan(current: LibraryEntry, index?: QueueIndex) {
  if (!isTauri() || !local(current)) return Promise.resolve(false);
  const options = index && planFor(current, index);
  const fade = options && nextMusic(options);
  const upcoming = options?.next;
  const next =
    fade !== undefined && upcoming
      ? {
          id: upcoming.id,
          path: upcoming.path,
          db: levelFor(upcoming).db,
          fade
        }
      : undefined;
  const plan = {
    id: current.id,
    path: current.path,
    db: levelFor(current).db,
    continuous:
      !!options &&
      options.prefs.enabled &&
      !options.discreet &&
      !options.loop &&
      options.here === 'music' &&
      options.timer?.kind !== 'chapter' &&
      options.timer?.kind !== 'title',
    next
  };
  return invoke<boolean>('player_mix', { plan });
}

export async function initialLevel(entry: LibraryEntry) {
  if (!isTauri() || !local(entry) || useLevels.getState().prefs.mode === 'off')
    return 0;
  // A slow metadata reader should never hold up playback. Later results are applied by the player.
  await Promise.race([
    inspectLevels(entry),
    new Promise((resolve) => setTimeout(resolve, 280))
  ]);
  return levelFor(entry).db;
}

export async function unqueueNative(ids: Set<string>) {
  if (isTauri()) await invoke('player_unqueue', { ids: [...ids] });
}
