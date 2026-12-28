import { containsPrivateText } from './shareableText.ts';
import { searchText } from './mediaFormat.ts';
import { stablePage } from './hybrid.ts';
import { clockLabel, timeCode } from './playbackTools.ts';

export type Cue = { start: number; end: number; text: string };
export type CaptionTrack = {
  mediaId: string;
  key: string;
  label: string;
  language?: string;
  cues: Cue[];
  indexed: boolean;
};
export type TrackInfo = Omit<CaptionTrack, 'cues'> & { count: number };
export type CaptionHit = {
  mediaId: string;
  key: string;
  label: string;
  language?: string;
  at: number;
  text: string;
};
export type NoteSource = {
  title: string;
  source?: string | null;
  notes?: string | null;
  marks: { time: number; end?: number; text: string }[];
};

const entity: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  nbsp: ' ',
  quot: '"',
  apos: "'"
};
function plain(line: string) {
  return line
    .replace(/<[^>\n]{0,512}>|\{\\[^}\n]{0,128}\}/g, '')
    .replace(/&(amp|lt|gt|nbsp|quot|apos);/g, (_, key: string) => entity[key])
    .replace(/[\p{Cf}\p{Cc}]/gu, (c) => (c === '\n' ? c : ' '))
    .trim();
}
const limits = () =>
  new Error('Piste trop volumineuse. Maximum 16 Mio et 100 000 sous-titres.');
export const captionTitle = (path: string) =>
  path
    .split(/[\\/]/)
    .at(-1)!
    .replace(/\.(srt|vtt)$/i, '')
    .slice(0, 180);
export function parseCaptions(raw: string): Cue[] {
  if (raw.length > 16 * 1024 * 1024) throw limits();
  if (raw.includes('\0'))
    throw new Error('Encodage incorrect. Choisissez un document UTF-8.');
  const cues: Cue[] = [];
  const stripped = raw
    .replace(/^\ufeff/, '')
    .replace(/\r\n?/g, '\n')
    .trim();
  for (const block of stripped.split(/\n[ \t]*\n+/)) {
    if (/^(?:WEBVTT|NOTE|STYLE|REGION)(?:\s|$)/.test(block)) continue;
    const lines = block.split('\n');
    const i = lines[0].includes('-->') ? 0 : 1;
    const match = lines[i]?.match(
      /^\s*((?:\d{1,4}:)?\d\d:\d\d(?:[.,]\d{1,3})?)\s*-->\s*((?:\d{1,4}:)?\d\d:\d\d(?:[.,]\d{1,3})?)(?:\s.*)?$/
    );
    if (!match) continue;
    const start = timeCode(match[1]),
      end = timeCode(match[2]);
    const text = plain(lines.slice(i + 1).join('\n'));
    if (start === undefined || end === undefined || end <= start || !text)
      continue;
    if (cues.length >= 100000 || text.length > 8000) throw limits();
    cues.push({ start, end, text });
  }
  if (!cues.length)
    throw new Error(
      'Aucun sous-titre lisible. Vérifiez les horaires du fichier SRT ou WebVTT.'
    );
  return cues.sort((a, b) => a.start - b.start);
}
function stamp(seconds: number) {
  const ms = Math.round(seconds * 1000);
  const two = (n: number) => String(Math.floor(n)).padStart(2, '0');
  return (
    two(ms / 3600000) +
    ':' +
    two((ms / 60000) % 60) +
    ':' +
    two((ms / 1000) % 60) +
    '.' +
    String(ms % 1000).padStart(3, '0')
  );
}
export const cueText = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
export const makeVtt = (cues: Cue[]) =>
  'WEBVTT\n\n' +
  cues
    .map(
      (c) => stamp(c.start) + ' --> ' + stamp(c.end) + '\n' + cueText(c.text)
    )
    .join('\n\n') +
  '\n';

export function trackHits(q: string, tracks: CaptionTrack[]) {
  const terms = searchText(q).split(/\s+/).filter(Boolean);
  const first = new Map<string, CaptionHit>();
  const rest: CaptionHit[] = [];
  if (!terms.length) return [];
  for (const { mediaId, key, label, language, cues, indexed } of tracks) {
    if (!indexed) continue;
    for (const c of cues) {
      if (first.size + rest.length >= 250 && first.has(mediaId)) break;
      const str = searchText(c.text);
      if (!terms.every((term) => str.includes(term))) continue;
      const hit = { mediaId, key, label, language, at: c.start, text: c.text };
      if (first.has(mediaId)) rest.push(hit);
      else first.set(mediaId, hit);
      if (first.size === 250) return [...first.values()];
    }
  }
  return [...first.values(), ...rest].slice(0, 250);
}

export function captionTime(start: number, delay = 0) {
  return Math.max(0, start + (Number.isFinite(delay) ? delay : 0));
}

/** A notes file should never pick up a local address or a session in an embedded link. */
export function safeShare(value?: string | null) {
  const page = stablePage(value);
  if (!page) return null;
  const url = new URL(page);
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (
    !host.includes('.') ||
    host.includes(':') ||
    /^\d+[.0-9]+$/.test(host) ||
    /\.(?:localhost|local|internal|lan|intranet|home|arpa|onion)$/.test(host) ||
    /(?:^|\/)[A-Za-z0-9_-]{60,}(?:\/|$)/.test(url.pathname)
  )
    return null;
  url.hash = '';
  return url.href;
}
function publicLines(value: string) {
  return value
    .split(/\r?\n/)
    .filter((line) => !containsPrivateText(line))
    .map((line) =>
      line
        .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
        .replaceAll('<', '‹')
        .replaceAll('>', '›')
    )
    .join('\n')
    .trim();
}
export function noteSheet(
  data: NoteSource,
  format: 'md' | 'txt',
  addLink: boolean,
  headings = { title: 'Notes de lecture', marks: 'Repères' }
) {
  const markdown = format === 'md';
  const clean = (s: string) => {
    const plain = publicLines(s);
    return markdown ? plain.replace(/([\\[\]*_!~\x60#|])/g, '\\$1') : plain;
  };
  const lines = [
    (markdown ? '# ' : '') + (clean(data.title) || headings.title)
  ];
  if (addLink) {
    const page = safeShare(data.source);
    if (page) lines.push('', markdown ? '<' + page + '>' : page);
  }
  const notes = clean(data.notes || '');
  if (notes) lines.push('', notes);
  if (data.marks.length)
    lines.push('', (markdown ? '## ' : '') + headings.marks, '');
  for (const m of [...data.marks].sort((a, b) => a.time - b.time)) {
    const time = clockLabel(m.time) + (m.end ? ' – ' + clockLabel(m.end) : '');
    lines.push(
      (markdown ? '- ' : '') + time + '  ' + (clean(m.text) || 'Passage')
    );
  }
  return lines.join('\n') + '\n';
}
