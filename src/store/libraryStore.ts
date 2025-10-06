import { create } from "zustand";

export type LibraryEntry = {
  id: string;
  videoId: string;
  source: "youtube" | "soundcloud" | "tiktok" | "twitch" | "instagram" | "twitter" | "rss";
  kind: "audio" | "video";
  title: string;
  uploader: string;
  licenseLabel?: string;
  path: string;
  durationSec?: number;
  sizeBytes?: number;
  createdAt: string;
};

type LibraryStore = {
  items: LibraryEntry[];
  upsert: (entry: LibraryEntry) => void;
  remove: (id: string) => void;
};

export const useLibraryStore = create<LibraryStore>((set) => ({
  items: [],
  upsert: (entry) =>
    set((state) => ({
      items: state.items.some((item) => item.id === entry.id)
        ? state.items.map((item) => (item.id === entry.id ? entry : item))
        : [...state.items, entry]
    })),
  remove: (id) => set((state) => ({ items: state.items.filter((item) => item.id !== id) }))
}));
