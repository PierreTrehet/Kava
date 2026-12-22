import {
  CircleAlert,
  CircleCheck,
  FolderOpen,
  LoaderCircle,
  Pause,
  Play,
  RotateCw,
  X
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { toast } from 'sonner';
import { openPath } from '@/lib/ipc';
import { i18n as messages } from '@/lib/i18n';
import { formatBytes, formatTime } from '@/lib/mediaFormat';
import type { QueueItem } from './types';

export function downloadIssue(code: string | undefined, t: TFunction): string {
  if (code === 'RECOVERED') return t('manager.interrupted');
  if (code === 'SAVE_FAILED') return t('manager.saveFailed');
  const key = code && /^[A-Z_]+$/.test(code) ? code : 'YTDLP_ERROR';
  return t('downloads.issues.' + key, {
    defaultValue: t('downloads.issues.YTDLP_ERROR')
  });
}

export function stateName(item: QueueItem, t: TFunction) {
  if (item.state === 'postprocessing') return t('manager.converting');
  if (item.state === 'canceled') return t('downloads.queue.status.canceled');
  return t('downloads.detail.state.' + item.state);
}
export async function runAction(action: () => Promise<void> | void) {
  try {
    await action();
  } catch {
    toast.error(messages.t('manager.actionFailed'));
  }
}

export function TransferStatus({
  item,
  expanded = false
}: {
  item: QueueItem;
  expanded?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const inProgress = item.state === 'downloading' || item.state === 'paused';
  const progress =
    item.progress == null || !Number.isFinite(item.progress)
      ? null
      : Math.round(Math.max(0, Math.min(item.progress, 100)));
  const playlist = item.playlistProgress;
  const rate =
    item.state === 'downloading' && item.rateKBps
      ? formatBytes(item.rateKBps * 1000, i18n.language) + '/s'
      : '';
  const remaining =
    item.state === 'downloading' && item.etaSec && item.etaSec > 0
      ? t('transfer.remaining', { time: formatTime(Math.ceil(item.etaSec)) })
      : '';
  const details =
    item.state === 'completed'
      ? expanded
        ? []
        : [
            item.sizeBytes && formatBytes(item.sizeBytes, i18n.language),
            item.folderName,
            item.playlistName
          ]
      : item.state === 'paused'
        ? [t('transfer.canResume')]
        : [rate, remaining];
  const hint = details.filter(Boolean).join('  ·  ');
  if (item.state === 'error')
    return (
      <div
        className="transfer-status"
        data-state="error"
        role={expanded ? 'alert' : undefined}
      >
        <strong>
          <CircleAlert aria-hidden />
          {stateName(item, t)}
        </strong>
        <span title={downloadIssue(item.errorReason, t)}>
          {downloadIssue(item.errorReason, t)}
        </span>
      </div>
    );
  return (
    <div className="transfer-status" data-state={item.state}>
      <strong>
        {item.state === 'completed' && <CircleCheck aria-hidden />}
        {(item.state === 'postprocessing' || item.state === 'analyzing') && (
          <LoaderCircle className="animate-spin" aria-hidden />
        )}
        {stateName(item, t)}
        {inProgress && progress !== null && <span>{progress} %</span>}
      </strong>
      {inProgress && (
        <progress
          value={progress ?? undefined}
          max={100}
          aria-label={t('downloads.queue.columns.progress')}
        />
      )}
      {hint && <span title={hint}>{hint}</span>}
      {playlist && (
        <span>
          {t('downloads.queue.progress.playlist', {
            done: playlist.done,
            total: playlist.total
          })}
        </span>
      )}
    </div>
  );
}

type TransferHandler = (id: string) => Promise<void> | void;
export type TransferActions = {
  onPause: TransferHandler;
  onResume: TransferHandler;
  onCancel: TransferHandler;
};

export type TransferCommands = TransferActions & {
  onClean: TransferHandler;
  onPlaylist: (item: QueueItem) => void;
  onFolder: (item: QueueItem) => void;
  onOpenTools: () => void;
};

export function isClosed(item: QueueItem) {
  return ['completed', 'error', 'canceled'].includes(item.state);
}

export async function copyTransferLink(item: QueueItem) {
  await navigator.clipboard.writeText(item.url);
  toast.success(messages.t('manager.copied'));
}

export function transferAction(
  item: QueueItem,
  actions: TransferActions,
  t: TFunction
) {
  if (item.state === 'completed') {
    const file = item.outPath;
    if (!file) return null;
    const last = Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\'));
    if (last < 0) return null;
    const path = file.slice(
      0,
      last === 0 || file[last - 1] === ':' ? last + 1 : last
    );
    return {
      Icon: FolderOpen,
      label: t('manager.openFolder'),
      shortLabel: t('transfer.folder'),
      title: path,
      run: () =>
        openPath(path)
          .then(() => {})
          .catch(() => {
            toast.error(t('settings.downloads.errors.openFolder'));
          })
    };
  }
  const action =
    item.state === 'postprocessing'
      ? 'cancel'
      : item.state === 'paused' || item.state === 'canceled'
        ? 'resume'
        : item.state === 'error'
          ? 'retry'
          : 'pause';
  const handler =
    action === 'cancel'
      ? actions.onCancel
      : action === 'pause'
        ? actions.onPause
        : actions.onResume;
  return {
    Icon:
      action === 'cancel'
        ? X
        : action === 'resume'
          ? Play
          : action === 'retry'
            ? RotateCw
            : Pause,
    label: t('downloads.queue.actions.' + action),
    run: () => handler(item.id)
  };
}

export function PrimaryAction({
  item,
  actions,
  expanded = false
}: {
  item: QueueItem;
  actions: TransferActions;
  expanded?: boolean;
}) {
  const { t } = useTranslation();
  const task = transferAction(item, actions, t);
  if (!task) return null;
  return (
    <button
      type="button"
      className={
        expanded && item.state !== 'postprocessing'
          ? 'k-button primary'
          : 'k-button'
      }
      title={task.title ?? task.label}
      aria-label={task.label}
      onClick={() => void runAction(task.run)}
    >
      <task.Icon />
      <span>{expanded ? task.label : (task.shortLabel ?? task.label)}</span>
    </button>
  );
}
