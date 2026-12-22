import { useSyncExternalStore } from 'react';
import { create } from 'zustand';
import catalogue from '@/data/platforms.json' with { type: 'json' };
import {
  serviceForUrl,
  extractorForUrl,
  serviceForExtractor,
  serviceByHost
} from '@/data/platformIndex';
import { invokeCommand } from '@/lib/invokeCommand';
import { isTauriApp } from '@/lib/tauri';
import { hasPlatformEngine } from '@/lib/platformChecks';
import {
  fresh,
  readCatalogue,
  type Capability,
  type CheckResult,
  type Evidence,
  type Observation,
  type Outcome
} from '@/lib/platformHealth';

type State = Capability & {
  busy: boolean;
  localFailed: boolean;
  remoteFailed: boolean;
  recognition?: CheckResult['recognition'];
  probing: boolean;
  autoProbe: boolean;
  lastProbe?: number;
  passed?: string[];
};
const archiveKey = 'kava.services.v1';
const embedded = readCatalogue(catalogue.entries);
const maxAge = 48 * 3600000;
export const samples = ['youtube', 'twitter', 'instagram'] as const;
const automaticKey = 'kava.samples.enabled';
function autoProbeEnabled() {
  try {
    return localStorage.getItem(automaticKey) === 'true';
  } catch {
    return false;
  }
}
function restore(): Pick<
  Capability,
  'observed' | 'publisher' | 'publisherTime'
> & { lastProbe?: number; passed?: string[] } {
  const observed: Observation = Object.create(null);
  const publisher = new Set<string>();
  let lastProbe: number | undefined;
  let passed: string[] | undefined;
  try {
    const value = JSON.parse(localStorage.getItem(archiveKey) ?? 'null');
    const now = Date.now();
    if (value && hasPlatformEngine()) {
      lastProbe = fresh(value.lastProbe, now, 'probe') || undefined;
      if (lastProbe && Array.isArray(value.passed))
        passed = samples.filter((name) => value.passed.includes(name));
      for (const [key, events] of Object.entries(value.observed ?? {})) {
        if (
          !(serviceForExtractor(key) || serviceByHost(key)?.domain === key) ||
          !events ||
          typeof events !== 'object'
        )
          continue;
        const clean: Evidence = {};
        for (const type of [
          'probe',
          'analysis',
          'download',
          'failure',
          'transferFailure'
        ] as const) {
          const time = fresh((events as Evidence)[type], now, type);
          if (time) clean[type] = time;
        }
        if (Object.keys(clean).length) observed[key] = clean;
      }
      const time = value.publisherTime;
      if (
        typeof time === 'number' &&
        time <= now &&
        now - time < maxAge &&
        Array.isArray(value.publisher)
      ) {
        for (const id of value.publisher)
          if (typeof id === 'string' && embedded.supported.has(id))
            publisher.add(id);
        return { observed, publisher, publisherTime: time, lastProbe, passed };
      }
    }
  } catch {
    /* Corrupt or unavailable storage must not block the app. */
  }
  return { observed, publisher, lastProbe, passed };
}
export const usePlatformHealth = create<State>(() => ({
  ...embedded,
  ...restore(),
  busy: false,
  probing: false,
  autoProbe: autoProbeEnabled(),
  localFailed: false,
  remoteFailed: false
}));
function persist() {
  const { observed, publisher, publisherTime, lastProbe, passed } =
    usePlatformHealth.getState();
  try {
    // Only a service type and the time of each outcome, never the pasted URL or title.
    localStorage.setItem(
      archiveKey,
      JSON.stringify({
        observed,
        publisher: [...publisher],
        publisherTime,
        lastProbe,
        passed
      })
    );
  } catch {
    /* Allow the check to work in memory. */
  }
}
async function localCheck<T>(key: 'check' | 'offline' | 'samples'): Promise<T> {
  const result = await fetch('/__kava/' + key, {
    method: 'POST',
    credentials: 'omit',
    redirect: 'error',
    headers: { 'X-Kava-Check': 'local' },
    signal: AbortSignal.timeout(35000)
  });
  if (!result.ok) throw new Error('Local verification unavailable');
  return result.json();
}
let ongoing: Promise<void> | undefined;
let attempted = false;
export function checkPlatforms(remote: boolean, manual = false) {
  if (!hasPlatformEngine()) return Promise.resolve();
  if (ongoing) return ongoing;
  if (!manual && attempted) return Promise.resolve();
  attempted = true;
  usePlatformHealth.setState({ busy: true });
  ongoing = (
    isTauriApp()
      ? invokeCommand<CheckResult>('system_check_platforms', { remote })
      : localCheck<CheckResult>(remote ? 'check' : 'offline')
  )
    .then((result) => {
      const now = Date.now();
      const valid =
        Array.isArray(result.installed) && result.installed.length > 500;
      const catalogueUpdate = valid
        ? {
            ...readCatalogue(result.installed!),
            localTime: now,
            recognition: result.recognition,
            unmatched: new Set(result.recognition?.unmatched ?? [])
          }
        : {};
      const published =
        remote && Array.isArray(result.incidents)
          ? { publisher: new Set(result.incidents), publisherTime: now }
          : {};
      usePlatformHealth.setState({
        ...catalogueUpdate,
        ...published,
        localFailed: !valid,
        remoteFailed: remote && !Array.isArray(result.incidents)
      });
      persist();
    })
    .catch(() => {
      usePlatformHealth.setState({ localFailed: true, remoteFailed: remote });
    })
    .finally(() => {
      ongoing = undefined;
      usePlatformHealth.setState({ busy: false });
    });
  return ongoing;
}

