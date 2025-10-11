import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";

export type DownloadQuality = "low" | "medium" | "high";

const isValidQuality = (value: string): value is DownloadQuality =>
  value === "low" || value === "medium" || value === "high";

type PreferencesState = {
  downloadQuality: DownloadQuality;
  setDownloadQuality: (quality: DownloadQuality) => void;
};

const fallbackStorage = {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
  clear: () => undefined,
  key: () => null,
  length: 0
} as Storage;

export const usePreferencesStore = create<PreferencesState>()(
  persist(
    (set) => ({
      downloadQuality: "high",
      setDownloadQuality: (quality) => set({ downloadQuality: quality })
    }),
    {
      name: "preferences-store",
      storage: createJSONStorage(() => (typeof window !== "undefined" ? window.localStorage : fallbackStorage)),
      onRehydrateStorage: () => (state) => {
        if (state && !isValidQuality(state.downloadQuality)) {
          state.downloadQuality = "high";
        }
      }
    }
  )
);
