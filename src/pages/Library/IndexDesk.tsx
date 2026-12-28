import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  CircleAlert,
  Clock3,
  Folder,
  LoaderCircle,
  RefreshCw
} from 'lucide-react';
import { indexStatus } from '@/hooks/useIndexRefresh';
import { useLibraryStore } from '@/store/libraryStore';
import { invokeCommand } from '@/lib/invokeCommand';
import { searchText } from '@/lib/mediaFormat';
import { useLinkLabels } from '@/components/nearby/labels';
import {
  indexState,
  indexTotals,
  type DirectoryStatus
} from './directoryIndex';
import './directoryIndex.css';

function FolderRow({
  row,
  busy,
  retry,
  disabled
}: {
  row: DirectoryStatus;
  busy: boolean;
  retry: () => void;
  disabled: boolean;
}) {
  const { t, number, date, problem: explain } = useLinkLabels();
  const name = row.nameKey ? t(row.nameKey) : row.name;
  const state = busy ? 'scanning' : row.state;
  const pending = state === 'scanning';
  const problem =
    state === 'offline' || state === 'failed' || state === 'partial';
  const StateIcon = pending
    ? LoaderCircle
    : problem
      ? CircleAlert
      : state === 'ready'
        ? CheckCircle2
        : Clock3;
  const action = pending
    ? t('link.indexChecking')
    : problem
      ? t('link.retry')
      : t('link.check');
  const checked = row.checkedAt && new Date(row.checkedAt);
  return (
    <li className="catalog-folder" data-state={state}>
      <div className="k-line">
        <h4 className="k-wrap">
          <Folder size={18} aria-hidden />
          <bdi>{name}</bdi>
        </h4>
        <span className="catalog-state">
          <StateIcon
            size={15}
            className={pending ? 'animate-spin' : ''}
            aria-hidden
          />
          {t(indexState(state))}
        </span>
      </div>
      <p id={row.id} className="catalog-path k-muted" dir="ltr">
        {row.path}
      </p>
      {problem && (
        <p className="catalog-issue">
          {explain(row.problem, 'link.indexRead')}
        </p>
      )}
      <div className="k-line">
        <div className="min-w-0">
          {row.passes > 0 && (
            <p>
              {t('link.available', { amount: number(row.available) })}
              {row.missing > 0 && (
                <strong>
                  {' '}
                  · {t('link.missing', { amount: number(row.missing) })}
                </strong>
              )}
            </p>
          )}
          {checked && Number.isFinite(checked.getTime()) && (
            <p className="k-muted">
              {problem ? t('link.lastTry') : t('link.lastCheck')} ·{' '}
              <time dateTime={checked.toISOString()}>{date(checked)}</time>
            </p>
          )}
          {state === 'ready' && !row.watched && (
            <p className="k-muted">{t('link.unwatched')}</p>
          )}
        </div>
        <button
          type="button"
          className="k-button"
          disabled={disabled || pending}
          onClick={retry}
          aria-label={action + ' · ' + name}
          aria-describedby={row.id}
          title={pending ? action : t('link.checkOne')}
        >
          {!pending && <RefreshCw size={15} aria-hidden />}
          {action}
        </button>
      </div>
    </li>
  );
}

export function IndexDesk() {
  const { t, number, folders, problem } = useLinkLabels();
  const [rows, setRows] = useState<DirectoryStatus[]>();
  const [retryError, showError] = useState('');
  const [pollError, reportPollError] = useState('');
  const error = retryError || pollError;
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState('');
  const [notice, announce] = useState('');
  const request = useRef(0);
  const working = useRef(false);
  const scanning = useLibraryStore((s) => s.backgroundRefreshing);
  useEffect(() => {
    let live = true;
    let polling = false;
    async function poll() {
      if (working.current || polling) return;
      polling = true;
      const current = ++request.current;
      try {
        const next = await indexStatus();
        if (live && current === request.current) {
          reportPollError('');
          setRows(next);
        }
      } catch (e) {
        if (live && current === request.current)
          reportPollError(problem(e, 'link.indexRefreshFailed'));
      } finally {
        polling = false;
      }
    }
    void poll();
    const timer = window.setInterval(poll, scanning ? 1500 : 5000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [scanning, problem]);
  async function retry(row: DirectoryStatus) {
    if (working.current || scanning) return;
    working.current = true;
    ++request.current;
    setBusy(row.id);
    showError('');
    reportPollError('');
    announce('');
    try {
      const next = await invokeCommand<DirectoryStatus[]>(
        'library_retry_folder',
        { id: row.id }
      );
      setRows(next);
      await useLibraryStore.getState().refreshSnapshot();
      const result = next.find((r) => r.id === row.id);
      if (result)
        announce(
          (result.nameKey ? t(result.nameKey) : result.name) +
            ' · ' +
            t(indexState(result.state))
        );
    } catch (e) {
      showError(problem(e, 'link.indexRefreshFailed'));
      try {
        setRows(await indexStatus());
      } catch {
        /* Keep the last known state. */
      }
    } finally {
      working.current = false;
      setBusy('');
    }
  }
  const totals = indexTotals(rows ?? []);
  const filter = searchText(query);
  const shown = rows?.filter((row) =>
    searchText(
      (row.nameKey ? t(row.nameKey) : row.name) + ' ' + row.path
    ).includes(filter)
  );
  const blocked =
    !!busy || scanning || rows?.some((r) => r.state === 'scanning') === true;
  return (
    <section className="catalog-index" aria-label={t('link.indexTitle')}>
      <p className="k-muted">{t('link.indexHint')}</p>
      {rows && rows.length > 0 && (
        <>
          <div className="catalog-summary">
            <strong>
              {t('link.available', { amount: number(totals.available) })}
            </strong>
            {totals.missing > 0 && (
              <span>
                {t('link.missing', { amount: number(totals.missing) })}
              </span>
            )}
            <span>
              {totals.issues > 0
                ? t('link.issues', { amount: number(totals.issues) })
                : totals.changed > 0
                  ? t('link.changes', { amount: number(totals.changed) })
                  : folders(rows.length)}
            </span>
          </div>
          <p className="k-muted">{t('link.indexScope')}</p>
        </>
      )}
      {rows && (rows.length > 5 || query) && (
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('link.searchFolder')}
          aria-label={t('link.searchFolder')}
        />
      )}
      <div role="status" className="k-muted catalog-notice">
        {!rows && !error
          ? t('link.readingIndex')
          : busy
            ? t('link.checkingFolder')
            : scanning
              ? t('link.refreshing')
              : notice}
      </div>
      {error && (
        <p role="alert" className="tools-error">
          {error}
        </p>
      )}
      {shown?.length === 0 && (
        <p className="k-muted">
          {query ? t('link.noFolderResult') : t('link.noFolders')}
        </p>
      )}
      <ul>
        {shown?.map((row) => (
          <FolderRow
            key={row.id}
            row={row}
            busy={busy === row.id}
            disabled={blocked}
            retry={() => void retry(row)}
          />
        ))}
      </ul>
    </section>
  );
}
