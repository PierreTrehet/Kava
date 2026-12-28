import { useTranslation } from 'react-i18next';
import { useEffect, useMemo, useState, useRef } from 'react';
import {
  CheckCheck,
  Download,
  HardDrive,
  RefreshCw,
  Trash2
} from 'lucide-react';
import { toast } from 'sonner';
import {
  useLibraryStore,
  type LibraryEntry as Media
} from '@/store/libraryStore';
import { useQueueStore } from '@/store/queueStore';
import { formatBytes, formatTime, searchText } from '@/lib/mediaFormat';
import { isRemote } from '@/lib/hybrid';
import { offlinePlan } from '@/lib/curation';
import { allowance, storageTotals, type Volumes } from '@/lib/libraryRules';
import { invokeCommand } from '@/lib/invokeCommand';
import { keepOffline, messageOf } from '@/lib/onlineMedia';
import {
  ToolBody,
  ToolTabs,
  ConfirmChoice,
  useOperation
} from './LibraryTools';
import { DeskList } from './DeskLists';
import { IndexDesk } from './IndexDesk';
import type { DeskTools } from './deskActions';

type Overview = Volumes & {
  cache: number;
  partial: number;
  fragments: number;
  jobs: number;
  unavailable: number;
  copyIds?: string[];
};
const bytes = (value: number) =>
  formatBytes(value, document.documentElement.lang || 'fr');
const overview = () =>
  invokeCommand<Overview>('storage_overview', {}, () => ({
    cache: 0,
    partial: 0,
    fragments: 0,
    jobs: 0,
    unavailable: 0,
    audio: null,
    video: null
  }));
const tabs = ['Stockage', 'Hors connexion', 'Index'] as const;

export function FileDesk({ tools }: { tools: DeskTools }) {
  const { t } = useTranslation();
  const [tab, change] = useState<(typeof tabs)[number]>(
    tabs.find((t) => t === tools.request.mode) ?? 'Stockage'
  );
  const [report, update] = useState<Overview>();
  const { busy, error, run } = useOperation();
  const entries = useLibraryStore((s) => s.items);
  useEffect(() => {
    if (tab === 'Index') return;
    let active = true;
    void overview()
      .then((r) => {
        if (active) update(r);
      })
      .catch((e) => {
        if (active) toast.error(messageOf(e));
      });
    return () => {
      active = false;
    };
  }, [tab, entries]);
  return (
    <ToolBody busy={busy} error={error}>
      <div className="k-line">
        <h3 className="k-subtitle">{t('desk.files')}</h3>
        {tab !== 'Index' && (
          <button
            type="button"
            className="k-button"
            onClick={() => void run(async () => update(await overview()))}
          >
            <RefreshCw />
            {t('desk.refreshSpace')}
          </button>
        )}
      </div>
      <ToolTabs options={tabs} active={tab} onChange={change} />
      {tab !== 'Index' && report && (
        <div className="k-wrap k-muted">
          <HardDrive size={16} />
          {report.shared
            ? t('desk.freeSpace')
            : t('common.labels.audio')} ·{' '}
          {report.audio != null ? bytes(report.audio) : t('desk.unknown')}
          {!report.shared && (
            <span>
              {t('common.labels.video')} ·{' '}
              {report.video != null ? bytes(report.video) : t('desk.unknown')}
            </span>
          )}
        </div>
      )}
      {tab === 'Index' ? (
        <IndexDesk />
      ) : tab === 'Stockage' ? (
        <Storage tools={tools} report={report} update={update} />
      ) : (
        <Offline tools={tools} report={report} />
      )}
    </ToolBody>
  );
}

