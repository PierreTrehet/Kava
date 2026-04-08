import { create } from "zustand";

export type Playlist = {
  id: string;
  name: string;
  itemIds: string[];
  createdAt: string;
  updatedAt: string;
};

type PlaylistStore = {
  playlists: Playlist[];
  setAll: (entries: Playlist[]) => void;
  create: (name: string) => string;
  rename: (id: string, name: string) => void;
  remove: (id: string) => void;
  addItem: (id: string, itemId: string) => void;
  removeItem: (id: string, itemId: string) => void;
  removeItems: (itemIds: string[]) => void;
};

const nowIso = () => new Date().toISOString();

const generateId = () => {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `pl-${Math.random().toString(36).slice(2, 10)}`;
};

export const usePlaylistStore = create<PlaylistStore>((set) => ({
  playlists: [],
  setAll: (entries) =>
    set(() => ({
      playlists: entries
    })),
  create: (name) => {
    const id = generateId();
    const timestamp = nowIso();
    set((state) => ({
      playlists: [
        ...state.playlists,
        {
          id,
          name: name.trim() || "Nouvelle playlist",
          itemIds: [],
          createdAt: timestamp,
          updatedAt: timestamp
        }
      ]
    }));
    return id;
  },
  rename: (id, name) =>
    set((state) => ({
      playlists: state.playlists.map((playlist) =>
        playlist.id === id
          ? {
              ...playlist,
              name: name.trim() || playlist.name,
              updatedAt: nowIso()
            }
          : playlist
      )
    })),
  remove: (id) =>
    set((state) => ({
      playlists: state.playlists.filter((playlist) => playlist.id !== id)
    })),
  addItem: (id, itemId) =>
    set((state) => ({
      playlists: state.playlists.map((playlist) =>
        playlist.id === id
          ? playlist.itemIds.includes(itemId)
            ? playlist
            : {
                ...playlist,
                itemIds: [...playlist.itemIds, itemId],
                updatedAt: nowIso()
              }
          : playlist
      )
    })),
  removeItem: (id, itemId) =>
    set((state) => ({
      playlists: state.playlists.map((playlist) =>
        playlist.id === id
          ? {
              ...playlist,
              itemIds: playlist.itemIds.filter((value) => value !== itemId),
              updatedAt: nowIso()
            }
          : playlist
      )
    })),
  removeItems: (itemIds) =>
    set((state) => {
      if (itemIds.length === 0) {
        return state;
      }
      const blacklist = new Set(itemIds);
      return {
        playlists: state.playlists.map((playlist) => {
          const filtered = playlist.itemIds.filter((value) => !blacklist.has(value));
          if (filtered.length === playlist.itemIds.length) {
            return playlist;
          }
          return {
            ...playlist,
            itemIds: filtered,
            updatedAt: nowIso()
          };
        })
      };
    })
}));
