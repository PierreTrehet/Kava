import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { DEFAULT_LANGUAGE, isSupportedLanguage, type SupportedLanguage } from "@/data/languages";

export type DownloadQuality = "low" | "medium" | "high";

const isValidQuality = (value: string): value is DownloadQuality =>
  value === "low" || value === "medium" || value === "high";

type PreferencesState = {
  downloadQuality: DownloadQuality;
  setDownloadQuality: (quality: DownloadQuality) => void;
  language: SupportedLanguage;
  setLanguage: (language: SupportedLanguage) => void;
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
      setDownloadQuality: (quality) => set({ downloadQuality: quality }),
      language: DEFAULT_LANGUAGE,
      setLanguage: (language) => set({ language })
    }),
    {
      name: "preferences-store",
      storage: createJSONStorage(() => (typeof window !== "undefined" ? window.localStorage : fallbackStorage)),
      onRehydrateStorage: () => (state) => {
        if (state && !isValidQuality(state.downloadQuality)) {
          state.downloadQuality = "high";
        }
        if (state && !isSupportedLanguage(state.language)) {
          state.language = DEFAULT_LANGUAGE;
        }
      }
    }
  )
);
