import type { SearchCursor } from './libraryNavigation';
import { usePlaybackPositions } from './playbackPositions';
import { create } from 'zustand';
import type { Rule, ListEntry } from '@/lib/curation';
import type { Session, Marker, Completion } from '@/lib/listening';
import { checkpoints, markTransition, snapshotOf } from '@/lib/listening';
import { useLibraryStore, type LibraryEntry } from './libraryStore';
import { usePlayerStore } from './playerStore';

export type Landing = 'downloads' | 'library' | 'resume';
export type SmartList = { id: string; name: string; rule: Rule };
export type Universe = {
  id: string;
  title: string;
  description: string;
  cover?: string;
  color: string;
  playlists: string[];
};
export type PendingList = {
  id: string;
  name: string;
  rows: ListEntry[];
  playlistId?: string;
  directory?: string;
};
export type DeskTab =
  | 'Reprendre'
  | 'Rechercher'
  | 'Artistes et albums'
  | 'Mes sélections'
  | 'Playlists'
  | 'Mes fichiers'
  | 'Sauvegardes';
export type DeskRequest = {
  tab: DeskTab;
  id?: string;
  rule?: Rule;
  queue?: boolean;
  query?: string;
  mode?: string;
  results?: SearchCursor;
};
export type DeskPreferences = {
  landing: Landing;
  record: boolean;
  history: { id: string; when: number }[];
  hidden: string[];
  done: string[];
  marks: Marker[];
  views: SmartList[];
  universes: Universe[];
  pending: PendingList[];
  session?: Session;
};
type DeskState = DeskPreferences & {
  discreet: boolean;
  privateId?: string;
  request?: DeskRequest;
  set: (patch: Partial<DeskPreferences>) => void;
  privacy: (enabled: boolean) => void;
  show: (request?: DeskRequest) => void;
  dismissSession: () => void;
  mark: (id: string, action: Completion) => void;
};
const settings = 'kava.desk.v1',
  sessionKey = 'kava.session.v1';
const initial: DeskPreferences = {
  landing: 'downloads',
  record: false,
  history: [],
  hidden: [],
  done: [],
  marks: [],
  views: [],
  universes: [],
  pending: []
};
function read(): DeskPreferences {
  let data = { ...initial };
  try {
    const value = JSON.parse(localStorage.getItem(settings) || '{}');
    data = { ...data, ...value };
    const session = JSON.parse(localStorage.getItem(sessionKey) || 'null');
    if (Array.isArray(session?.queue) && typeof session.currentId === 'string')
      data.session = session;
  } catch {
    return initial;
  }
  return data;
}
export const useDesk = create<DeskState>((set, get) => ({
  ...read(),
  discreet: false,
  show: (request) => set({ request }),
  privacy: (enabled) => {
    const current = usePlayerStore.getState().currentId;
    if (current) usePlayerStore.setState({ privateQueue: true });
    set({ discreet: enabled, privateId: current ?? undefined });
  },
  dismissSession: () => {
    const id = usePlayerStore.getState().currentId;
    get().set({ session: undefined });
    if (id) checkpoints.hold(id, 'dismiss');
  },
  mark: (id, action) => {
    const { done, hidden, clear } = markTransition(get(), id, action);
    const session = get().session;
    const reset =
      session?.currentId === id && clear
        ? {
            session:
              action === 'done' ? undefined : { ...session, progressSec: 0 }
          }
        : {};
    get().set({ done, hidden, ...reset });
    if (clear) {
      if (
        usePlayerStore.getState().currentId === id &&
        (action === 'reset' || action === 'done')
      )
        checkpoints.hold(id, action);
      usePlaybackPositions.getState().remove([id]);
    }
  },
  set: (patch) => {
    const next = { ...get(), ...patch };
    if ('session' in patch) {
      if (patch.session)
        localStorage.setItem(sessionKey, JSON.stringify(patch.session));
      else localStorage.removeItem(sessionKey);
    }
    if (Object.keys(patch).some((key) => key !== 'session')) {
      const saved = Object.fromEntries(
        Object.keys(initial).map((k) => [k, next[k as keyof DeskPreferences]])
      );
      localStorage.setItem(settings, JSON.stringify(saved));
    }
    set(patch);
  }
}));
export const showDesk = (
  tab: DeskTab,
  options: Omit<DeskRequest, 'tab'> = {}
) => useDesk.getState().show({ tab, ...options });
export const isDiscreet = (id?: string) => {
  const s = useDesk.getState();
  return (
    s.discreet ||
    (!!id && id === s.privateId) ||
    id?.startsWith('preview-') === true
  );
};
export function finished(id: string) {
  if (!isDiscreet(id))
    try {
      useDesk.getState().mark(id, 'done');
    } catch {
      /* Preserve playback when storage is full. */
    }
}

export function trackListening() {
  let previous: LibraryEntry[] | undefined;
  let known = new Set<string>();
  let last = 0,
    logged = '';
  const checkpoint = () => {
    const player = usePlayerStore.getState();
    const { items, hydrated } = useLibraryStore.getState();
    if (
      !hydrated ||
      player.privateQueue ||
      !player.currentId ||
      player.status === 'loading' ||
      player.status === 'idle' ||
      isDiscreet(player.currentId)
    )
      return;
    if (!checkpoints.session(player.currentId)) return;
    if (items !== previous) {
      previous = items;
      known = new Set(items.map((e) => e.id));
    }
    const session = snapshotOf(player, known);
    if (session)
      try {
        useDesk.getState().set({ session });
      } catch {
        /* The last good session is still on disk. */
      }
  };
  const unsubscribe = usePlayerStore.subscribe((p, old) => {
    checkpoints.observe(p, old);
    const desk = useDesk.getState();
    const privateId = p.privateQueue ? (p.currentId ?? undefined) : undefined;
    if (desk.privateId !== privateId) useDesk.setState({ privateId });
    if (p.currentId !== old.currentId) {
      logged = '';
      last = 0;
    }
    if (
      p.privateQueue ||
      !p.currentId ||
      isDiscreet(p.currentId) ||
      !checkpoints.session(p.currentId)
    )
      return;
    if (
      p.status === 'playing' &&
      logged !== p.currentId &&
      p.progressSec >= 2
    ) {
      logged = p.currentId;
      if (desk.done.includes(p.currentId)) {
        try {
          desk.set({ done: desk.done.filter((id) => id !== p.currentId) });
        } catch {
          /* Preserve playback. */
        }
      }
      if (desk.record) {
        try {
          desk.set({
            history: [
              { id: p.currentId, when: Date.now() },
              ...desk.history
            ].slice(0, 500)
          });
        } catch {
          /* Local history is optional. */
        }
      }
    }
    if (
      (p.status === 'playing' &&
        (Date.now() - last > 10000 ||
          p.queue !== old.queue ||
          p.shuffle !== old.shuffle ||
          p.repeat !== old.repeat)) ||
      (p.status === 'paused' &&
        (old.status !== 'paused' ||
          p.progressSec !== old.progressSec ||
          p.queue !== old.queue ||
          p.repeat !== old.repeat ||
          p.shuffle !== old.shuffle))
    ) {
      checkpoint();
      last = Date.now();
    }
  });
  const hidden = () => {
    if (document.hidden) checkpoint();
  };
  document.addEventListener('visibilitychange', hidden);
  window.addEventListener('pagehide', checkpoint);
  return () => {
    checkpoint();
    unsubscribe();
    window.removeEventListener('pagehide', checkpoint);
    document.removeEventListener('visibilitychange', hidden);
  };
}
