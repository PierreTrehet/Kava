import { librarySource } from '@/lib/sourceLabels';
import { startTransition } from 'react';
import { create } from 'zustand';
import { syncLibrary, type LibraryItemDTO } from '@/pages/Library/ipc';

// With a live phone catalogue the bottom bar must start from the same
// filtered results as the selected row, never the entire playback index.
export type LibrarySelection = {
  id: string;
  play?: (entry: LibraryEntry) => void;
};

export type PhoneWebStream = {
  url: string;
  part?: number | null;
  videoId?: string | null;
};

export type LibraryEntry = {
  id: string;
  videoId: string;
  source:
    | 'youtube'
    | 'soundcloud'
    | 'tiktok'
    | 'twitch'
    | 'instagram'
    | 'twitter'
    | 'rss'
    | 'unknown';
  sourceLabel: string;
  kind: 'audio' | 'video';
  title: string;
  uploader: string;
  licenseLabel?: string;
  path: string;
  part?: number;
  savedLink?: boolean;
  /** The native index has checked this saved page for private streaming. */
  streamPage?: boolean;
  missing?: boolean;
  preview?: boolean;
  /** In-memory receiver metadata, never part of a LibraryItemDTO. */
  phoneStream?: {
    peer: string;
    format: string;
    localId?: string | null;
    artwork?: string;
    webStream?: PhoneWebStream;
  };
  artworkPath?: string;
  webpageUrl?: string;
  durationSec?: number;
  sizeBytes?: number;
  createdAt: string;
  playlistId?: string;
  playlistName?: string;
  folderId?: string;
  folderName?: string;
  folderPath?: string;
  folderKind?: 'audio' | 'video' | 'mixed';
};

const RESCAN_THROTTLE_MS = 5 * 60_000;

const toMessage = (input: unknown) => {
  if (input instanceof Error) {
    return input.message;
  }
  if (typeof input === 'string') {
    return input;
  }
  try {
    return JSON.stringify(input);
  } catch {
    return 'Unexpected error';
  }
};

export const mapLibraryItemDtoToEntry = (
  item: LibraryItemDTO
): LibraryEntry => ({
  id: item.id,
  videoId: item.videoId ?? item.id,
  ...librarySource(item.source, item.webpageUrl, item.sourceLabel),
  kind: item.kind,
  title: item.title,
  uploader: item.uploader,
  licenseLabel: item.licenseLabel ?? undefined,
  path: item.path,
  part: item.part ?? undefined,
  savedLink: item.savedLink || undefined,
  streamPage: item.streamPage || undefined,
  missing: item.missing || undefined,
  artworkPath: item.artworkPath ?? undefined,
  webpageUrl: item.webpageUrl ?? undefined,
  durationSec: item.durationSec ?? undefined,
  sizeBytes: item.sizeBytes ?? undefined,
  createdAt: item.createdAt,
  playlistId: item.playlistId ?? undefined,
  playlistName: item.playlistName ?? undefined,
  folderId: item.folderId ?? undefined,
  folderName: item.folderName ?? undefined,
  folderPath: item.folderPath ?? undefined,
  folderKind: item.folderKind ?? undefined
});

const toEntries = (items: LibraryItemDTO[]) =>
  items.map(mapLibraryItemDtoToEntry);

type ApplySnapshotOptions = {
  backgroundRefreshing?: boolean;
  error?: string;
  hydrated?: boolean;
  loading?: boolean;
  lastRescannedAt?: number | null;
  needsRescan?: boolean;
};

type LibraryStore = {
  items: LibraryEntry[];
  hydrated: boolean;
  loading: boolean;
  backgroundRefreshing: boolean;
  needsRescan: boolean;
  error?: string;
  lastRescannedAt: number | null;
  setItems: (entries: LibraryEntry[]) => void;
  applySnapshot: (
    entries: LibraryEntry[],
    options?: ApplySnapshotOptions
  ) => void;
  hydrate: () => Promise<void>;
  refreshSnapshot: () => Promise<void>;
  rescanInBackground: (options?: { force?: boolean }) => Promise<void>;
  markRescanNeeded: () => void;
  upsert: (entry: LibraryEntry) => void;
  remove: (id: string) => void;
  removeMany: (ids: string[]) => void;
  clearFolder: (folderId: string) => void;
};

