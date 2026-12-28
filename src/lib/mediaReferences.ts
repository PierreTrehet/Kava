import type { DeskPreferences } from '../store/deskStore.ts';

type References = Pick<
  DeskPreferences,
  'session' | 'history' | 'marks' | 'done' | 'hidden' | 'universes' | 'pending'
>;

// Called after an explicit catalog change, never as a side effect of a scan.
// A missing item can become playable again when its disk returns.
export function reconcileReferences(
  state: References,
  removed: Set<string>,
  target?: string
): References {
  const map = (id: string) => (removed.has(id) ? target : id);
  const ids = (values: string[]) => [
    ...new Set(values.map(map).filter((id): id is string => !!id))
  ];
  const old = state.session;
  let session: References['session'];
  if (old) {
    const queue = ids(old.queue);
    const kept = old.currentId && map(old.currentId);
    if (queue.length)
      session = {
        ...old,
        queue,
        currentId: kept || queue[0],
        progressSec: kept ? old.progressSec : 0,
        durationSec: kept ? old.durationSec : 0,
        originalOrder: old.originalOrder && ids(old.originalOrder)
      };
  }
  return {
    session,
    history: state.history.flatMap((row) => {
      const id = map(row.id);
      return id ? [{ ...row, id }] : [];
    }),
    marks: state.marks.flatMap((row) => {
      const mediaId = map(row.mediaId);
      return mediaId ? [{ ...row, mediaId }] : [];
    }),
    done: ids(state.done),
    hidden: ids(state.hidden),
    universes: state.universes.map((row) =>
      row.cover ? { ...row, cover: map(row.cover) } : row
    ),
    pending: state.pending
      .map((group) => ({
        ...group,
        rows: group.rows.flatMap((row) => {
          if (!row.id) return [row];
          const id = map(row.id);
          return id ? [{ ...row, id }] : [];
        })
      }))
      .filter((group) => group.rows.length > 0)
  };
}

export function mergePreferences<T>(
  values: Record<string, T>,
  removed: Set<string>,
  target?: string
) {
  const kept = Object.fromEntries(
    Object.entries(values).filter(([id]) => !removed.has(id))
  );
  if (target && !Object.hasOwn(kept, target)) {
    for (const id of removed) {
      if (Object.hasOwn(values, id)) {
        kept[target] = values[id];
        break;
      }
    }
  }
  return kept;
}
