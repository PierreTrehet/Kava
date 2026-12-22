import { TransferMenu } from './TransferMenu';
import { MediaArtwork } from '@/components/media/MediaArtwork';
import { lazy, Suspense, memo, useMemo } from 'react';
import { Activity, ArrowDownToLine, ListChecks, Wrench } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { formatDuration } from '@/lib/mediaFormat';
import {
  PrimaryAction,
  TransferStatus,
  runAction,
  type TransferCommands
} from './TransferStatus';
import type { QueueItem } from './types';

const SourceLabel = lazy(() =>
  import('@/components/icons/SourceLabel').then((m) => ({
    default: m.SourceLabel
  }))
);
const VirtualQueue = lazy(() => import('./VirtualQueue'));

export type QueueFilter =
  'all' | 'active' | 'paused' | 'completed' | 'error' | 'canceled';
export function matchesFilter(item: QueueItem, filter: QueueFilter) {
  if (filter === 'all') return true;
  if (filter === 'active')
    return [
      'queued',
      'analyzing',
      'ready',
      'downloading',
      'postprocessing'
    ].includes(item.state);
  return filter === item.state;
}
type RowProps = {
  item: QueueItem;
  onSelect: (item: QueueItem) => void;
  actions: TransferCommands;
  focused: boolean;
  dates: Intl.DateTimeFormat;
};
const QueueRow = memo(function QueueRow({
  item,
  onSelect,
  actions,
  focused,
  dates
}: RowProps) {
  const title = item.meta?.title || item.url;
  const date = Number.isFinite(item.createdAt)
    ? dates.format(item.createdAt)
    : '';
  const subtitle = [
    item.format.toUpperCase(),
    item.meta?.duration && formatDuration(item.meta.duration)
  ]
    .filter(Boolean)
    .join('  ·  ');
  return (
    <article
      className="transfer-row"
      data-focused={focused}
      aria-label={title}
      onClick={(event) => {
        if (!(event.target as Element).closest('button,[role=menu]'))
          onSelect(item);
      }}
    >
      <button
        type="button"
        className="transfer-title"
        aria-label={title}
        aria-haspopup="dialog"
        title={[title, item.meta?.uploader, date].filter(Boolean).join(' · ')}
        onClick={() => onSelect(item)}
      >
        <span className="transfer-cover">
          <MediaArtwork
            title={title}
            source={item.meta?.thumbUrl}
            kind={item.kind}
            mediaPath={item.outPath}
            revision={item.sizeBytes}
          />
        </span>
        <span className="min-w-0 flex-1">
          <strong className="block truncate" dir="auto">
            {title}
          </strong>
          <span className="transfer-by k-muted">
            <Suspense
              fallback={<span className="truncate">{item.sourceLabel}</span>}
            >
              <SourceLabel source={item.sourceLabel} />
            </Suspense>
            <span className="truncate">·&nbsp; {subtitle}</span>
          </span>
        </span>
      </button>
      <div className="transfer-indicator">
        <TransferStatus item={item} />
      </div>
      <div className="transfer-buttons">
        <PrimaryAction actions={actions} item={item} />
        <TransferMenu item={item} actions={actions} />
      </div>
    </article>
  );
});

type QueueListProps = {
  items: QueueItem[];
  loading: boolean;
  filtered: boolean;
  ready: boolean;
  focusedId: string | null;
  onSelect: RowProps['onSelect'];
  actions: TransferCommands;
  onCleanAll: () => Promise<void> | void;
  onOpenTools: () => void;
  busy: boolean;
};
export function QueueList({
  items,
  loading,
  filtered,
  ready,
  focusedId,
  onSelect,
  actions,
  onCleanAll,
  onOpenTools,
  busy
}: QueueListProps) {
  const { t, i18n } = useTranslation();
  const dates = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.language, {
        dateStyle: 'short',
        timeStyle: 'short'
      }),
    [i18n.language]
  );
  const completed = items.some((item) => item.state === 'completed');
  const active = items.some((item) => matchesFilter(item, 'active'));
  const needsTools = items.some(
    (item) =>
      item.state === 'error' &&
      /^(FFMPEG|FFPROBE|YTDLP|POSTPROCESSING)/.test(item.errorReason || '')
  );
  const renderRow = (item: QueueItem) => (
    <QueueRow
      item={item}
      key={item.id}
      focused={focusedId === item.id}
      actions={actions}
      onSelect={onSelect}
      dates={dates}
    />
  );
  if (!items.length)
    return (
      <div className="k-empty" role="status">
        <ArrowDownToLine aria-hidden />
        <strong>
          {loading
            ? t('downloads.queue.loading')
            : filtered
              ? t('manager.noResult')
              : ready
                ? t('downloads.detail.ready.title')
                : t('downloads.queue.empty')}
        </strong>
        {!loading && !filtered && (
          <p className="max-w-md k-text">
            {ready
              ? t('transfer.choose')
              : t('downloads.detail.empty.description')}
          </p>
        )}
      </div>
    );
  return (
    <>
      <div className="transfer-list">
        {items.length > 16 ? (
          <Suspense
            fallback={<div role="status">{t('common.states.loading')}</div>}
          >
            <VirtualQueue items={items} renderRow={renderRow} />
          </Suspense>
        ) : (
          <div className="h-full overflow-y-auto">{items.map(renderRow)}</div>
        )}
      </div>
      {(completed || active || needsTools) && (
        <footer className="transfer-footer k-wrap">
          {needsTools ? (
            <button
              type="button"
              className="k-button danger"
              onClick={onOpenTools}
            >
              <Wrench />
              {t('manager.tools')}
            </button>
          ) : active ? (
            <span>
              <Activity aria-hidden />
              {t('transfer.active')}
            </span>
          ) : null}
          {completed && (
            <button
              type="button"
              className="k-button ms-auto"
              disabled={busy}
              onClick={() => void runAction(onCleanAll)}
            >
              <ListChecks />
              {t('downloads.queue.actions.cleanCompleted')}
            </button>
          )}
        </footer>
      )}
    </>
  );
}
