import { startTransition } from "react";
import { create } from "zustand";
import {
  getDefaultDownloadPaths,
  type DefaultDownloadPaths
} from "@/lib/ipc";
import {
  fetchLibraryItems,
  rescanLibraryItems,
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
};

type LibraryStore = {
  items: LibraryEntry[];
  defaultPaths: DefaultDownloadPaths | null;
  hydrated: boolean;
  loading: boolean;
  backgroundRefreshing: boolean;
  error?: string;
  lastRescannedAt: number | null;
  setItems: (entries: LibraryEntry[]) => void;
  applySnapshot: (entries: LibraryEntry[], options?: ApplySnapshotOptions) => void;
  hydrate: () => Promise<void>;
  rescanInBackground: (options?: { force?: boolean }) => Promise<void>;
  upsert: (entry: LibraryEntry) => void;
  remove: (id: string) => void;
  removeMany: (ids: string[]) => void;
  clearFolder: (folderId: string) => void;
};

let hydratePromise: Promise<void> | null = null;
let rescanPromise: Promise<void> | null = null;

export const useLibraryStore = create<LibraryStore>((set, get) => ({
  items: [],
  defaultPaths: null,
  hydrated: false,
  loading: false,
  backgroundRefreshing: false,
  error: undefined,
  lastRescannedAt: null,
  setItems: (entries) =>
    startTransition(() => {
      set(() => ({ items: entries }));
    }),
  applySnapshot: (entries, options) =>
    startTransition(() => {
      set((state) => ({
        items: entries,
        defaultPaths:
          options?.defaultPaths === undefined
            ? state.defaultPaths
            : options.defaultPaths,
        backgroundRefreshing:
          options?.backgroundRefreshing ?? state.backgroundRefreshing,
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
          error: undefined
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
  rescanInBackground: async (options) => {
    if (rescanPromise) {
      return rescanPromise;
    }

    const state = get();
    const now = Date.now();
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

    rescanPromise = rescanLibraryItems()
      .then((items) => {
        get().applySnapshot(toEntries(items), {
          backgroundRefreshing: false,
          loading: false,
          hydrated: true,
          error: undefined,
          lastRescannedAt: Date.now()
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
  },
  upsert: (entry) =>
    startTransition(() => {
      set((state) => ({
        items: state.items.some((item) => item.id === entry.id)
          ? state.items.map((item) => (item.id === entry.id ? entry : item))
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
