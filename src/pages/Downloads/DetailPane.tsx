import { TransferReport } from './TransferReport';
import { PanelContent } from '@/components/dialogs/PanelContent';
import * as Dialog from '@radix-ui/react-dialog';
import {
  ArrowDownToLine,
  CalendarDays,
  Copy,
  Folder,
  FolderPlus,
  ListMusic,
  ListX,
  Wrench,
  X
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { MediaArtwork } from '@/components/media/MediaArtwork';
import { SourceLabel } from '@/components/icons/SourceLabel';
import { formatDuration, formatBytes } from '@/lib/mediaFormat';
import type { QueueItem } from './types';
import {
  PrimaryAction,
  runAction,
  TransferStatus,
  copyTransferLink,
  isClosed,
  type TransferCommands
} from './TransferStatus';

type Props = {
  item: QueueItem;
  onClose: () => void;
  actions: TransferCommands;
};
export default function DetailPane({ item, onClose, actions }: Props) {
  const { t, i18n } = useTranslation();
  const title = item.meta?.title || item.url;
  const done = item.state === 'completed';
  const destination = item.outPath || item.folderPath;
  const facts = [
    [
      t('downloads.detail.info.format'),
      t('common.labels.' + item.kind) + ' ' + item.format.toUpperCase()
    ],
    [t('downloads.detail.info.duration'), formatDuration(item.meta?.duration)],
    [
      t('manager.size'),
      item.sizeBytes ? formatBytes(item.sizeBytes, i18n.language) : null
    ]
  ];
  function show(open: () => void) {
    onClose();
    open();
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="k-shade subtle" />
        <PanelContent className="k-panel drawer transfer-detail">
          <header>
            <Dialog.Title className="k-subtitle">
              <ArrowDownToLine aria-hidden />
              {t('transfer.details')}
            </Dialog.Title>
            <Dialog.Close
              className="k-icon"
              aria-label={t('common.actions.close')}
            >
              <X />
            </Dialog.Close>
          </header>
          <div className="detail-body k-scroll">
            <div className="detail-media" data-kind={item.kind}>
              <div className="transfer-preview">
                <MediaArtwork
                  large
                  source={item.meta?.thumbUrl}
                  title={title}
                  kind={item.kind}
                  mediaPath={item.outPath}
                  revision={item.sizeBytes}
                />
              </div>
              <div className="min-w-0">
                <h3
                  dir="auto"
                  className="k-subtitle line-clamp-3 wrap-anywhere"
                  title={title}
                >
                  {title}
                </h3>
                <Dialog.Description className="k-muted k-wrap mt-1">
                  <SourceLabel source={item.sourceLabel} />
                  {item.meta?.uploader && (
                    <>
                      <span aria-hidden>·</span>
                      <bdi className="truncate">{item.meta.uploader}</bdi>
                    </>
                  )}
                </Dialog.Description>
              </div>
            </div>
            <section
              className="transfer-live"
              data-state={item.state}
              aria-label={t('downloads.detail.info.state')}
            >
              <TransferStatus item={item} expanded />
              <div className="k-wrap">
                <PrimaryAction item={item} actions={actions} expanded />
                {item.state === 'error' && (
                  <button
                    className="k-button"
                    onClick={() => show(actions.onOpenTools)}
                  >
                    <Wrench />
                    {t('manager.tools')}
                  </button>
                )}
                {!isClosed(item) && item.state !== 'postprocessing' && (
                  <button
                    className="k-button"
                    onClick={() =>
                      void runAction(() => actions.onCancel(item.id))
                    }
                  >
                    <X />
                    {t('downloads.queue.actions.cancel')}
                  </button>
                )}
              </div>
            </section>
            <TransferReport item={item} onClose={onClose} />
            <dl className="transfer-facts">
              {facts.map(([label, value]) =>
                value ? (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ) : null
              )}
            </dl>
            <dl className="detail-properties">
              {Number.isFinite(item.createdAt) && (
                <div>
                  <CalendarDays aria-hidden />
                  <dt>{t('downloads.queue.columns.added')}</dt>
                  <dd>
                    {new Intl.DateTimeFormat(i18n.language, {
                      dateStyle: 'medium',
                      timeStyle: 'short'
                    }).format(item.createdAt)}
                  </dd>
                </div>
              )}
              {(destination || item.folderName) && (
                <div>
                  <Folder aria-hidden />
                  <dt>{t('workspace.destination')}</dt>
                  <dd>
                    <bdi>{item.folderName}</bdi>
                    {destination && (
                      <span dir="ltr" className="block select-text">
                        {destination}
                      </span>
                    )}
                  </dd>
                </div>
              )}
              {item.playlistName && (
                <div>
                  <ListMusic aria-hidden />
                  <dt>{t('downloads.labels.playlist')}</dt>
                  <dd dir="auto">{item.playlistName}</dd>
                </div>
              )}
            </dl>
            {done && (
              <div className="detail-organize k-wrap">
                <button
                  className="k-button"
                  onClick={() => show(() => actions.onPlaylist(item))}
                >
                  <ListMusic />
                  {t('downloads.queue.actions.associatePlaylist')}
                </button>
                <button
                  className="k-button"
                  onClick={() => show(() => actions.onFolder(item))}
                >
                  <FolderPlus />
                  {t('downloads.queue.actions.associateFolder')}
                </button>
              </div>
            )}
          </div>
          <footer>
            {item.url && (
              <button
                className="k-button"
                onClick={() => void runAction(() => copyTransferLink(item))}
              >
                <Copy />
                {t('manager.copyLink')}
              </button>
            )}
            {isClosed(item) && (
              <button
                className="k-button danger"
                onClick={() => void runAction(() => actions.onClean(item.id))}
              >
                <ListX />
                {t('manager.removeQueue')}
              </button>
            )}
          </footer>
        </PanelContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