let hydratePromise: Promise<void> | null = null;
let snapshotPromise: Promise<void> | null = null;
let rescanPromise: Promise<void> | null = null;
let rescanRequested = false;
// Revisions follow immutable arrays. An optimistic edit creates a new array
// and automatically invalidates its revision without another store update.
const revisions = new WeakMap<LibraryEntry[], string>();
const applySync = (
  get: () => LibraryStore,
  initial: LibraryEntry[],
  response: Awaited<ReturnType<typeof syncLibrary>>,
  options: ApplySnapshotOptions
) => {
  if (get().hydrated && get().items !== initial) {
    // A mutation finished during the request. Never resurrect removed items.
    get().applySnapshot(get().items, { ...options, needsRescan: true });
    return;
  }
  if (!response.items && !revisions.has(initial))
    throw new Error('Missing initial library snapshot');
  get().applySnapshot(
    response.items ? toEntries(response.items) : initial,
    options
  );
  revisions.set(get().items, response.revision);
};

const areEntriesEqual = (left: LibraryEntry, right: LibraryEntry) =>
  left.id === right.id &&
  left.videoId === right.videoId &&
  left.source === right.source &&
  left.sourceLabel === right.sourceLabel &&
  left.kind === right.kind &&
  left.title === right.title &&
  left.uploader === right.uploader &&
  left.licenseLabel === right.licenseLabel &&
  left.path === right.path &&
  left.part === right.part &&
  left.savedLink === right.savedLink &&
  left.streamPage === right.streamPage &&
  left.missing === right.missing &&
  left.artworkPath === right.artworkPath &&
  left.webpageUrl === right.webpageUrl &&
  left.durationSec === right.durationSec &&
  left.sizeBytes === right.sizeBytes &&
  left.createdAt === right.createdAt &&
  left.playlistId === right.playlistId &&
  left.playlistName === right.playlistName &&
  left.folderId === right.folderId &&
  left.folderName === right.folderName &&
  left.folderPath === right.folderPath &&
  left.folderKind === right.folderKind;

const reconcileEntries = (
  previousEntries: LibraryEntry[],
  nextEntries: LibraryEntry[]
) => {
  if (
    previousEntries === nextEntries ||
    previousEntries.length === 0 ||
    nextEntries.length === 0
  ) {
    return nextEntries;
  }

  const previousById = new Map(
    previousEntries.map((entry) => [entry.id, entry])
  );
  let changed = previousEntries.length !== nextEntries.length;

  const reconciled = nextEntries.map((entry, index) => {
    const previous = previousById.get(entry.id);
    if (!previous) {
      changed = true;
      return entry;
    }
    if (!areEntriesEqual(previous, entry)) {
      changed = true;
      return entry;
    }
    if (previousEntries[index] !== previous) {
      changed = true;
    }
    return previous;
  });

  if (!changed) {
    return previousEntries;
  }

  return reconciled;
};

