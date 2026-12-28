import { stablePage } from './hybrid.ts';

// A repeated save reuses the page through its stable identity. An explicit
// attachment is reserved for a local recording that has no link yet.
export function episodeAttachment(item?: {
  id: string;
  savedLink?: boolean;
  path: string;
  missing?: boolean;
}) {
  return item?.path && !item.missing && !item.savedLink ? item.id : undefined;
}

type Entry = {
  url: string;
  title: string;
  guid?: string;
  creator?: string;
  seconds?: number;
};
export type Episode = Omit<Entry, 'guid'> & {
  key: string;
  discovered: number;
  queued?: boolean;
};
export type Subscription = {
  url: string;
  label: string;
  mode: 'rss' | 'channel';
  kind: 'audio' | 'video';
  cap: number;
  episodes: Episode[];
  dismissed: string[];
  updated?: number;
  failed?: boolean;
  automatic?: boolean;
  retryAt?: number;
};
function publicPage(raw: string) {
  const stable = stablePage(raw);
  if (!stable) return;
  const { hostname, port } = new URL(stable);
  if (
    !hostname.includes('.') ||
    port ||
    /(?:\.local|\.lan|\.internal|\.localhost|\.home\.arpa)\.?$/i.test(hostname)
  )
    return;
  if (
    /^(?:(?:0|10|127|192\.168|169\.254|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])|2(?:2[4-9]|[3-5]\d))\.)/.test(
      hostname
    )
  )
    return;
  return stable;
}
// Feed metadata is publisher supplied. A private enclosure URL can also
// turn up in a title, the author or an identifier. Store labels only.
function label(value: string | undefined, limit: number) {
  const text = (value ?? '')
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return /(?:\b(?:https?|ftp|file|content|blob|data):|www\.|\\\\|[a-z]:[\\/]|bearer\s+|(?:cookie|authorization|token|secret|access[_-]?key|jwt|password|session(?:id)?|signature|credential|auth|sig|expires)\s*[:=])/i.test(
    text
  )
    ? ''
    : text.slice(0, limit);
}
export function safeEpisode(input: Entry) {
  const url = publicPage(input.url);
  if (!url || url.length > 2048) return;
  const guid = label(input.guid, 161);
  const key = guid && /^[A-Za-z0-9_.:-]{1,160}$/.test(guid) ? guid : url;
  return {
    url,
    key,
    title: label(input.title, 400) || 'Sans titre',
    creator: label(input.creator, 256) || undefined,
    seconds: input.seconds
  };
}

export function mergeSource(
  current: Subscription,
  entries: Entry[],
  now = Date.now()
): Subscription {
  const prior = new Map(current.episodes.map((e) => [e.key, e]));
  const byUrl = new Map(current.episodes.map((e) => [e.url, e]));
  const seen = new Set(current.dismissed),
    urls = new Set<string>();
  const episodes: Episode[] = [];
  for (const row of entries) {
    const next = safeEpisode(row);
    if (!next || seen.has(next.key) || seen.has(next.url) || urls.has(next.url))
      continue;
    const old = prior.get(next.key) ?? byUrl.get(next.url);
    if (old) {
      seen.add(old.key);
      urls.add(old.url);
    }
    seen.add(next.key);
    urls.add(next.url);
    episodes.push({
      ...next,
      queued: old?.queued,
      discovered: old?.discovered ?? now
    });
  }
  for (const old of current.episodes)
    if (!seen.has(old.key) && !urls.has(old.url)) episodes.push(old);
  return {
    ...current,
    label: label(current.label, 180) || new URL(current.url).hostname,
    updated: now,
    failed: false,
    retryAt: undefined,
    episodes: episodes.slice(0, 500)
  };
}
export function autoCandidates(
  source: Subscription,
  existing: string[],
  now: number
) {
  const previous = new Set(existing.map((v) => stablePage(v)));
  return source.episodes
    .filter((e) => !e.queued && !previous.has(e.url) && e.discovered === now)
    .slice(0, Math.min(Math.max(source.cap, 0), 5));
}
export function removeFromInbox(
  source: Subscription,
  key: string
): Subscription {
  const url = source.episodes.find((e) => e.key === key)?.url;
  const dismissed = new Set([...source.dismissed, key]);
  if (url) dismissed.add(url);
  return {
    ...source,
    episodes: source.episodes.filter((e) => e.key !== key),
    dismissed: [...dismissed].slice(-1000)
  };
}

export function parseSyndication(text: string, url: string) {
  if (/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(text))
    throw new Error('Source XML externe refusée.');
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (
    doc.getElementsByTagName('parsererror').length ||
    !['rss', 'feed', 'rdf'].includes(
      doc.documentElement.localName.toLowerCase()
    )
  )
    throw new Error('Flux RSS ou Atom illisible.');
  const channel = doc.getElementsByTagName('channel')[0] ?? doc.documentElement;
  const value = (node: Element, key: string) =>
    [...node.children].find((c) => c.localName === key)?.textContent?.trim() ??
    '';
  const label = value(channel, 'title').replace(/\s+/g, ' ').slice(0, 180);
  const rows = [
    ...doc.getElementsByTagNameNS('*', 'item'),
    ...doc.getElementsByTagNameNS('*', 'entry')
  ].slice(0, 500);
  const entries: Entry[] = [];
  for (const node of rows) {
    const tags = [...node.children];
    const enclosure = tags.find(
      (n) =>
        (n.localName === 'enclosure' ||
          n.getAttribute('rel') === 'enclosure' ||
          (n.localName === 'content' && n.hasAttribute('url'))) &&
        !n.getAttribute('type')?.startsWith('image/')
    );
    const href =
      enclosure?.getAttribute('url') ||
      enclosure?.getAttribute('href') ||
      tags
        .find((n) => n.localName === 'link' && n.getAttribute('href'))
        ?.getAttribute('href') ||
      value(node, 'link');
    if (!href) continue;
    try {
      const raw = value(node, 'duration');
      const seconds = raw
        .split(':')
        .reduce((sum, t) => sum * 60 + Number(t), 0);
      entries.push({
        url: new URL(href, url).href,
        title: value(node, 'title'),
        creator: value(node, 'author') || label,
        seconds:
          seconds > 0 && Number.isFinite(seconds)
            ? Math.round(seconds)
            : undefined,
        guid: value(node, 'guid') || value(node, 'id')
      });
    } catch {
      /* Ignore a malformed entry while retaining its neighbours. */
    }
  }
  return { label, entries };
}
