import { create } from "zustand";
import { getPreferences, updatePreferences, type PreferencesSnapshot } from "@/lib/ipc";
import { DEFAULT_LANGUAGE, isSupportedLanguage, type SupportedLanguage } from "@/data/languages";

export type DownloadQuality = "low" | "medium" | "high";

type PreferencesState = {
  hydrated: boolean;
  hydrating: boolean;
  downloadQuality: DownloadQuality;
  language: SupportedLanguage;
  languageAuto: boolean;
  updatesAuto: boolean;
  hydrate: () => Promise<void>;
  setDownloadQuality: (quality: DownloadQuality) => Promise<void>;
  setLanguage: (language: SupportedLanguage) => Promise<void>;
  setLanguageAuto: (value: boolean, systemLanguage?: SupportedLanguage) => Promise<void>;
  setUpdatesAuto: (value: boolean) => Promise<void>;
};

const normalizeQuality = (value: string | null | undefined): DownloadQuality => {
  if (value === "low" || value === "medium") {
    return value;
  }
  return "high";
};

const normalizeLanguage = (value: string | null | undefined): SupportedLanguage => {
  if (!value) {
    return DEFAULT_LANGUAGE;
  }
  if (isSupportedLanguage(value)) {
    return value;
  }
  const lower = value.toLowerCase();
  switch (lower) {
    case "pt":
    case "pt-br":
    case "pt_br":
      return "pt-BR";
    case "zh":
    case "zh-cn":
    case "zh_cn":
    case "zh-hans":
    case "zh_hans":
    case "zh-sg":
    case "zh_sg":
      return "zh-Hans";
    case "en":
      return "en";
    case "fr":
      return "fr";
    case "es":
      return "es";
    case "de":
      return "de";
    case "it":
      return "it";
    case "id":
      return "id";
    case "ar":
      return "ar";
    case "tr":
      return "tr";
    default:
      return DEFAULT_LANGUAGE;
  }
};

const applySnapshot = (snapshot: PreferencesSnapshot) => ({
  downloadQuality: normalizeQuality(snapshot.downloadQuality),
  language: normalizeLanguage(snapshot.language),
  languageAuto: Boolean(snapshot.languageAuto),
  updatesAuto: snapshot.updatesAuto ?? true
});

export const usePreferencesStore = create<PreferencesState>((set, get) => ({
  hydrated: false,
  hydrating: false,
  downloadQuality: "high",
  language: DEFAULT_LANGUAGE,
  languageAuto: true,
  updatesAuto: true,
  hydrate: async () => {
    const state = get();
    if (state.hydrating || state.hydrated) {
      return;
    }
    set({ hydrating: true });
    try {
      const snapshot = await getPreferences();
      set({
        ...applySnapshot(snapshot),
        hydrating: false,
        hydrated: true
      });
    } catch (error) {
      set({ hydrating: false, hydrated: true });
      throw error;
    }
  },
  setDownloadQuality: async (quality) => {
    const previous = get().downloadQuality;
    set({ downloadQuality: quality });
    try {
      await updatePreferences({ downloadQuality: quality });
    } catch (error) {
      set({ downloadQuality: previous });
      throw error instanceof Error ? error : new Error(String(error));
    }
  },
  setLanguage: async (language) => {
    const previous = get().language;
    set({ language, languageAuto: false });
    try {
      await updatePreferences({ lang: language, langAuto: false });
    } catch (error) {
      set({ language: previous });
      throw error instanceof Error ? error : new Error(String(error));
    }
  },
  setLanguageAuto: async (value, systemLanguage) => {
    const previous = { languageAuto: get().languageAuto, language: get().language };
    const nextLanguage = value && systemLanguage ? systemLanguage : get().language;
    set({ languageAuto: value, language: nextLanguage });
    try {
      await updatePreferences({ langAuto: value, lang: systemLanguage ?? undefined });
      if (value && systemLanguage) {
        set({ language: systemLanguage });
      }
    } catch (error) {
      set(previous);
      throw error instanceof Error ? error : new Error(String(error));
    }
  },
  setUpdatesAuto: async (value) => {
    const previous = get().updatesAuto;
    set({ updatesAuto: value });
    try {
      await updatePreferences({ updatesAuto: value });
    } catch (error) {
      set({ updatesAuto: previous });
      throw error instanceof Error ? error : new Error(String(error));
    }
  }
}));