export const useLibraryStore = create<LibraryStore>((set, get) => ({
  items: [],
  hydrated: false,
  loading: false,
  backgroundRefreshing: false,
  needsRescan: false,
  error: undefined,
  lastRescannedAt: null,
  setItems: (entries) =>
    startTransition(() => {
      set((state) => {
        const nextItems = reconcileEntries(state.items, entries);
        if (nextItems === state.items) {
          return state;
        }
        return { items: nextItems };
      });
    }),
  applySnapshot: (entries, options) =>
    startTransition(() => {
      set((state) => ({
        items: reconcileEntries(state.items, entries),
        backgroundRefreshing:
          options?.backgroundRefreshing ?? state.backgroundRefreshing,
        needsRescan:
          options?.needsRescan === undefined
            ? state.needsRescan
            : options.needsRescan,
        error: options?.error,
        hydrated: options?.hydrated ?? true,
        loading: options?.loading ?? false,
        lastRescannedAt:
          options?.lastRescannedAt === undefined
            ? state.lastRescannedAt
            : options.lastRescannedAt
      }));
    }),
  hydrate: async () => {
    const state = get();
    if (state.hydrated) {
      return;
    }
    if (hydratePromise) {
      return hydratePromise;
    }

    set((current) => ({ ...current, loading: true, error: undefined }));

    hydratePromise = syncLibrary(false)
      .then((response) => {
        applySync(get, state.items, response, {
          loading: false,
          hydrated: true,
          error: undefined,
          needsRescan: false
        });
      })
      .catch((error) => {
        const message = toMessage(error);
        set((current) => ({
          ...current,
          loading: false,
          hydrated: false,
          error: message
        }));
        throw error instanceof Error ? error : new Error(message);
      })
      .finally(() => {
        hydratePromise = null;
      });

    return hydratePromise;
  },
  refreshSnapshot: async () => {
    const state = get();
    if (!state.hydrated) {
      return state.hydrate();
    }
    if (rescanPromise) await rescanPromise;
    if (snapshotPromise) return snapshotPromise;
    const initial = get().items;
    snapshotPromise = syncLibrary(false, revisions.get(initial))
      .then((response) => {
        applySync(get, initial, response, {
          backgroundRefreshing: false,
          loading: false,
          hydrated: true,
          error: undefined
        });
      })
      .catch((error) => {
        const message = toMessage(error);
        set((current) => ({
          ...current,
          loading: false,
          backgroundRefreshing: false,
          error: message,
          hydrated: current.hydrated
        }));
        throw error instanceof Error ? error : new Error(message);
      })
      .finally(() => {
        snapshotPromise = null;
      });

    return snapshotPromise;
  },
  rescanInBackground: async (options) => {
    if (rescanPromise) {
      // A folder mutation during enumeration needs a new pass. All callers
      // share one promise and rapid requests only queue a single follow-up.
      if (options?.force) rescanRequested = true;
      return rescanPromise;
    }

    const state = get();
    const now = Date.now();
    if (!options?.force && !state.needsRescan) {
      return;
    }
    if (
      !options?.force &&
      state.lastRescannedAt &&
      now - state.lastRescannedAt < RESCAN_THROTTLE_MS
    ) {
      return;
    }

    set((current) => ({
      ...current,
      backgroundRefreshing: true,
      error: current.hydrated ? current.error : undefined
    }));

    rescanPromise = (async () => {
      // Await initial hydration so a late snapshot cannot replace a newer scan.
      if (hydratePromise) await hydratePromise;
      if (snapshotPromise) await snapshotPromise;
      do {
        rescanRequested = false;
        const initial = get().items;
        set({ needsRescan: false });
        const response = await syncLibrary(true, revisions.get(initial));
        applySync(get, initial, response, {
          backgroundRefreshing: rescanRequested,
          loading: false,
          hydrated: true,
          error: undefined,
          lastRescannedAt: Date.now(),
          needsRescan: get().needsRescan
        });
      } while (rescanRequested);
    })()
      .catch((error) => {
        set({ backgroundRefreshing: false, error: toMessage(error) });
      })
      .finally(() => {
        rescanPromise = null;
        // A forced request can also arrive between settling the last await
        // and this cleanup (including an unsuccessful scan).
        if (rescanRequested) {
          rescanRequested = false;
          return get().rescanInBackground({ force: true });
        }
      });
    return rescanPromise;
  },
  markRescanNeeded: () =>
    set((state) => {
      if (state.needsRescan) {
        return state;
      }
      return {
        ...state,
        needsRescan: true
      };
    }),
  upsert: (entry) =>
    startTransition(() => {
      set((state) => ({
        items: state.items.some((item) => item.id === entry.id)
          ? state.items.map((item) => {
              if (item.id !== entry.id) {
                return item;
              }
              return areEntriesEqual(item, entry) ? item : entry;
            })
          : [...state.items, entry]
      }));
    }),
  remove: (id) =>
    startTransition(() => {
      set((state) => ({
        items: state.items.filter((item) => item.id !== id)
      }));
    }),
  removeMany: (ids) =>
    startTransition(() => {
      set((state) => {
        if (ids.length === 0) {
          return state;
        }
        const blacklist = new Set(ids);
        return {
          items: state.items.filter((item) => !blacklist.has(item.id))
        };
      });
    }),
  clearFolder: (folderId) =>
    startTransition(() => {
      set((state) => ({
        items: state.items.map((item) =>
          item.folderId === folderId
            ? {
                ...item,
                folderId: undefined,
                folderName: undefined,
                folderPath: undefined,
                folderKind: undefined
              }
            : item
        )
      }));
    })
}));