function Storage({
  tools,
  report,
  update
}: {
  tools: DeskTools;
  report?: Overview;
  update: (v: Overview) => void;
}) {
  const { t } = useTranslation();
  const [ask, confirm] = useState(false);
  const [filter, view] = useState<
    | 'Par poids'
    | 'Copies hors ligne'
    | 'Fichiers absents'
    | 'Transferts interrompus'
  >('Par poids');
  const { busy, error, run } = useOperation();
  const { items } = tools;
  const total = useMemo(
    () => storageTotals(items, report?.copyIds),
    [items, report?.copyIds]
  );
  const jobs = useQueueStore((s) => s.jobs);
  const rescan = useLibraryStore((s) => s.rescanInBackground);
  const scanning = useLibraryStore((s) => s.backgroundRefreshing);
  const rows = useMemo(() => {
    if (filter === 'Fichiers absents') return items.filter((e) => e.missing);
    return total.entries
      .filter((e) => filter !== 'Copies hors ligne' || total.isCopy(e))
      .sort((a, b) => (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0));
  }, [items, total, filter]);
  return (
    <ToolBody busy={busy} error={error}>
      <section className="tools-box">
        <div className="k-line">
          <strong>
            {t('desk.totalLocal', {
              size: bytes(total.originals + total.copies)
            })}
          </strong>
          <button
            className="k-button"
            disabled={!!scanning}
            onClick={() => void run(() => rescan({ force: true }))}
          >
            <RefreshCw />
            {scanning ? t('desk.updating') : t('desk.reviewFolders')}
          </button>
        </div>
        <div className="desk-meter" role="img" aria-label={t('desk.fileSpace')}>
          <span
            style={{
              width:
                (100 * total.originals) /
                  Math.max(1, total.originals + total.copies) +
                '%'
            }}
          />
          <span
            style={{
              width:
                (100 * total.copies) /
                  Math.max(1, total.originals + total.copies) +
                '%'
            }}
          />
        </div>
        <dl className="tools-record">
          <dt>{t('desk.originals')}</dt>
          <dd>{bytes(total.originals)}</dd>
          <dt>{t('desk.linkCopies')}</dt>
          <dd>{bytes(total.copies)}</dd>
          <dt>{t('desk.accessible')}</dt>
          <dd>
            {total.online} {t('desk.noCopy')}
          </dd>
          <dt>{t('desk.missing')}</dt>
          <dd>{total.missing}</dd>
          {report && (
            <>
              <dt>{t('desk.pending')}</dt>
              <dd>
                {bytes(report.partial)} · {report.fragments}{' '}
                {t('desk.fragments', { count: report.fragments })}
              </dd>
              <dt>{t('desk.playCache')}</dt>
              <dd>{bytes(report.cache)}</dd>
            </>
          )}
        </dl>
        <p className="k-muted">
          {t('desk.spaceHelp')}{' '}
          {total.unknown > 0 && t('desk.unknownSize', { n: total.unknown })}{' '}
          {!!report?.unavailable &&
            t('desk.unknownFolder', { n: report.unavailable })}
        </p>
        <button
          className="k-button self-start"
          disabled={!report?.cache}
          onClick={() => confirm(true)}
        >
          <Trash2 />
          {t('desk.emptyCache')}
        </button>
        {ask && (
          <ConfirmChoice
            question={t('desk.freePrompt', { size: bytes(report?.cache ?? 0) })}
            action={t('desk.release')}
            cancel={() => confirm(false)}
            accept={() =>
              void run(async () => {
                const freed = await invokeCommand<number>(
                  'storage_evict',
                  {},
                  () => 0
                );
                confirm(false);
                update(await overview());
                toast.success(t('desk.freed', { size: bytes(freed) }));
              })
            }
          />
        )}
      </section>
      <ToolTabs
        active={filter}
        options={
          [
            'Par poids',
            'Copies hors ligne',
            'Fichiers absents',
            'Transferts interrompus'
          ] as const
        }
        onChange={view}
      />
      {filter === 'Transferts interrompus' ? (
        <div className="tools-list">
          {jobs
            .filter((j) => ['paused', 'queued', 'error'].includes(j.state))
            .map((j) => (
              <button
                key={j.id}
                className="k-line"
                onClick={() => tools.transfer(j.id)}
              >
                <span>{j.title || t('desk.transfer')}</span>
                <span>
                  {j.state === 'paused'
                    ? t('playlistBrowser.paused')
                    : j.state === 'queued'
                      ? t('manager.waiting')
                      : t('desk.retryLater')}
                </span>
              </button>
            ))}
          {report?.jobs === 0 && (
            <p className="k-muted">{t('desk.noInterrupted')}</p>
          )}
        </div>
      ) : (
        <DeskList tools={tools} rows={rows} key={filter} noSummary />
      )}
    </ToolBody>
  );
}

