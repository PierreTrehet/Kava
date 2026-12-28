import type { LibraryEntry } from '../store/libraryStore.ts';
import { estimateClip, langKey, type Span } from './playbackTools.ts';

const extensions = new Set(
  'mp3 m4a aac flac wav ogg opus wma aiff aif alac oga mka m4b mp4 mkv webm mov avi wmv m4v flv mpg mpeg ts 3gp ogv'.split(
    ' '
  )
);
export function archiveName(name: string, extension: string) {
  const base = /^(?:[a-z]:[\\/]|\\\\|\/)/i.test(name)
    ? (name.split(/[\\/]/).at(-1) ?? '')
    : name;
  return (
    (base
      .replace(/[<>:"/\\|?*\p{Cc}]/gu, ' ')
      .replace(/\s+/g, ' ')
      .slice(0, 120)
      .replace(/[ .]+$/g, '')
      .trim() || 'Kava') +
    ' - extrait.' +
    extension
  );
}
export function estimateExcerpt(
  entry: LibraryEntry,
  span: Span,
  exact: boolean
) {
  if (
    !entry.path ||
    entry.missing ||
    entry.preview ||
    !(span.start >= 0 && span.end - span.start >= 0.25) ||
    !Number.isFinite(span.end) ||
    (entry.durationSec && span.end > entry.durationSec + 0.1)
  )
    return;
  const original = entry.path.split('.').at(-1)?.toLowerCase() ?? '';
  if (!extensions.has(original)) return;
  const ext = exact ? (entry.kind === 'video' ? 'mp4' : 'm4a') : original;
  return {
    ext,
    name: archiveName(entry.title, ext),
    size: exact
      ? 0
      : estimateClip(span.end - span.start, entry.sizeBytes, entry.durationSec)
  };
}
export function speechBudget(duration: number, ready: boolean) {
  const download = ready ? 0 : 147951465 + 9168428;
  const undetermined = !duration || duration < 0;
  const seconds = undetermined ? 3600 : duration;
  const total = download + 64 * 1024 * 1024 + Math.ceil(seconds * 32000);
  return {
    download,
    total,
    undetermined,
    fast: Math.max(1, Math.ceil(seconds * 0.08)),
    slow: Math.max(3, Math.ceil(seconds * 0.8))
  };
}
export const speechLanguages = [
  'fr',
  'en',
  'es',
  'pt',
  'de',
  'it',
  'nl',
  'ru',
  'ar',
  'zh',
  'ja',
  'ko',
  'hi',
  'pl',
  'tr',
  'sv',
  'uk',
  'he',
  'vi',
  'el',
  'da',
  'fi',
  'no',
  'ca',
  'ro',
  'hu',
  'cs',
  'th',
  'id',
  'bn',
  'ta',
  'ur',
  'fa',
  'sw',
  'ms',
  'cy',
  'eu',
  'gl',
  'is'
];
export function speechLanguage(raw: string) {
  const key = langKey(raw);
  return speechLanguages.includes(key) ? key : 'auto';
}
