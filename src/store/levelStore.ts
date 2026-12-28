import { i18n } from '@/lib/i18n';
import { isTauri, invoke } from '@tauri-apps/api/core';
import { create } from 'zustand';
import { toast } from 'sonner';
import {
  albumKey,
  albumLevel,
  levelInfo,
  parseLevelPreferences,
  revisionOf,
  type LevelPreferences,
  type LevelSample,
  type Measurement
} from '@/lib/audioLevels';
import type { ReplayGain } from '@/lib/playbackTools';
import { useOrganizer, withTags } from './organizerStore';
import { useLibraryStore, type LibraryEntry } from './libraryStore';
import { isDiscreet } from './deskStore';
import { useListening } from './listeningStore';

type State = {
  prefs: LevelPreferences;
  samples: Map<string, Measurement>;
  analyzing?: string;
  select: (patch: Partial<LevelPreferences>) => void;
  analyze: (entry: LibraryEntry) => Promise<void>;
  cancel: () => Promise<void>;
};

const settings = 'kava.playback.levels.v1';
function restore() {
  try {
    return parseLevelPreferences(
      JSON.parse(localStorage.getItem(settings) || '{}')
    );
  } catch {
    return parseLevelPreferences();
  }
}

export function albumOf(entry: LibraryEntry) {
  const { details, originals } = useOrganizer.getState();
  return albumKey(withTags(details[entry.id], originals[entry.id]));
}

export const useLevels = create<State>((set, get) => ({
  prefs: restore(),
  // File identities stay in memory. Persistent preferences contain only the three global controls.
  samples: new Map(),
  select: (patch) => {
    const prefs = parseLevelPreferences({ ...get().prefs, ...patch });
    try {
      localStorage.setItem(settings, JSON.stringify(prefs));
    } catch {
      toast.warning(i18n.t('listening.sessionSettings'));
    }
    set({ prefs });
  },
  analyze: async (entry) => {
    if (
      get().analyzing ||
      !isTauri() ||
      !entry.path ||
      entry.missing ||
      entry.preview ||
      isDiscreet(entry.id)
    )
      return;
    set({ analyzing: entry.id });
    try {
      const result = await invoke<LevelSample | null>('player_analyze_level', {
        id: entry.id
      });
      if (!result || isDiscreet(entry.id)) return;
      const revision = revisionOf(entry);
      const current = useLibraryStore
        .getState()
        .items.find((item) => item.id === entry.id);
      if (!current || revisionOf(current) !== revision) return;
      const samples = new Map(get().samples);
      samples.set(entry.id, { ...result, revision, album: albumOf(current) });
      set({ samples });
      toast.success(i18n.t('listening.levelSaved'));
    } catch {
      toast.error(i18n.t('listening.levelError'));
    } finally {
      set({ analyzing: undefined });
    }
  },
  cancel: async () => {
    const id = get().analyzing;
    if (id)
      await invoke('player_cancel_analysis', { id }).catch(() =>
        toast.error(i18n.t('listening.levelStopError'))
      );
  }
}));

export function measuredLevel(
  entry: LibraryEntry,
  prefs: LevelPreferences,
  samples: Map<string, Measurement>,
  key?: string,
  tags?: ReplayGain
) {
  const saved = samples.get(entry.id);
  const measured = saved?.revision === revisionOf(entry) ? saved : undefined;
  const album = prefs.mode === 'album' && key;
  const tracks = album
    ? [...samples.values()].filter((s) => s.album === album)
    : [];
  const correction = levelInfo(prefs.mode, tags, measured, albumLevel(tracks));
  return { ...correction, measured, tracks: tracks.length };
}

export function levelFor(entry: LibraryEntry, tags?: ReplayGain) {
  const { prefs, samples } = useLevels.getState();
  return measuredLevel(
    entry,
    prefs,
    samples,
    albumOf(entry),
    tags ?? useListening.getState().metadata[entry.id]?.gain
  );
}
