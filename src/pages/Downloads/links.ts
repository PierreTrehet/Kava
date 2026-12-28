// Compare single items by video ID, leaving explicit playlist links to the
// playlist picker. The backend checks every URL independently before use.
export function linkKey(raw: string): string | null {
  if (raw.length > 8192 || /\p{Cc}/u.test(raw)) return null;
  try {
    const url = new URL(raw.trim());
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password
    )
      return null;
    const youtube =
      url.hostname === 'youtube.com' || url.hostname.endsWith('.youtube.com');
    if (youtube && url.pathname === '/playlist') return null;
    const id =
      url.hostname === 'youtu.be'
        ? url.pathname.split('/')[1]
        : youtube && url.pathname === '/watch'
          ? url.searchParams.get('v')
          : youtube && /^\/(shorts|live|embed)\//.test(url.pathname)
            ? url.pathname.split('/')[2]
            : null;
    if (id) return 'youtube:' + id;
    url.hash = '';
    return url.href;
  } catch {
    return null;
  }
}

export type LinkProblem = {
  reason: 'invalid' | 'playlist' | 'queued' | 'duplicate';
  line: number;
  link: string;
  start: number;
  end: number;
};
function isPlaylist(raw: string) {
  try {
    const url = new URL(raw);
    return (
      !url.username &&
      !url.password &&
      /^https?:$/.test(url.protocol) &&
      /(^|\.)youtube\.com$/.test(url.hostname) &&
      url.pathname === '/playlist'
    );
  } catch {
    return false;
  }
}

export function inspectLinks(raw: string, existing: string[]) {
  const queued = new Set(existing.map(linkKey));
  const seen = new Set<string>();
  const links: string[] = [];
  const problems: LinkProblem[] = [];
  // Textarea offsets use LF even for text pasted from Windows.
  const rows = raw.replace(/\r\n?/g, '\n').split('\n');
  let offset = 0;
  for (const [index, row] of rows.entries()) {
    const start = offset;
    offset += row.length + 1;
    const link = row.trim();
    if (!link) continue;
    const key = linkKey(link);
    if (key && !seen.has(key) && !queued.has(key)) {
      links.push(link);
      seen.add(key);
    } else {
      const reason = !key
        ? isPlaylist(link)
          ? 'playlist'
          : 'invalid'
        : queued.has(key)
          ? 'queued'
          : 'duplicate';
      problems.push({ reason, line: index + 1, link, start, end: offset - 1 });
    }
  }
  return { links, problems };
}

export function splitLinks(raw: string, existing: string[]) {
  const { links, problems } = inspectLinks(raw, existing);
  return { links, skipped: problems.map((item) => item.link) };
}
export type CheckResult = 'ok' | 'failed' | 'unavailable' | 'rejected';
type ReportLine = Omit<LinkProblem, 'reason'> & {
  reason: LinkProblem['reason'] | Exclude<CheckResult, 'ok'>;
};
const reasons = {
  invalid: 'Lien invalide',
  playlist: 'Collection à analyser séparément',
  queued: 'Déjà en file',
  duplicate: 'Ligne répétée',
  failed: 'Analyse impossible',
  unavailable: 'Aucun format disponible',
  rejected: 'Ajout impossible'
};
export function batchReview(
  raw: string,
  existing: string[],
  checks: ReadonlyMap<string, CheckResult>
) {
  const review = inspectLinks(raw, existing);
  const problems: ReportLine[] = review.problems.slice();
  const ignore = new Set(problems.map((p) => p.line));
  const links: string[] = [];
  let offset = 0,
    recognized = 0;
  for (const [i, row] of raw.replace(/\r\n?/g, '\n').split('\n').entries()) {
    const line = i + 1,
      link = row.trim(),
      start = offset;
    offset += row.length + 1;
    if (!link || ignore.has(line)) continue;
    const state = checks.get(link);
    if (state && state !== 'ok')
      problems.push({ line, link, reason: state, start, end: offset - 1 });
    else {
      if (state === 'ok') recognized++;
      links.push(link);
    }
  }
  return {
    links,
    recognized,
    group: links.slice(0, 50),
    problems: problems
      .sort((a, b) => a.line - b.line)
      .map((p) => ({ ...p, label: reasons[p.reason] }))
  };
}
export function nextBatch(raw: string, accepted: string[]) {
  const remove = new Set(accepted);
  return raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((line) => !remove.delete(line.trim()))
    .join('\n');
}
export function errorReport(
  problems: ReportLine[],
  format: (line: number, reason: ReportLine['reason']) => string = (
    line,
    reason
  ) => 'Ligne ' + line + ' — ' + reasons[reason]
) {
  // The formatter never receives the source line or URL.
  return problems.map((p) => format(p.line, p.reason)).join('\r\n');
}