const issues = {
  changed: 'link.fileChanged',
  access: 'desk.denied',
  unreadable: 'desk.unreadable',
  empty: 'desk.emptyFile',
  missing: 'desk.missingFile',
  ready: 'desk.playable',
  online: 'desk.online'
} as const;
type Access = {
  id: string;
  state: keyof typeof issues;
  bytes?: number;
  seconds?: number;
};
function Offline({ tools, report }: { tools: DeskTools; report?: Overview }) {
  const { t } = useTranslation();
  const { lists, index } = tools;
  const [pick, choose] = useState<string[]>(
    tools.request.id ? [tools.request.id] : []
  );
  const [audit, update] = useState<
    Record<string, { row: Access; media: Media }>
  >({});
  const [issuesOnly, filterIssues] = useState(false);
  const [page, turn] = useState(0);
  const pageSize = 50;
  const [query, type] = useState('');
  const [gb, size] = useState('');
  const [minutes, time] = useState('');
  const [ask, confirm] = useState(false);
  const [progress, announce] = useState('');
  const [failures, show] = useState<{ id: string; error: string }[]>([]);
  const { busy, run, error } = useOperation();
  const stop = useRef(false);
  useEffect(
    () => () => {
      stop.current = true;
    },
    []
  );
  const ids = useMemo(
    () => [
      ...new Set(
        lists.filter((l) => pick.includes(l.id)).flatMap((l) => l.itemIds)
      )
    ],
    [lists, pick]
  );
  const selected = useMemo(() => ids.map((id) => index.get(id)), [ids, index]);
  const rows = useMemo(
    () => selected.filter((e): e is Media => !!e),
    [selected]
  );
  const local = useMemo(() => rows.filter((e) => !!e.path), [rows]);
  const missing = useMemo(
    () => ids.filter((id) => !index.has(id)),
    [ids, index]
  );
  // Results belong to the actual file that was inspected, not to a
  // library id which may have been repaired or replaced in the meantime.
  const checks = useMemo(() => {
    const valid: Record<string, Access> = {};
    for (const e of rows) {
      const prior = audit[e.id];
      if (
        prior &&
        prior.media.path === e.path &&
        prior.media.sizeBytes === e.sizeBytes &&
        prior.media.missing === e.missing &&
        prior.media.createdAt === e.createdAt
      )
        valid[e.id] = prior.row;
    }
    return valid;
  }, [rows, audit]);
  const checked = useMemo(
    () =>
      rows.map((e) => {
        const result = checks[e.id];
        return !result
          ? e
          : {
              ...e,
              missing: result.state !== 'ready',
              sizeBytes: result.bytes ?? e.sizeBytes,
              durationSec: result.seconds ?? e.durationSec
            };
      }),
    [rows, checks]
  );
  // An inaccessible original stays on the card for explicit repair.
  const remote = checked.filter((e) => !e.path && isRemote(e));
  const { ready, pending, results } = useMemo(() => {
    const good: Media[] = [],
      other: Media[] = [];
    for (const e of checked)
      (checks[e.id]?.state === 'ready' ? good : other).push(e);
    return {
      ready: good.length,
      pending: other.length,
      results: issuesOnly ? other : other.concat(good)
    };
  }, [checked, checks, issuesOnly]);
  const offset = Math.min(
    page,
    Math.max(0, Math.floor((results.length - 1) / pageSize) * pageSize)
  );
  const cost = allowance(remote, report);
  const totals = offlinePlan(checked, Number(gb) * 1e9, Number(minutes) * 60);
  const predicted = totals.bytes + cost.audio + cost.video;
  const over =
    totals.overBudget || (Number(gb) > 0 && predicted > Number(gb) * 1e9);
  const verify = async () => {
    stop.current = false;
    update({});
    show([]);
    confirm(false);
    turn(0);
    try {
      for (let pos = 0; pos < local.length && !stop.current; pos += 8) {
        const entries = local.slice(pos, pos + 8);
        announce(t('desk.checkingTracks') + ' ' + pos + ' / ' + local.length);
        const results = await invokeCommand<Access[]>(
          'storage_check',
          { ids: entries.map((e) => e.id) },
          () =>
            entries.map((e) => ({
              id: e.id,
              state: e.missing ? 'missing' : 'ready',
              bytes: e.sizeBytes
            }))
        );
        if (!stop.current)
          update((prev) => {
            const next = { ...prev };
            for (const row of results) {
              const media = entries.find((e) => e.id === row.id);
              if (media) next[row.id] = { row, media };
            }
            return next;
          });
      }
    } finally {
      announce('');
    }
  };
  const offline = async () => {
    stop.current = false;
    show([]);
    confirm(false);
    let added = 0;
    try {
      for (const e of remote) {
        if (stop.current) break;
        announce(t('desk.preparing') + ' ' + e.title);
        try {
          await keepOffline(e);
          added++;
        } catch (error) {
          show((old) => [...old, { id: e.id, error: messageOf(error) }]);
        }
      }
      toast.success(t('desk.added', { n: added }));
    } finally {
      announce('');
    }
  };
  return (
    <>
      <ToolBody busy={busy} error={error}>
        <p className="k-muted">{t('desk.offlineHelp')}</p>
        {lists.length > 8 && (
          <input
            type="search"
            value={query}
            placeholder={t('desk.searchList')}
            aria-label={t('desk.searchList')}
            onChange={(e) => type(e.target.value)}
          />
        )}
        <div className="tools-list">
          {!lists.length && <p>{t('desk.startList')}</p>}
          {lists
            .filter((l) => searchText(l.name).includes(searchText(query)))
            .map((l) => (
              <label key={l.id}>
                <input
                  type="checkbox"
                  checked={pick.includes(l.id)}
                  onChange={(e) => {
                    choose(
                      e.target.checked
                        ? [...pick, l.id]
                        : pick.filter((id) => id !== l.id)
                    );
                    confirm(false);
                    update({});
                    show([]);
                    turn(0);
                  }}
                />
                {l.name} · {l.itemIds.length}
              </label>
            ))}
        </div>
        {!!ids.length && (
          <>
            <div className="tools-grid">
              <label>
                {t('desk.budget')}
                <input
                  type="number"
                  min={0}
                  step=".1"
                  placeholder={t('desk.unlimited')}
                  value={gb}
                  onChange={(e) => size(e.target.value)}
                />
              </label>
              <label>
                {t('desk.minutes')}
                <input
                  type="number"
                  min={0}
                  placeholder={t('desk.unlimited')}
                  value={minutes}
                  onChange={(e) => time(e.target.value)}
                />
              </label>
            </div>
            <section className="tools-box">
              <strong role="status">
                {ready === ids.length
                  ? t('desk.readyOffline')
                  : ready +
                    ' / ' +
                    ids.length +
                    ' ' +
                    t('desk.checked', { count: ids.length })}
              </strong>
              <p>
                {t('desk.offlineSummary', {
                  size: bytes(predicted),
                  duration: formatTime(totals.seconds + totals.pendingSeconds),
                  links: totals.links,
                  missing: totals.absent + missing.length
                })}
              </p>
              {!!cost.estimated && (
                <p className="k-muted">
                  {t('desk.estimate', {
                    count: cost.estimated,
                    n: cost.estimated
                  })}
                </p>
              )}
              {!!(
                totals.unknownTime ||
                totals.unknownBytes ||
                cost.unknown
              ) && <p>{t('desk.unknownTotals')}</p>}
              {cost.enough === false && (
                <p className="tools-error">{t('desk.spaceMissing')}</p>
              )}
              {cost.enough === undefined && <p>{t('desk.spaceUncertain')}</p>}
              {over && <p className="tools-error">{t('desk.over')}</p>}
              <div className="k-wrap">
                <button
                  type="button"
                  className="k-button primary"
                  disabled={!local.length}
                  onClick={() => void run(verify)}
                >
                  <CheckCheck />
                  {t('desk.checkTracks')}
                </button>
                {!!remote.length && (
                  <button
                    type="button"
                    className="k-button"
                    disabled={cost.enough === false || over}
                    onClick={() => confirm(true)}
                  >
                    <Download />
                    {t('desk.keepLinks', {
                      count: remote.length,
                      n: remote.length
                    })}
                  </button>
                )}
              </div>
              {ask && (
                <ConfirmChoice
                  question={t('desk.addQuestion')}
                  action={t('desk.addJobs')}
                  cancel={() => confirm(false)}
                  accept={() => {
                    if (cost.enough !== false && !over) void run(offline);
                  }}
                />
              )}
              {progress && <p role="status">{progress}</p>}
            </section>
            {!!failures.length && (
              <div role="alert" className="tools-error">
                {failures.map((f) => (
                  <p key={f.id}>
                    {index.get(f.id)?.title} · {f.error}
                  </p>
                ))}
              </div>
            )}
            <label className="k-wrap">
              <input
                type="checkbox"
                checked={issuesOnly}
                onChange={(e) => {
                  filterIssues(e.target.checked);
                  turn(0);
                }}
              />
              {t('desk.unchecked')} · {pending + missing.length}
            </label>
            <div className="tools-list" key={offset}>
              {missing.length > 0 && (
                <p>
                  {missing.length}{' '}
                  {t('desk.notIndexed', { count: missing.length })}
                </p>
              )}
              {results.slice(offset, offset + pageSize).map((e) => (
                <button
                  className="k-line"
                  key={e.id}
                  onClick={() => tools.manage([e.id])}
                >
                  <span className="desk-title">{e.title}</span>
                  <small>
                    {checks[e.id]
                      ? t(issues[checks[e.id].state])
                      : e.missing
                        ? t('desk.missingFile')
                        : isRemote(e)
                          ? t('desk.online')
                          : t('desk.toCheck')}
                  </small>
                </button>
              ))}
            </div>
            {results.length > pageSize && (
              <div className="k-line">
                <button
                  type="button"
                  className="k-button"
                  disabled={!offset}
                  onClick={() => turn(offset - pageSize)}
                >
                  {t('playbackBar.previous')}
                </button>
                <span dir="ltr">
                  {offset + 1}–{Math.min(results.length, offset + pageSize)} /{' '}
                  {results.length}
                </span>
                <button
                  type="button"
                  className="k-button"
                  disabled={offset + pageSize >= results.length}
                  onClick={() => turn(offset + pageSize)}
                >
                  {t('playbackBar.next')}
                </button>
              </div>
            )}
          </>
        )}
      </ToolBody>
      {busy && (
        <button
          type="button"
          className="k-button self-start"
          onClick={() => {
            stop.current = true;
          }}
        >
          {t('desk.stopGroup')}
        </button>
      )}
    </>
  );
}
