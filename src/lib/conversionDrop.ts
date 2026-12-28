// The renderer deals in opaque selection ids. WebView2 sends the original
// File objects directly to the native host. No text path grants access.
export type DropItem = {
  id: string;
  name: string;
  kind: 'audio' | 'video';
  bytes: number;
  durationSec?: number;
  known: boolean;
  folder?: string;
};
export type DropDestinations = Record<
  'audio' | 'video',
  { path: string; available?: number | null }
>;
export type DropStatus = {
  checked: number;
  total: number;
  folders: string[];
  skipped: number;
  duplicates: number;
  truncated: boolean;
  items?: DropItem[];
  destinations?: DropDestinations;
  error?: string;
};
export type DropReceipt = {
  media: (DropItem & { path: string })[];
  copied: number;
  skipped: number;
  failed: number;
};
export type DropAction = 'play' | 'convert' | 'copy';

export function acceptsFiles(event: DragEvent) {
  return (
    event.isTrusted === true &&
    event.dataTransfer?.types.includes('Files') === true
  );
}
export function presentItems(items: DropItem[], selected: Set<string>) {
  return items.filter((item) => selected.has(item.id));
}

export function dropCost(items: DropItem[], folders: DropDestinations) {
  const groups = new Map<
    string,
    { bytes: number; available?: number | null }
  >();
  const directories = new Set<string>();
  let count = 0,
    bytes = 0;
  for (const item of items) {
    if (item.known) continue;
    const folder = folders[item.kind];
    const volume = folder.path.slice(0, 2).toLowerCase();
    directories.add(folder.path);
    const total = groups.get(volume) ?? {
      bytes: 0,
      available: folder.available
    };
    total.bytes += item.bytes;
    groups.set(volume, total);
    bytes += item.bytes;
    count++;
  }
  const volumes = Array.from(groups.values());
  return {
    count,
    bytes,
    destinations: [...directories],
    insufficient: volumes.some(
      (v) =>
        v.available != null &&
        v.available < v.bytes + Math.floor(v.bytes / 20) + 8 * 1024 * 1024
    ),
    unknown: volumes.some((v) => v.available == null)
  };
}
