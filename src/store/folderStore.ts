import { create } from "zustand";
import type { LibraryFolder } from "@/lib/ipc";

type FolderStore = {
  folders: LibraryFolder[];
  setAll: (entries: LibraryFolder[]) => void;
  upsert: (entry: LibraryFolder) => void;
  remove: (id: string) => void;
};

export const useFolderStore = create<FolderStore>((set) => ({
  folders: [],
  setAll: (entries) => set(() => ({ folders: entries })),
  upsert: (entry) =>
    set((state) => {
      const index = state.folders.findIndex((folder) => folder.id === entry.id);
      if (index >= 0) {
        const next = [...state.folders];
        next[index] = entry;
        return { folders: next };
      }
      return { folders: [...state.folders, entry] };
    }),
  remove: (id) =>
    set((state) => ({
      folders: state.folders.filter((folder) => folder.id !== id)
    }))
}));

