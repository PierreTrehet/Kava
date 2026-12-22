import { PanelContent } from '@/components/dialogs/PanelContent';
import * as Dialog from '@radix-ui/react-dialog';
import { CircleAlert, FolderOpen, ShieldCheck, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { UpdateProgress } from '@/lib/ipc';
import { formatBytes } from '@/lib/mediaFormat';

export type UpdateView = {
  target: 'Kava' | 'yt-dlp';
  state: 'running' | 'done' | 'error';
  message?: string;
};
type Props = {
  view: UpdateView;
  transfer: UpdateProgress | null;
  canceling: boolean;
  onCancel: () => void;
  onHide: () => void;
  onOpenFolder: () => void;
};
export default function UpdateDialog({
  view,
  transfer,
  canceling,
  onCancel,
  onHide,
  onOpenFolder
}: Props) {
  const { t, i18n } = useTranslation();
  const app = view.target === 'Kava';
  const active = view.state === 'running';
  const done = view.state === 'done';
  const verifying = active && transfer?.verifying;
  const Icon = view.state === 'error' ? CircleAlert : ShieldCheck;
  const title =
    view.state === 'error'
      ? t('settings.system.errors.updateFailed')
      : app
        ? t(done ? 'preferences.verified' : 'preferences.transfer')
        : t(
            done ? 'settings.system.upToDate' : 'settings.system.updatingYtdlp'
          );
  const percent = done
    ? 100
    : active && transfer?.total
      ? Math.min(100, Math.round((transfer.bytes * 100) / transfer.total))
      : undefined;
  const bytes =
    active && transfer
      ? [
          formatBytes(transfer.bytes, i18n.language),
          transfer.total && formatBytes(transfer.total, i18n.language)
        ]
          .filter(Boolean)
          .join(' / ')
      : '';
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onHide();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="k-shade" />
        <PanelContent className="k-panel modal update-dialog">
          <header>
            <div>
              <Dialog.Title className="k-subtitle flex items-center gap-3">
                <Icon className="shrink-0" />
                <span>{title}</span>
              </Dialog.Title>
              <Dialog.Description className="k-text k-muted mt-2">
                {t('preferences.integrity')}
              </Dialog.Description>
            </div>
            <Dialog.Close
              className="k-icon"
              aria-label={t('common.actions.close')}
            >
              <X />
            </Dialog.Close>
          </header>
          <div>
            <div className="k-line">
              <strong>{view.target}</strong>
              {percent !== undefined && <strong>{percent} %</strong>}
            </div>
            {view.state !== 'error' && (
              <progress
                aria-label={view.target}
                className="update-progress"
                value={percent}
                max={100}
              />
            )}
            {active && (
              <span className="k-muted k-text">
                {verifying
                  ? t('manager.verifying')
                  : bytes || t('common.states.processing')}
              </span>
            )}
          </div>
          <div
            role="status"
            className={'k-info' + (view.state === 'error' ? ' failed' : '')}
          >
            <Icon />
            <span className="break-words">
              {view.message ||
                t(app ? 'preferences.manual' : 'preferences.independent')}
            </span>
          </div>
          <footer>
            {active && (
              <button
                type="button"
                className="k-button"
                onClick={onCancel}
                disabled={!!verifying || canceling}
              >
                {canceling
                  ? t('common.states.processing')
                  : t('common.actions.cancel')}
              </button>
            )}
            {done && app && (
              <button type="button" className="k-button" onClick={onOpenFolder}>
                <FolderOpen />
                {t('manager.openFolder')}
              </button>
            )}
            <Dialog.Close className="k-button primary">
              {t(active ? 'preferences.background' : 'common.actions.close')}
            </Dialog.Close>
          </footer>
        </PanelContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
