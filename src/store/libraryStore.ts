import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { startTransition } from "react";
import { create } from "zustand";
import {
  getDefaultDownloadPaths,
  type DefaultDownloadPaths
} from "@/lib/ipc";
import { LIBRARY_RESCAN_EVENT } from "@/lib/events";
import { isTauriApp } from "@/lib/tauri";
import {
  fetchLibraryItems,
  requestLibraryRescan,
  rescanLibraryItems,
  type LibraryRescanEventPayload,
  type LibraryItemDTO
} from "@/pages/Library/ipc";

export type LibraryEntry = {
  id: string;
  videoId: string;
  source:
    | "youtube"
    | "soundcloud"
    | "tiktok"
    | "twitch"
    | "instagram"
    | "twitter"
    | "rss"
    | "unknown";
  sourceLabel: string;
  kind: "audio" | "video";
  title: string;
  uploader: string;
  licenseLabel?: string;
  path: string;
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
  folderKind?: "audio" | "video" | "mixed";
};

const SUPPORTED_SOURCES = new Set<LibraryEntry["source"]>([
  "youtube",
  "soundcloud",
  "tiktok",
  "twitch",
  "instagram",
  "twitter",
  "rss",
  "unknown"
]);

const RESCAN_THROTTLE_MS = 5 * 60_000;

const normalizeSource = (value?: string | null): LibraryEntry["source"] => {
  if (!value) {
    return "unknown";
  }
  const normalized = value.toLowerCase().trim();
  if (SUPPORTED_SOURCES.has(normalized as LibraryEntry["source"])) {
    return normalized as LibraryEntry["source"];
  }
  return "unknown";
};

const toMessage = (input: unknown) => {
  if (input instanceof Error) {
    return input.message;
  }
  if (typeof input === "string") {
    return input;
  }
  try {
    return JSON.stringify(input);
  } catch {
    return "Unexpected error";
  }
};

export const mapLibraryItemDtoToEntry = (item: LibraryItemDTO): LibraryEntry => ({
  id: item.id,
  videoId: item.videoId ?? item.id,
  source: normalizeSource(item.source),
  sourceLabel: item.sourceLabel ?? "Unknown",
  kind: item.kind,
  title: item.title,
  uploader: item.uploader,
  licenseLabel: item.licenseLabel ?? undefined,
  path: item.path,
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

const toEntries = (items: LibraryItemDTO[]) => items.map(mapLibraryItemDtoToEntry);

type ApplySnapshotOptions = {
  backgroundRefreshing?: boolean;
  defaultPaths?: DefaultDownloadPaths | null;
  error?: string;
  hydrated?: boolean;
  loading?: boolean;
  lastRescannedAt?: number | null;
  needsRescan?: boolean;
};

type LibraryStore = {
  items: LibraryEntry[];
  defaultPaths: DefaultDownloadPaths | null;
  hydrated: boolean;
  loading: boolean;
  backgroundRefreshing: boolean;
  needsRescan: boolean;
  error?: string;
  lastRescannedAt: number | null;
  setItems: (entries: LibraryEntry[]) => void;
  applySnapshot: (entries: LibraryEntry[], options?: ApplySnapshotOptions) => void;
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
let resolveRescanPromise: (() => void) | null = null;
let rejectRescanPromise: ((error: Error) => void) | null = null;
let libraryRescanListener: Promise<UnlistenFn> | null = null;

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
  if (previousEntries.length === 0 || nextEntries.length === 0) {
    return nextEntries;
  }

  const previousById = new Map(previousEntries.map((entry) => [entry.id, entry]));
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
  ...(isTauriApp() && !libraryRescanListener
    ? (() => {
        libraryRescanListener = listen<LibraryRescanEventPayload>(
          LIBRARY_RESCAN_EVENT,
          (event) => {
            const payload = event.payload;

            if (payload.status === "started") {
              set((state) => ({
                ...state,
                backgroundRefreshing: true,
                error: undefined
              }));
              return;
            }

            if (payload.status === "completed") {
              const nextItems = toEntries(payload.items ?? []);
              get().applySnapshot(nextItems, {
                backgroundRefreshing: false,
                loading: false,
                hydrated: true,
                error: undefined,
                lastRescannedAt: Date.now(),
                needsRescan: false
              });
              resolveRescanPromise?.();
              resolveRescanPromise = null;
              rejectRescanPromise = null;
              rescanPromise = null;
              return;
            }

            const message = toMessage(payload.error ?? "Unexpected error");
            set((state) => ({
              ...state,
              backgroundRefreshing: false,
              error: message,
              hydrated: state.hydrated
            }));
            rejectRescanPromise?.(new Error(message));
            resolveRescanPromise = null;
            rejectRescanPromise = null;
            rescanPromise = null;
          }
        );

        libraryRescanListener.catch((error) => {
          console.error("Unable to attach library rescan listener", error);
          libraryRescanListener = null;
        });

        return {};
      })()
    : {}),
  items: [],
  defaultPaths: null,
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
        defaultPaths:
          options?.defaultPaths === undefined
            ? state.defaultPaths
            : options.defaultPaths,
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

    hydratePromise = Promise.all([
      fetchLibraryItems(),
      getDefaultDownloadPaths().catch(() => null)
    ])
      .then(([items, defaultPaths]) => {
        get().applySnapshot(toEntries(items), {
          defaultPaths,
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
    if (rescanPromise) {
      return rescanPromise;
    }
    if (snapshotPromise) {
      return snapshotPromise;
    }

    snapshotPromise = fetchLibraryItems()
      .then((items) => {
        get().applySnapshot(toEntries(items), {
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

    if (!isTauriApp()) {
      rescanPromise = rescanLibraryItems()
        .then((items) => {
          get().applySnapshot(toEntries(items), {
            backgroundRefreshing: false,
            loading: false,
            hydrated: true,
            error: undefined,
            lastRescannedAt: Date.now(),
            needsRescan: false
          });
        })
        .catch((error) => {
          const message = toMessage(error);
          set((current) => ({
            ...current,
            backgroundRefreshing: false,
            error: message,
            hydrated: current.hydrated
          }));
          throw error instanceof Error ? error : new Error(message);
        })
        .finally(() => {
          rescanPromise = null;
        });

      return rescanPromise;
    }

    rescanPromise = new Promise<void>((resolve, reject) => {
      resolveRescanPromise = resolve;
      rejectRescanPromise = reject;
    });

    requestLibraryRescan().catch((error) => {
      const message = toMessage(error);
      set((current) => ({
        ...current,
        backgroundRefreshing: false,
        error: message,
        hydrated: current.hydrated
      }));
      rejectRescanPromise?.(error instanceof Error ? error : new Error(message));
      resolveRescanPromise = null;
      rejectRescanPromise = null;
      rescanPromise = null;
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
