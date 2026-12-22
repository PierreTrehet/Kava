// Regenerate the offline catalogue with npm run runtime:windows -- --platforms.
import catalogue from './platforms.json' with { type: 'json' };

export const engineVersion = catalogue.version;
export type PlatformEntry = {
  id: string;
  name: string;
  broken: boolean;
};

const slugify = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'unknown';

const seen = new Set<string>();

export const PLATFORM_ENTRIES: PlatformEntry[] = catalogue.entries.reduce<
  PlatformEntry[]
>((acc, value) => {
  const broken = /\(currently broken\)$/i.test(value);
  const name = value.replace(/\s*\(CURRENTLY BROKEN\)$/i, '').trim();
  const key = name.toLowerCase();
  if (seen.has(key)) {
    return acc;
  }
  seen.add(key);
  acc.push({
    id: slugify(name),
    name,
    broken
  });
  return acc;
}, []);

const ALPHABETICAL_PLATFORMS = [...PLATFORM_ENTRIES].sort((a, b) =>
  a.name.localeCompare(b.name)
);

export const MAJOR_PLATFORMS = [
  'youtube',
  'instagram',
  'tiktok',
  'twitter',
  'soundcloud',
  'twitch',
  'facebook',
  'vimeo',
  'dailymotion',
  'reddit',
  'bandcamp',
  'linkedin'
].map((id) => ({ id }));

const normalize = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const isSubsequence = (needle: string, haystack: string) => {
  if (!needle) {
    return true;
  }
  let i = 0;
  for (let j = 0; j < haystack.length && i < needle.length; j += 1) {
    if (needle[i] === haystack[j]) {
      i += 1;
    }
  }
  return i === needle.length;
};

// Build the index only when the support dialog is first requested.
const index = PLATFORM_ENTRIES.map((entry) => {
  const normalized = normalize(entry.name);
  return {
    entry,
    normalized,
    parts: normalized.split(' '),
    compact: normalized.replaceAll(' ', '')
  };
});

function distance(a: string, b: string) {
  const row = Array.from({ length: b.length + 1 }, (_, n) => n);
  for (let i = 0; i < a.length; i++) {
    let diagonal = i;
    row[0] = i + 1;
    for (let j = 0; j < b.length; j++) {
      const previous = row[j + 1];
      row[j + 1] = Math.min(
        previous + 1,
        row[j] + 1,
        diagonal + Number(a[i] !== b[j])
      );
      diagonal = previous;
    }
  }
  return row[b.length];
}

function platformTerm(query: string) {
  let value = query.trim().slice(0, 256).toLowerCase();
  if (value === 'x') return 'twitter';
  if (value === 'rss') return 'podcast';
  if (value.includes('.')) {
    try {
      const domain = new URL(
        value.includes('://') ? value : 'https://' + value
      ).hostname.replace(/^www\./, '');
      if (/(^|\.)x\.com$/.test(domain)) return 'twitter';
      if (domain === 'youtu.be' || /(^|\.)youtube\.com$/.test(domain))
        return 'youtube';
      if (
        /(^|\.)(twitter|instagram|tiktok|facebook|vimeo|soundcloud)\.com$/.test(
          domain
        )
      )
        return domain.split('.').at(-2)!;
      if (/(^|\.)twitch\.tv$/.test(domain)) return 'twitch';
      if (value.includes('/')) value = domain;
    } catch {
      /* Plain names containing dots are valid search terms. */
    }
  }
  return normalize(value);
}

export function searchPlatforms(query: string, limit = 30): PlatformEntry[] {
  const term = platformTerm(query);
  if (!term) return query.trim() ? [] : ALPHABETICAL_PLATFORMS.slice(0, limit);
  const tokens = term.split(' ');
  const compact = term.replaceAll(' ', '');
  const tolerance = Math.min(3, Math.max(1, Math.floor(compact.length / 3)));
  const matches = [];
  for (const { entry, normalized, parts, compact: target } of index) {
    let score;
    if (normalized === term) score = 0;
    else if (normalized.startsWith(term)) score = 1;
    else if (normalized.includes(term)) score = 2;
    else if (
      tokens.every((token) => parts.some((part) => part.startsWith(token)))
    )
      score = 3;
    else if (target.length >= compact.length && isSubsequence(compact, target))
      score = 4;
    else if (
      compact.length >= 3 &&
      Math.abs(target.length - compact.length) <= tolerance
    ) {
      const d = distance(target, compact);
      if (d > tolerance) continue;
      score = 5 + d;
    } else continue;
    matches.push({ entry, score });
  }
  return matches
    .sort((a, b) => a.score - b.score)
    .slice(0, limit)
    .map((item) => item.entry);
}
