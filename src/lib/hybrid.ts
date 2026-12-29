/** Identity belongs to a source, a specific part and a media kind, never to a title. */
type Entry = {
  id: string;
  kind: 'audio' | 'video';
  webpageUrl?: string | null;
  videoId?: string | null;
  part?: number | null;
  path?: string | null;
  savedLink?: boolean;
  phoneStream?: { peer: string };
  missing?: boolean;
};

type Playback = Pick<
  Entry,
  'path' | 'savedLink' | 'missing' | 'webpageUrl' | 'phoneStream'
>;
export const isRemote = (item: Playback) =>
  !!item.phoneStream ||
  !!((!item.path || item.missing) && item.savedLink && item.webpageUrl);
export const canPlay = (item?: Playback | null) =>
  !!item && ((!!item.path && !item.missing) || isRemote(item));

export function stablePage(raw?: string | null) {
  if (!raw || raw.length > 8192 || /\p{Cc}/u.test(raw)) return null;
  try {
    const url = new URL(raw);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password)
      return null;
    const host = url.hostname.replace(/\.$/, '');
    if (
      /(^|\.)(googlevideo\.com|fbcdn\.net|cdninstagram\.com|video\.twimg\.com)$/.test(
        host
      )
    )
      return null;
    const sensitive = (fields: URLSearchParams) =>
      [...fields].some(
        ([k, v]) =>
          v.length > 160 ||
          (v.startsWith('eyJ') && v.includes('.')) ||
          /token|signature|expire|expiry|credential|x-amz|x-goog|accesskey|apikey|sessionid|hashkey/i.test(
            k
          ) ||
          k
            .split(/[-_]/)
            .some((part) =>
              /^(key|sig|auth|jwt|hash|session|secret|policy|pass|password|ticket|csrf|hdnts|hdntl|hmac|access|e|exp)$/i.test(
                part
              )
            )
      );
    if (
      sensitive(url.searchParams) ||
      sensitive(new URLSearchParams(url.hash.slice(1).split('?').at(-1))) ||
      decodeURIComponent(url.pathname)
        .split('/')
        .some((x) =>
          /^(token|auth|session|signature|expire|expires|private|access_token)(=|$)/i.test(
            x
          )
        )
    )
      return null;
    for (const name of [...url.searchParams.keys()]) {
      if (/^(?:utm_|fbclid$|gclid$|igsh(?:id)?$|mc_cid$|mc_eid$)/i.test(name))
        url.searchParams.delete(name);
    }
    if (url.hash.includes('token=')) return null;
    if (/^#t=/.test(url.hash)) url.hash = '';
    const id =
      host === 'youtu.be'
        ? url.pathname.split('/')[1]
        : /(^|\.)youtube\.com$/.test(host)
          ? url.pathname === '/watch'
            ? url.searchParams.get('v')
            : /^\/(?:shorts|live|embed)\//.test(url.pathname)
              ? url.pathname.split('/')[2]
              : undefined
          : undefined;
    if (id && /^[\w-]{11}$/.test(id))
      return 'https://www.youtube.com/watch?v=' + id;
    return url.href;
  } catch {
    return null;
  }
}

export function matchCopy<T extends Entry>(
  items: readonly T[],
  wanted: Pick<Entry, 'kind' | 'webpageUrl' | 'part' | 'videoId'>
): T | undefined {
  const page = stablePage(wanted.webpageUrl);
  if (!page) return;
  return items.find((i) => {
    if (i.kind !== wanted.kind || !canPlay(i)) return false;
    // A numbered player can move. Never match it on the former position
    // alone, including when an older entry has no source identifier.
    if (
      wanted.videoId?.startsWith('kava-html5-v1-') ||
      i.videoId?.startsWith('kava-html5-v1-')
    ) {
      return i.videoId === wanted.videoId && stablePage(i.webpageUrl) === page;
    }
    if (
      wanted.videoId &&
      i.videoId &&
      i.videoId !== i.id &&
      wanted.videoId !== i.videoId
    )
      return false;
    if (
      (i.part ?? 0) !== (wanted.part ?? 0) &&
      !(
        /instagram\.com\/stories\//.test(page) &&
        !!i.videoId &&
        i.videoId === wanted.videoId
      )
    )
      return false;
    return stablePage(i.webpageUrl) === page;
  });
}

type Size = { filesize?: number | null; filesizeApprox?: number | null };
export function estimateSelection(items: Size[]) {
  let bytes = 0,
    unknown = 0,
    approximate = false;
  for (const item of items) {
    const value = item.filesize || item.filesizeApprox;
    if (value && value > 0 && Number.isFinite(value)) {
      bytes += Math.ceil(value);
      if (!item.filesize) approximate = true;
    } else unknown++;
  }
  return { bytes, unknown, approximate };
}

type Candidate = {
  height?: number;
  isDrm?: boolean;
  videoOnly?: boolean;
  kind?: string;
  abr?: number;
  tbr?: number;
  displayExt?: string;
};
export type Fallback = 'strict' | 'lower' | 'nearest';
export function chooseHeight<T extends Candidate>(
  formats: T[],
  target: number,
  fallback: Fallback
) {
  const valid = formats.filter(
    (f) => !f.isDrm && f.height && f.height > 0 && f.kind !== 'audio'
  );
  const exact = valid.find((f) => f.height === target);
  if (exact || fallback === 'strict') return exact;
  const sorted = valid.sort((a, b) => a.height! - b.height!);
  if (fallback === 'lower')
    return sorted.filter((f) => f.height! < target).at(-1) ?? sorted[0];
  return sorted.sort(
    (a, b) => Math.abs(a.height! - target) - Math.abs(b.height! - target)
  )[0];
}
