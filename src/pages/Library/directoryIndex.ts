const labels = {
  pending: 'link.indexPending',
  scanning: 'link.indexScanning',
  ready: 'link.indexReady',
  changed: 'link.indexChanged',
  offline: 'link.indexOffline',
  partial: 'link.indexPartial',
  failed: 'link.indexFailed'
} as const;
export type DirectoryStatus = {
  id: string;
  name: string;
  nameKey?: 'link.audio' | 'link.video' | 'link.mixed' | null;
  path: string;
  state: keyof typeof labels;
  watched: boolean;
  available: number;
  missing: number;
  passes: number;
  checkedAt?: string | null;
  durationMs?: number | null;
  problem?: string | null;
};
export const indexState = (state: DirectoryStatus['state']) => labels[state];
export const shouldRefreshIndex = (rows: DirectoryStatus[]) =>
  rows.some((row) => row.state === 'changed') &&
  !rows.some((row) => row.state === 'scanning');
export function indexTotals(rows: DirectoryStatus[]) {
  let available = 0,
    missing = 0,
    issues = 0,
    changed = 0;
  for (const row of rows) {
    available += row.available;
    missing += row.missing;
    if (row.state === 'changed') changed++;
    if (
      row.state === 'failed' ||
      row.state === 'offline' ||
      row.state === 'partial'
    )
      issues++;
  }
  return { available, missing, issues, changed };
}
