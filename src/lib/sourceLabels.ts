export const UNKNOWN_SOURCE_LABEL = 'Inconnue';

// The full catalogue belongs to the support dialog. Do not import, sort and
// scan it just to display a host for every row in the download queue.
const labels = new Map<string, string>([
  ['youtube', 'YouTube'],
  ['youtube.com', 'YouTube'],
  ['youtu.be', 'YouTube'],
  ['youtube-nocookie.com', 'YouTube'],
  ['soundcloud', 'SoundCloud'],
  ['soundcloud.com', 'SoundCloud'],
  ['tiktok', 'TikTok'],
  ['tiktok.com', 'TikTok'],
  ['twitch', 'Twitch'],
  ['twitch.tv', 'Twitch'],
  ['instagram', 'Instagram'],
  ['instagram.com', 'Instagram'],
  ['x', 'X'],
  ['x.com', 'X'],
  ['twitter', 'X'],
  ['twitter.com', 'X'],
  ['vimeo', 'Vimeo'],
  ['vimeo.com', 'Vimeo'],
  ['linkedin', 'LinkedIn'],
  ['linkedin.com', 'LinkedIn'],
  ['dailymotion', 'Dailymotion'],
  ['dailymotion.com', 'Dailymotion'],
  ['dai.ly', 'Dailymotion'],
  ['facebook', 'Facebook'],
  ['facebook.com', 'Facebook'],
  ['fb.watch', 'Facebook'],
  ['bandcamp', 'Bandcamp'],
  ['bandcamp.com', 'Bandcamp'],
  ['rss', 'Podcast RSS']
]);

export function detectSourceLabelFromUrl(url?: string | null): string {
  if (!url) return UNKNOWN_SOURCE_LABEL;
  try {
    const { hostname, protocol } = new URL(url);
    if (protocol !== 'https:' && protocol !== 'http:')
      return UNKNOWN_SOURCE_LABEL;
    const host = hostname
      .toLowerCase()
      .replace(/^www\./, '')
      .replace(/\.$/, '');
    // Only the hostname identifies the provider. Query text and paths can
    // contain arbitrary names and must not be treated as platform labels.
    return (
      labels.get(host) ??
      labels.get(host.split('.').slice(-2).join('.')) ??
      host
    );
  } catch {
    return UNKNOWN_SOURCE_LABEL;
  }
}

export function resolveSourceLabel(
  source?: string | null,
  url?: string | null
): string {
  const name = source?.trim();
  if (!name || /^(unknown|generic)$/i.test(name))
    return detectSourceLabelFromUrl(url);
  return labels.get(name.toLowerCase()) ?? name;
}

const knownPlatforms = {
  YouTube: 'youtube',
  SoundCloud: 'soundcloud',
  TikTok: 'tiktok',
  Twitch: 'twitch',
  Instagram: 'instagram',
  X: 'twitter',
  'Podcast RSS': 'rss'
} as const;

// Use the same provider for a freshly completed job, a saved entry and a
// rescanned file. Old records may lack the display name, or only have a URL.
export function librarySource(
  source?: string | null,
  url?: string | null,
  previous?: string | null
) {
  const fallback = previous?.trim();
  let sourceLabel = resolveSourceLabel(source, url);
  if (
    sourceLabel === UNKNOWN_SOURCE_LABEL &&
    fallback &&
    !/^(unknown|inconnu[e]?|generic)$/i.test(fallback)
  ) {
    sourceLabel = resolveSourceLabel(fallback);
  }
  const id = Object.hasOwn(knownPlatforms, sourceLabel)
    ? knownPlatforms[sourceLabel as keyof typeof knownPlatforms]
    : 'unknown';
  return { source: id, sourceLabel } as const;
}

/** Keep source filters identical in the library and conversion picker. */
export function sourceOf(entry: {
  source: string;
  sourceLabel?: string;
  webpageUrl?: string;
}) {
  if (entry.source && entry.source !== 'unknown') return entry.source;
  const label = entry.sourceLabel?.trim();
  return label && !/^(unknown|inconnue?|generic)$/i.test(label)
    ? label
    : resolveSourceLabel(entry.source, entry.webpageUrl);
}
