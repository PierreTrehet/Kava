import type { AnalyzeMeta } from '../pages/Downloads/types.ts';
import type { MediaFormat } from './ipc.ts';
import type { Link } from './onlineMedia.ts';
import { blockedEntry, collectionSources } from './collections.ts';
import { stablePage } from './hybrid.ts';

export function supportsLinkType(formats: MediaFormat[], kind: Link['kind']) {
  return formats.some(
    (f) => !f.isDrm && (f.kind === 'progressive' || f.kind === kind)
  );
}

// Classify repeated URLs before removing unplayable entries. The second clip
// is still the second one if the source withdrew the first or blocked its audio.
export function repairChoices(
  target: string,
  data: AnalyzeMeta,
  kind: Link['kind']
): Link[] {
  const rows =
    data.playlist?.entries.map((entry, i) => ({ entry, key: String(i) })) ?? [];
  return collectionSources(target, rows).flatMap(({ entry }) => {
    if (
      blockedEntry(entry) ||
      (entry.formats?.length && !supportsLinkType(entry.formats, kind))
    )
      return [];
    const own = stablePage(entry.url);
    const child = own && own !== target;
    if (!child && (!entry.index || entry.index < 1)) return [];
    return [
      {
        url: child ? own : target,
        part: child ? undefined : entry.index,
        title: entry.title,
        uploader: entry.uploader || data.uploader,
        durationSec: entry.duration,
        kind,
        videoId: entry.videoId || undefined
      }
    ];
  });
}
