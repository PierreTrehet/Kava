import { isTauriApp } from '@/lib/tauri';
import type { DownloadJob } from '@/lib/ipc';
import type { Outcome } from './platformHealth';

// The demo can opt into real diagnostics only when served by our
// local preview. Demo analyses and simulated downloads never count.
export function hasPlatformEngine() {
  return (
    isTauriApp() ||
    (location.hostname === '127.0.0.1' &&
      document
        .querySelector('meta[name="kava-platform-preview"]')
        ?.getAttribute('content') === 'local')
  );
}

// A queue with thousands of items should not wait for the directory, its
// search data or the status cache before it can render the first row.
type Health = typeof import('@/store/platformHealthStore');
function schedule(work: (health: Health) => void | Promise<void>) {
  if (!hasPlatformEngine()) return;
  void import('@/store/platformHealthStore').then(work).catch(() => {
    // Optional status information should never interrupt a transfer.
    console.warn('Platform check unavailable');
  });
}
export function checkPlatforms(remote: boolean) {
  schedule((health) => health.checkPlatforms(remote));
}
export function probeOnStartup() {
  schedule((health) => health.probePlatforms(true));
}
export function restoreCompletedChecks(jobs: ReadonlyArray<DownloadJob>) {
  if (isTauriApp() && jobs.length)
    schedule((health) => health.restoreCompletedChecks(jobs));
}
export function recordServiceUse(url: string, outcome: Outcome) {
  if (isTauriApp()) schedule((health) => health.recordServiceUse(url, outcome));
}
