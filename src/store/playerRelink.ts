import type { LibraryEntry } from './libraryStore.ts';
import { usePlayerStore } from './playerStore.ts';

// If the queue advances during a native relink, wait until we know which ID
// points to the file. A failed native edit leaves the old candidate playable.
const pending = new Map<string, Promise<LibraryEntry | undefined>>();
export const pendingRelink = (id: string) => pending.get(id);

function relinkOrder(ids: string[], candidate: string, retained: string) {
  if (!ids.includes(candidate)) return ids;
  return [...new Set(ids.map((id) => (id === candidate ? retained : id)))];
}

let playbackRequest = 0;
export function deferDuringRelink(
  entry: LibraryEntry,
  queue: string[],
  start: (item: LibraryEntry, ids: string[]) => void | Promise<void>
) {
  const request = ++playbackRequest;
  const writing = pendingRelink(entry.id);
  if (!writing) return;
  const initial = usePlayerStore.getState().queue;
  const useLiveOrder =
    initial.includes(entry.id) &&
    (initial === queue ||
      (initial.length === queue.length &&
        queue.every((id, i) => initial[i] === id)));
  return writing.then((linked) => {
    if (request !== playbackRequest) return;
    if (useLiveOrder) {
      const current = usePlayerStore.getState().queue;
      const file = linked ?? entry;
      if (!current.includes(file.id)) return;
      return start(file, current);
    }
    const ids = linked ? relinkOrder(queue, entry.id, linked.id) : queue;
    return start(linked ?? entry, ids);
  });
}

export async function relinkPlayer(
  candidate: string,
  retained: string,
  apply: () => Promise<LibraryEntry>
) {
  const current = usePlayerStore.getState();
  if (
    pending.has(candidate) ||
    (current.engine !== 'none' &&
      current.status !== 'idle' &&
      (current.currentId === candidate || current.currentId === retained))
  )
    return false;
  const work = Promise.resolve().then(apply);
  pending.set(
    candidate,
    work.catch(() => undefined)
  );
  try {
    await work;
    replaceQueueId(candidate, retained);
    return true;
  } finally {
    pending.delete(candidate);
  }
}

// Read both orders at commit time. Replacing the queue through load() or
// replaceQueue() would shuffle it again and lose a manual rearrangement.
export function replaceQueueId(candidate: string, retained: string) {
  usePlayerStore.setState((state) => {
    const queue = relinkOrder(state.queue, candidate, retained);
    const originalOrder =
      state.originalOrder &&
      relinkOrder(state.originalOrder, candidate, retained);
    const currentId =
      state.currentId === candidate ? retained : state.currentId;
    if (
      state.queue === queue &&
      state.originalOrder === originalOrder &&
      state.currentId === currentId
    )
      return state;
    return { currentId, queue, originalOrder };
  });
}
