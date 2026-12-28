import { i18n } from '@/lib/i18n';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { create } from 'zustand';
import { toast } from 'sonner';
import type { VideoInfo } from '@/components/player/videoStream';
import {
  categoryOf,
  defaults,
  type Category,
  type Loop,
  type Profile,
  type Sleep
} from '@/lib/playbackTools';
import type { LibraryEntry } from './libraryStore';
import { usePlaylistStore } from './playlistStore';
import { isDiscreet } from './deskStore';
import { mergePreferences } from '@/lib/mediaReferences';

export type PlaybackInfo = Omit<VideoInfo, 'path'>;
type Language = { audio?: string; subtitle?: string };
export type PersonalTrack = { source?: string; audio?: number; delay?: number };
type Preferences = {
  profiles: Record<Category, Profile>;
  categories: Record<string, Category>;
  languages: Record<string, Language>;
  tracks: Record<string, PersonalTrack>;
  size: number;
  highContrast: boolean;
  useTextIndex: boolean;
};
type Listening = Preferences & {
  metadata: Record<string, PlaybackInfo>;
  timer?: Sleep;
  clockKey?: string;
  loop?: Loop;
  anchor?: { id: string; start: number; end?: number };
  revision: number;
  set: (values: Partial<Preferences>) => void;
  profile: (name: Category, updates: Partial<Profile>) => void;
  track: (id: string, settings: PersonalTrack) => void;
  language: (key: string, changes: Language) => void;
};
const store = 'kava.playback.options.v1';
const defaultsOnly: Preferences = {
  profiles: defaults,
  categories: {},
  languages: {},
  tracks: {},
  size: 100,
  highContrast: false,
  useTextIndex: false
};
function readPreferences(): Preferences {
  try {
    const data = JSON.parse(localStorage.getItem(store) ?? '{}');
    return {
      ...defaultsOnly,
      ...data,
      profiles: { ...defaultsOnly.profiles, ...data?.profiles }
    };
  } catch {
    return defaultsOnly;
  }
}
const keys = Object.keys(defaultsOnly) as Array<keyof Preferences>;
export const useListening = create<Listening>((set, get) => ({
  ...readPreferences(),
  metadata: {},
  revision: 0,
  set: (values) => {
    const next = { ...get(), ...values };
    const prefs = Object.fromEntries(keys.map((k) => [k, next[k]]));
    try {
      localStorage.setItem(store, JSON.stringify(prefs));
    } catch {
      toast.warning(i18n.t('listening.storageFull'));
    }
    set(values);
  },
  profile: (key, updates) => {
    const { profiles } = get();
    get().set({
      profiles: { ...profiles, [key]: { ...profiles[key], ...updates } }
    });
  },
  track: (id, settings) => {
    const { tracks } = get();
    get().set({ tracks: { ...tracks, [id]: { ...tracks[id], ...settings } } });
  },
  language: (key, changes) => {
    const { languages } = get();
    get().set({
      languages: { ...languages, [key]: { ...languages[key], ...changes } }
    });
  }
}));
export const categoryFor = (entry: LibraryEntry) =>
  categoryOf(entry, useListening.getState().categories[entry.id]);
export const profileFor = (entry: LibraryEntry) =>
  useListening.getState().profiles[categoryFor(entry)];
export const useCategory = (entry: LibraryEntry) =>
  useListening((s) => categoryOf(entry, s.categories[entry.id]));
export const useProfile = (entry: LibraryEntry) =>
  useListening((s) => s.profiles[categoryOf(entry, s.categories[entry.id])]);
export function reconcileListening(ids: Set<string>, target?: string) {
  const s = useListening.getState();
  const invalidate = new Set(ids);
  if (target) invalidate.add(target);
  for (const id of invalidate) {
    origins.delete(id);
    pending.delete(id);
  }
  s.set({
    categories: mergePreferences(s.categories, ids, target),
    tracks: mergePreferences(s.tracks, ids, target)
  });
  useListening.setState({
    metadata: mergePreferences(s.metadata, invalidate),
    revision: s.revision + 1,
    loop: s.loop && ids.has(s.loop.id) ? undefined : s.loop,
    anchor: s.anchor && ids.has(s.anchor.id) ? undefined : s.anchor,
    timer:
      s.timer && 'id' in s.timer && ids.has(s.timer.id) ? undefined : s.timer
  });
}
export const languageScope = (entry: LibraryEntry) => {
  const lists = usePlaylistStore.getState().playlists;
  const list =
    lists.find(
      (l) => l.id === entry.playlistId && l.itemIds.includes(entry.id)
    ) ?? lists.find((l) => l.itemIds.includes(entry.id));
  return list
    ? { key: 'playlist:' + list.id, name: list.name }
    : entry.folderId
      ? {
          key: 'folder:' + entry.folderId,
          name: entry.folderName || i18n.t('listening.thisFolder')
        }
      : { key: 'default', name: i18n.t('listening.everyItem') };
};
export const languagesFor = (entry: LibraryEntry) => {
  const { languages } = useListening.getState();
  return { ...languages.default, ...languages[languageScope(entry).key] };
};
const pending = new Map<string, Promise<PlaybackInfo>>();
const origins = new Map<string, string>();
const origin = (entry: LibraryEntry) => [entry.path, entry.sizeBytes].join('|');
export function rememberInfo(entry: LibraryEntry, info: PlaybackInfo) {
  const { metadata } = useListening.getState();
  origins.delete(entry.id);
  origins.set(entry.id, origin(entry));
  const known = { ...metadata, [entry.id]: info };
  while (origins.size > 150) {
    const first = origins.keys().next().value!;
    delete known[first];
    origins.delete(first);
  }
  useListening.setState({ metadata: known });
}
export async function metadataFor(entry: LibraryEntry): Promise<PlaybackInfo> {
  const saved = useListening.getState().metadata[entry.id];
  if (saved && origins.get(entry.id) === origin(entry)) return saved;
  const fallback: PlaybackInfo = {
    durationSec: entry.durationSec,
    streams: [],
    chapters: [],
    gain: {}
  };
  if (!isTauri() || entry.missing || !entry.path || entry.preview)
    return fallback;
  let promise = pending.get(entry.id);
  if (!promise) {
    promise = invoke<PlaybackInfo>('listening_metadata', { id: entry.id })
      .then((info) => {
        if (pending.get(entry.id) === promise) rememberInfo(entry, info);
        return info;
      })
      .catch(() => fallback)
      .finally(() => {
        if (pending.get(entry.id) === promise) pending.delete(entry.id);
      });
    pending.set(entry.id, promise);
  }
  return promise;
}
export function useCurrentTrack(id: string) {
  return useListening((s) => s.tracks[id]);
}
export const refreshTracks = () =>
  useListening.setState((s) => ({ revision: s.revision + 1 }));
export function chooseTrack(id: string, values: PersonalTrack) {
  if (isDiscreet(id)) return;
  useListening.getState().track(id, values);
}
