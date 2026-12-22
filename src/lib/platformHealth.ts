import type { Service } from '@/data/platformIndex';

export type CheckResult = {
  installed: string[] | null;
  incidents: string[] | null;
  recognition?: {
    matched: number;
    embedded: number;
    unmatched: string[];
  } | null;
};
export type Outcome =
  'probe' | 'analysis' | 'download' | 'failure' | 'transferFailure';
export type Evidence = Partial<Record<Outcome, number>>;
export type ServiceState = 'tested' | 'watch' | 'down' | 'supported';
export type Signal = {
  status: ServiceState;
  reason:
    | Outcome
    | 'partial'
    | 'unavailable'
    | 'known'
    | 'missing'
    | 'patternChanged';
  time?: number;
};
export type Observation = Record<string, Evidence>;
export type Capability = {
  supported: Set<string>;
  broken: Set<string>;
  publisher: Set<string>;
  unmatched?: Set<string>;
  localTime?: number;
  publisherTime?: number;
  observed: Observation;
};
const hour = 3600000;
const lifetimes: Record<Outcome, number> = {
  probe: 24 * hour,
  analysis: 24 * hour,
  download: 48 * hour,
  failure: 6 * hour,
  transferFailure: 6 * hour
};
export function fresh(time: number | undefined, now: number, kind: Outcome) {
  return typeof time === 'number' && time <= now && now - time < lifetimes[kind]
    ? time
    : 0;
}
export function readCatalogue(entries: string[]) {
  const supported = new Set<string>(),
    broken = new Set<string>();
  for (const entry of entries) {
    const name = entry.trim().toLowerCase();
    const id = name.replace(/\s*\(currently broken\)$/, '');
    if (!id) continue;
    supported.add(id);
    if (id !== name) broken.add(id);
  }
  return { supported, broken };
}
// A video may succeed while playlists on the same service still fail.
// Only a success for this type can clear a recent transfer failure.
function pendingFailure(record: Evidence | undefined, now: number) {
  if (!record) return 0;
  const completed = fresh(record.download, now, 'download');
  const transfer = fresh(record.transferFailure, now, 'transferFailure');
  const failure = fresh(record.failure, now, 'failure');
  const analysis = fresh(record.analysis, now, 'analysis');
  const issue = Math.max(transfer, failure > analysis ? failure : 0);
  return issue > completed ? issue : 0;
}

export function serviceSignal(
  service: Service,
  data: Capability,
  now: number,
  scope?: string
): Signal {
  const types =
    scope && service.extractors.includes(scope) ? [scope] : service.extractors;
  const general = scope ? undefined : data.observed[service.domain];
  let installed = 0,
    blocked = 0,
    ok = fresh(general?.download, now, 'download'),
    analysed = fresh(general?.analysis, now, 'analysis'),
    failed = pendingFailure(general, now);
  let checked = data.localTime;
  let probed = fresh(general?.probe, now, 'probe');
  let mismatch = false;
  for (const id of types) {
    if (!data.supported.has(id)) continue;
    installed++;
    if (data.unmatched?.has(id)) mismatch = true;
    const problem =
      !!fresh(data.publisherTime, now, 'download') && data.publisher.has(id);
    if (problem || data.broken.has(id)) blocked++;
    if (problem && data.publisherTime) checked = data.publisherTime;
    const record = data.observed[id];
    if (!record) continue;
    ok = Math.max(ok, fresh(record.download, now, 'download'));
    probed = Math.max(probed, fresh(record.probe, now, 'probe'));
    analysed = Math.max(analysed, fresh(record.analysis, now, 'analysis'));
    failed = Math.max(failed, pendingFailure(record, now));
  }
  if (!installed)
    return { status: 'down', reason: 'missing', time: data.localTime };
  if (blocked === installed)
    return { status: 'down', reason: 'unavailable', time: checked };
  if (failed) return { status: 'watch', reason: 'failure', time: failed };
  if (blocked > 0 || installed < types.length)
    return { status: 'watch', reason: 'partial', time: checked };
  if (mismatch && !ok && !analysed && !probed)
    return { status: 'watch', reason: 'patternChanged', time: data.localTime };
  if (ok) return { status: 'tested', reason: 'download', time: ok };
  if (probed > analysed)
    return { status: 'tested', reason: 'probe', time: probed };
  if (analysed) return { status: 'tested', reason: 'analysis', time: analysed };
  return { status: 'supported', reason: 'known', time: checked };
}

// Availability is a partition of the service directory. Evidence is an
// independent filter: a post can work while the profile handler is broken.
export type Availability = Exclude<ServiceState, 'tested'>;
export type DirectoryCheck = {
  signal: Signal;
  availability: Availability;
  success?: Signal;
};
export function directoryCheck(
  service: Service,
  data: Capability,
  now: number
): DirectoryCheck {
  const signal = serviceSignal(service, data, now);
  const availability = signal.status === 'tested' ? 'supported' : signal.status;
  if (signal.status === 'tested')
    return { signal, availability, success: signal };
  if (signal.status !== 'watch') return { signal, availability };
  // Only a positive result for a working type of link qualifies.
  let success: Signal | undefined;
  for (const type of service.extractors) {
    if (!data.observed[type]) continue;
    const scoped = serviceSignal(service, data, now, type);
    if (scoped.status === 'tested' && (scoped.time ?? 0) > (success?.time ?? 0))
      success = scoped;
  }
  return { signal, availability, success };
}
export function directoryReport(
  services: readonly Service[],
  data: Capability,
  now: number
) {
  const counts = {
    all: services.length,
    supported: 0,
    watch: 0,
    down: 0,
    tested: 0
  };
  const checks = new Map<Service, DirectoryCheck>();
  for (const service of services) {
    const check = directoryCheck(service, data, now);
    counts[check.availability]++;
    if (check.success) counts.tested++;
    checks.set(service, check);
  }
  return { counts, checks };
}

// Avoid classifying a private post, a local network outage or an expired
// URL as a site incident. A warning is advisory and never disables analysis.
export function serviceIssue(message?: string) {
  if (
    !message ||
    /login|sign[ -]in|private|member|authenticat|premium|account|cookies?|age.restricted|geo.restrict|country|region|copyright|removed|deleted|blocked|forbidden|timed? out|connection|proxy|HTTP Error 4\d\d/i.test(
      message
    )
  )
    return false;
  return /HTTP Error 50[0234]\b|internal server error|unable to extract|extractor error|service (?:is )?(?:temporarily )?unavailable/i.test(
    message
  );
}
