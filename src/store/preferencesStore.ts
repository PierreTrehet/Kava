import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import {
  getPreferences,
  updatePreferences,
  type PreferencesSnapshot
} from '@/lib/ipc';
import {
  DEFAULT_LANGUAGE,
  normalizeLanguage,
  type SupportedLanguage
} from '@/data/languages';

export type DownloadQuality = 'low' | 'medium' | 'high';

type PreferencesState = {
  hydrated: boolean;
  hydrating: boolean;
  audioDir: string;
  videoDir: string;
  downloadQuality: DownloadQuality;
  audioDefault: string;
  parallelDownloads: number;
  language: SupportedLanguage;
  languageAuto: boolean;
  updatesAuto: boolean;
  hydrate: () => Promise<void>;
  setDownloadQuality: (quality: DownloadQuality) => Promise<void>;
  setLanguage: (language: SupportedLanguage) => Promise<void>;
  setLanguageAuto: (
    value: boolean,
    systemLanguage?: SupportedLanguage
  ) => Promise<void>;
  setUpdatesAuto: (value: boolean) => Promise<void>;
};

const normalizeQuality = (
  value: string | null | undefined
): DownloadQuality => {
  if (value === 'low' || value === 'medium') {
    return value;
  }
  return 'high';
};

const applySnapshot = (snapshot: PreferencesSnapshot) => ({
  audioDir: snapshot.audioDir,
  videoDir: snapshot.videoDir,
  downloadQuality: normalizeQuality(snapshot.downloadQuality),
  audioDefault: snapshot.audioDefault || 'mp3',
  parallelDownloads: snapshot.parallelDownloads ?? 2,
  language: normalizeLanguage(snapshot.language),
  languageAuto: Boolean(snapshot.languageAuto),
  updatesAuto: snapshot.updatesAuto ?? true
});

export const usePreferencesStore = create<PreferencesState>((set, get) => ({
  hydrated: false,
  hydrating: false,
  audioDir: '',
  videoDir: '',
  downloadQuality: 'high',
  audioDefault: 'mp3',
  parallelDownloads: 2,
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
    const previous = {
      language: get().language,
      languageAuto: get().languageAuto
    };
    set({ language, languageAuto: false });
    try {
      await updatePreferences({ lang: language, langAuto: false });
    } catch (error) {
      set(previous);
      throw error instanceof Error ? error : new Error(String(error));
    }
  },
  setLanguageAuto: async (value, systemLanguage) => {
    const previous = {
      languageAuto: get().languageAuto,
      language: get().language
    };
    const nextLanguage =
      value && systemLanguage ? systemLanguage : get().language;
    set({ languageAuto: value, language: nextLanguage });
    try {
      await updatePreferences({
        langAuto: value,
        lang: systemLanguage ?? undefined
      });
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

// The active destinations are already part of the preferences snapshot.
// Keep the same object during unrelated changes to avoid resetting dialogs.
export function useDownloadPaths() {
  return usePreferencesStore(
    useShallow(({ audioDir, videoDir }) =>
      audioDir && videoDir ? { audio: audioDir, video: videoDir } : null
    )
  );
}
