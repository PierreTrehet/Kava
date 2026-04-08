import { create } from "zustand";

export type LibraryEntry = {
  id: string;
  videoId: string;
  source: "youtube" | "soundcloud" | "tiktok" | "twitch" | "instagram" | "twitter" | "rss" | "unknown";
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

type LibraryStore = {
  items: LibraryEntry[];
  setItems: (entries: LibraryEntry[]) => void;
  upsert: (entry: LibraryEntry) => void;
  remove: (id: string) => void;
  removeMany: (ids: string[]) => void;
  clearFolder: (folderId: string) => void;
};

export const useLibraryStore = create<LibraryStore>((set) => ({
  items: [],
  setItems: (entries) => set(() => ({ items: entries })),
  upsert: (entry) =>
    set((state) => ({
      items: state.items.some((item) => item.id === entry.id)
        ? state.items.map((item) => (item.id === entry.id ? entry : item))
        : [...state.items, entry]
    })),
  remove: (id) =>
    set((state) => ({
      items: state.items.filter((item) => item.id !== id)
    })),
  removeMany: (ids) =>
    set((state) => {
      if (ids.length === 0) {
        return state;
      }
      const blacklist = new Set(ids);
      return {
        items: state.items.filter((item) => !blacklist.has(item.id))
      };
    }),
  clearFolder: (folderId) =>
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
    }))
}));
