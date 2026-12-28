import type { LibraryEntry as Media } from '../store/libraryStore.ts';
export type Category = 'music' | 'speech' | 'video';
export type Chapter = { start: number; end: number; title: string };
export type Span = { start: number; end: number };
export type Loop = Span & { id: string };
export type Sleep =
  | { kind: 'title'; id: string }
  | { kind: 'chapter'; id: string; at: number }
  | { kind: 'clock'; at: number };
export type GainMode = 'off' | 'track' | 'album';
export type ReplayGain = {
  track?: number;
  trackPeak?: number;
  album?: number;
  albumPeak?: number;
};
export type Loudness = { gain: number; peak: number };
export type Mixing = { enabled: boolean; fade: number };
export type Profile = {
  speed: number;
  back: number;
  forward: number;
  rewind: boolean;
};
export type Stream = {
  language?: string | null;
  label?: string | null;
  isDefault?: boolean;
  is_default?: boolean;
};
export const categories: Record<Category, string> = {
  music: 'Musique',
  speech: 'Cours et podcasts',
  video: 'Vidéo'
};
export const defaults: Record<Category, Profile> = {
  music: { speed: 1, back: 10, forward: 10, rewind: false },
  speech: { speed: 1, back: 10, forward: 30, rewind: false },
  video: { speed: 1, back: 10, forward: 10, rewind: false }
};
export function categoryOf(item: Media, preferred?: Category) {
  if (preferred) return preferred;
  if (item.kind === 'video') return 'video';
  return item.source === 'rss' || (item.durationSec ?? 0) >= 600
    ? 'speech'
    : 'music';
}
export const speechSeek = (start: number, offset: number, duration: number) =>
  Math.max(0, Math.min(start + offset, duration > 0 ? duration : Infinity));
export const nextChapter = (chapters: Chapter[], at: number) =>
  chapters.find((c) => at >= c.start && at < c.end);
export function remaining(
  timer: Sleep,
  now: number,
  id: string,
  progress: number,
  duration: number,
  speed: number
) {
  if (timer.kind === 'clock') return Math.max(0, (timer.at - now) / 1000);
  if (timer.id !== id) return 0;
  const target = timer.kind === 'title' ? duration : timer.at;
  return target > 0
    ? Math.max(0, (target - progress) / Math.max(0.25, speed))
    : Infinity;
}
export function loopAt(loop: Loop | undefined, id: string, position: number) {
  if (
    !loop ||
    loop.id !== id ||
    (position >= loop.start - 0.04 && position < loop.end)
  )
    return;
  return loop.start;
}

export function timeCode(value: string) {
  const raw = value.trim().replace(',', '.');
  if (!/^(?:\d{1,5}:){0,2}\d+(?:\.\d{1,3})?$/.test(raw)) return;
  const parts = raw.split(':').map(Number);
  if (parts.slice(1).some((n) => n >= 60)) return;
  const n = parts.reduce((value, part) => value * 60 + part, 0);
  return Number.isFinite(n) && n >= 0 && n <= 31536000 ? n : undefined;
}
export function clockLabel(value: number) {
  const ms = Math.floor((Math.max(0, value) + 0.0004) * 1000);
  const secs = String(Math.floor(ms / 1000) % 60).padStart(2, '0');
  const minutes = String(Math.floor(ms / 60000) % 60).padStart(2, '0');
  const h = Math.floor(ms / 3600000);
  const decimals = String(ms % 1000)
    .padStart(3, '0')
    .replace(/0+$/, '');
  return (
    (h ? h + ':' : '') + minutes + ':' + secs + (decimals ? '.' + decimals : '')
  );
}
export function clipRange(a: string, b: string, duration: number) {
  const start = timeCode(a),
    end = timeCode(b);
  if (
    start === undefined ||
    end === undefined ||
    end - start < 0.25 ||
    (duration > 0 && end > duration + 0.01)
  )
    return;
  return { start, end };
}
export const estimateClip = (
  length: number,
  bytes?: number,
  duration?: number
) =>
  bytes && duration ? Math.max(1, Math.ceil((length * bytes) / duration)) : 0;

const langs: Record<string, string> = {
  fre: 'fr',
  fra: 'fr',
  eng: 'en',
  spa: 'es',
  por: 'pt',
  ger: 'de',
  deu: 'de',
  ita: 'it',
  jpn: 'ja',
  chi: 'zh',
  zho: 'zh',
  kor: 'ko',
  ara: 'ar',
  nld: 'nl',
  dut: 'nl',
  rus: 'ru',
  hin: 'hi',
  pol: 'pl',
  swe: 'sv',
  tur: 'tr',
  ell: 'el',
  gre: 'el',
  heb: 'he',
  tha: 'th',
  fin: 'fi',
  dan: 'da',
  vie: 'vi',
  hun: 'hu',
  ces: 'cs',
  cze: 'cs',
  ukr: 'uk',
  ron: 'ro',
  rum: 'ro'
};
export function langKey(value?: string | null) {
  const tag = value?.toLowerCase().trim().split(/[-_]+/)[0] || '';
  return !/^[a-z]{2,3}$/.test(tag) || tag === 'und' ? '' : (langs[tag] ?? tag);
}
export function preferStream(streams: Stream[], desired: string, fallback = 0) {
  const lang = langKey(desired);
  if (!lang) return { index: fallback, missing: false };
  const at = streams.findIndex((s) => langKey(s.language || s.label) === lang);
  return { index: at < 0 ? fallback : at, missing: at < 0 };
}

/** Undefined means regular playback. A zero fade joins adjacent album tracks. */
export function mixPolicy(
  current: Media,
  next: Media | undefined,
  here: Category,
  there: Category,
  prefs: Mixing,
  sameAlbum: boolean
) {
  if (
    !prefs.enabled ||
    !next ||
    !current.path ||
    !next.path ||
    next.missing ||
    current.missing ||
    current.id === next.id ||
    current.kind !== 'audio' ||
    next.kind !== 'audio' ||
    here !== 'music' ||
    there !== 'music'
  )
    return;
  if (sameAlbum) return 0;
  return Math.max(
    0,
    Math.min(
      12,
      prefs.fade,
      (current.durationSec ?? 36) / 3,
      (next.durationSec ?? 36) / 3
    )
  );
}
export function levelAdjustment(
  mode: GainMode,
  tags: ReplayGain = {},
  analysis?: Loudness
) {
  if (mode === 'off') return 0;
  const requested = mode === 'album' ? tags.album : tags.track;
  const gain = requested ?? analysis?.gain;
  if (!Number.isFinite(gain)) return 0;
  const peak =
    requested != null
      ? mode === 'album'
        ? tags.albumPeak
        : tags.trackPeak
      : analysis?.peak;
  const limit = peak && peak > 0 ? 20 * Math.log10(0.98 / peak) : 12;
  return Math.max(-24, Math.min(12, limit, gain!));
}