export function recordServiceUse(url: string, outcome: Outcome) {
  if (!isTauriApp()) return;
  const service = serviceForUrl(url);
  if (!service) return;
  const key = extractorForUrl(service, url) ?? service.domain;
  if (!key) return;
  const { observed } = usePlatformHealth.getState();
  const last = observed[key] ?? {};
  const now = Date.now();
  const previous = last[outcome];
  if (
    previous &&
    now - previous < 1000 &&
    Math.max(last.failure ?? 0, last.transferFailure ?? 0) < previous
  )
    return;
  const events = { ...last, [outcome]: now };
  if (outcome === 'analysis' || outcome === 'download') delete events.failure;
  if (outcome === 'download') delete events.transferFailure;
  usePlatformHealth.setState({ observed: { ...observed, [key]: events } });
  persist();
}

let historyChecked = false;
// Only replay recent successes. Last edit time can change on a folder move,
// so creation is used as the conservative lower bound for historical records.
export function restoreCompletedChecks(
  jobs: ReadonlyArray<{
    state: string;
    url: string;
    webpage_url?: string;
    created_at: string;
  }>
) {
  if (historyChecked || !isTauriApp()) return;
  historyChecked = true;
  const observed = { ...usePlatformHealth.getState().observed };
  let changed = false;
  const now = Date.now();
  for (const job of jobs) {
    if (job.state !== 'done') continue;
    const time = fresh(Date.parse(job.created_at), now, 'download');
    if (!time) continue;
    const url = job.webpage_url || job.url;
    const service = serviceForUrl(url);
    if (!service) continue;
    const key = extractorForUrl(service, url) ?? service.domain;
    if (time > (observed[key]?.download ?? 0)) {
      observed[key] = { ...observed[key], download: time };
      changed = true;
    }
  }
  if (changed) {
    usePlatformHealth.setState({ observed });
    persist();
  }
}

export function setAutomaticProbes(enabled: boolean) {
  usePlatformHealth.setState({ autoProbe: enabled });
  try {
    localStorage.setItem(automaticKey, String(enabled));
  } catch {
    /* current session only */
  }
}
export async function probePlatforms(automatic = false) {
  const { probing, autoProbe, lastProbe } = usePlatformHealth.getState();
  if (
    !hasPlatformEngine() ||
    probing ||
    (automatic && (!autoProbe || fresh(lastProbe, Date.now(), 'probe')))
  )
    return;
  usePlatformHealth.setState({ probing: true });
  const response = await (
    isTauriApp()
      ? invokeCommand<string[] | null>('system_probe_platforms')
      : localCheck<string[]>('samples')
  ).catch(() => null);
  const passed = samples.filter(
    (key) => Array.isArray(response) && response.includes(key)
  );
  const now = Date.now();
  const observed = { ...usePlatformHealth.getState().observed };
  for (const key of samples) {
    if (passed.includes(key)) observed[key] = { ...observed[key], probe: now };
    else if (observed[key]?.probe) {
      observed[key] = { ...observed[key] };
      delete observed[key].probe;
    }
  }
  usePlatformHealth.setState({
    probing: false,
    lastProbe: now,
    passed,
    observed
  });
  persist();
}

// All visible status labels share a single clock. Expire old observations even
// in an open dialog without polling when there is no status surface on screen.
let clock = Date.now();
const readTime = () => clock;
const ticks = new Set<() => void>();
let timer: number | undefined;
function tick() {
  clock = Date.now();
  for (const notify of ticks) notify();
}
usePlatformHealth.subscribe(tick);
function subscribeTime(notify: () => void) {
  if (!ticks.size) {
    clock = Date.now();
    timer = window.setInterval(tick, 60_000);
  }
  ticks.add(notify);
  return () => {
    ticks.delete(notify);
    if (!ticks.size) window.clearInterval(timer);
  };
}
export function usePlatformTime() {
  return useSyncExternalStore(subscribeTime, readTime);
}
