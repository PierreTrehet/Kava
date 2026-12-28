import { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { invoke, isTauri } from '@tauri-apps/api/core';
import {
  ArrowLeftRight,
  CheckCircle2,
  FolderOpen,
  Import,
  LoaderCircle,
  Music,
  Play,
  Video,
  X
} from 'lucide-react';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { PanelContent } from '@/components/dialogs/PanelContent';
import { formatBytes, formatDuration } from '@/lib/mediaFormat';
import {
  acceptsFiles,
  dropCost,
  presentItems,
  type DropAction,
  type DropStatus,
  type DropReceipt
} from '@/lib/conversionDrop';
import { useLibraryStore } from '@/store/libraryStore';
import { openBatch } from './batch';
import { forgetDrop, playDropped, watchDroppedQueue } from './dropPlayback';
import './file-drop.css';

type WebViewWindow = Window & {
  __KAVA_DROP__?: (event: DragEvent) => string;
};

export function FileDrop({ compact }: { compact: boolean }) {
  const { t } = useTranslation();
  const [hover, setHover] = useState(false);
  const [ticket, setTicket] = useState('');
  useEffect(watchDroppedQueue, []);
  useEffect(() => {
    if (!isTauri()) return;
    let timer: number | undefined;
    function leave() {
      window.clearTimeout(timer);
      setHover(false);
    }
    function handle(event: DragEvent) {
      // Capture OS files only. Queue rows use text/plain and retain their
      // native HTML drag handlers. The normal URI guard remains in main.tsx.
      if (!acceptsFiles(event) || !event.dataTransfer) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const data = event.dataTransfer;
      if (
        compact ||
        ticket ||
        document.querySelector('[role="dialog"][data-state="open"]')
      ) {
        data.dropEffect = 'none';
        return;
      }
      data.dropEffect = 'copy';
      window.clearTimeout(timer);
      if (event.type !== 'drop') {
        setHover(true);
        timer = window.setTimeout(leave, 500);
        return;
      }
      leave();
      const submit = (window as WebViewWindow).__KAVA_DROP__;
      if (data.files.length > 200) {
        toast.error(t('dropped.many'));
        return;
      }
      if (!data.files.length || !submit) {
        toast.error(t('dropped.unavailable'));
        return;
      }
      try {
        // Do not send text paths via IPC. Only native File objects carry
        // the user's selection. The array is valid during this event only.
        setTicket(submit(event));
      } catch {
        toast.error(t('dropped.unavailable'));
      }
    }
    window.addEventListener('dragover', handle, true);
    window.addEventListener('drop', handle, true);
    window.addEventListener('dragend', leave, true);
    return () => {
      window.removeEventListener('dragover', handle, true);
      window.removeEventListener('drop', handle, true);
      window.removeEventListener('dragend', leave, true);
      window.clearTimeout(timer);
    };
  }, [compact, ticket, t]);
  return (
    <>
      {hover && (
        <div className="file-drop-hover">
          <strong>
            <Import />
            {t('dropped.hover')}
          </strong>
        </div>
      )}
      {ticket && (
        <Review key={ticket} ticket={ticket} dismiss={() => setTicket('')} />
      )}
    </>
  );
}

function Review({ ticket, dismiss }: { ticket: string; dismiss: () => void }) {
  const { t, i18n } = useTranslation();
  const [status, setStatus] = useState<DropStatus>();
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<DropAction>();
  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    const deadline = Date.now() + 5000;
    let started = false;
    async function read() {
      try {
        const state = await invoke<DropStatus | null>('drop_status', {
          ticket
        });
        if (!active) return;
        if (state) {
          started = true;
          setStatus(state);
          if (state.error) {
            setError(state.error);
            return;
          }
          if (state.items) {
            setSelected(new Set(state.items.map((item) => item.id)));
            return;
          }
        } else if (started || Date.now() > deadline) {
          setError('EXPIRED');
          return;
        }
        timer = window.setTimeout(read, 160);
      } catch {
        if (active) setError('READ');
      }
    }
    void read();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [ticket]);
  const items = status?.items;
  const chosen = presentItems(items || [], selected);
  const bytes = chosen.reduce((size, item) => size + item.bytes, 0);
  const cost = status?.destinations && dropCost(chosen, status.destinations);
  const copyReady = !!cost?.count && !cost.unknown && !cost.insufficient;
  function close() {
    if (busy) return;
    forgetDrop(ticket);
    dismiss();
  }
  async function accept(action: DropAction) {
    if (busy || !chosen.length || error || (action === 'copy' && !copyReady))
      return;
    setBusy(action);
    try {
      const receipt = await invoke<DropReceipt>('drop_accept', {
        ticket,
        action,
        ids: chosen.map((item) => item.id)
      });
      if (action === 'copy') {
        const summary = [
          t('dropped.copied') + ' · ' + receipt.copied,
          receipt.skipped && t('dropped.known') + ' · ' + receipt.skipped,
          receipt.failed && t('common.states.error') + ' · ' + receipt.failed
        ]
          .filter(Boolean)
          .join(' / ');
        if (receipt.failed) toast.warning(summary);
        else toast.success(summary);
        useLibraryStore.getState().markRescanNeeded();
        void useLibraryStore.getState().rescanInBackground({ force: true });
        forgetDrop(ticket);
      } else if (action === 'play') {
        void playDropped(ticket, receipt.media);
      } else {
        const opened = openBatch(
          receipt.media.map((item) => ({
            id: item.id,
            title: item.name,
            path: item.path
          })),
          { onRelease: () => forgetDrop(ticket) }
        );
        if (!opened) forgetDrop(ticket);
      }
      dismiss();
    } catch (reason) {
      setError(String(reason));
      setBusy(undefined);
    }
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(value) => {
        if (!value) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="k-shade" />
        <PanelContent
          className="k-panel modal file-drop"
          aria-describedby={undefined}
        >
          <header>
            <Dialog.Title className="k-subtitle">
              <Import />
              {t('dropped.title')}
            </Dialog.Title>
            <Dialog.Close
              className="k-icon"
              disabled={!!busy}
              aria-label={t('common.actions.close')}
            >
              <X />
            </Dialog.Close>
          </header>
          {error ? (
            <p role="alert" className="text-coral">
              {t(
                error === 'FFPROBE_MISSING'
                  ? 'downloads.issues.FFPROBE_MISSING'
                  : error === 'DISK_FULL'
                    ? 'downloads.issues.DISK_FULL'
                    : error === 'EXPIRED'
                      ? 'dropped.unavailable'
                      : 'dropped.changed'
              )}
            </p>
          ) : !items ? (
            <p className="k-info">
              <LoaderCircle className="animate-spin" />
              <span role="status">{t('manager.verifying')}</span>
              {!!status?.total && (
                <span aria-live="off">
                  {status.checked} / {status.total}
                </span>
              )}
            </p>
          ) : (
            <>
              {!!status?.folders.length && (
                <p className="file-drop-folders k-muted">
                  <FolderOpen />
                  <bdi>{status.folders.join(' · ')}</bdi>
                </p>
              )}
              {!!status?.skipped && (
                <p className="k-muted">
                  {t('dropped.skipped')} · {status.skipped}
                </p>
              )}
              {!!status?.duplicates && (
                <p className="k-muted">
                  {t('conversion.batch.duplicate')} · {status.duplicates}
                </p>
              )}
              {status?.truncated && (
                <p role="alert" className="text-coral">
                  {t('dropped.truncated')}
                </p>
              )}
              {!items.length ? (
                <p role="alert">{t('conversion.tools.noTrack')}</p>
              ) : (
                <>
                  <div className="k-line">
                    <strong role="status" aria-atomic="true">
                      {t('downloads.playlist.modal.selectionCount', {
                        selected: chosen.length,
                        total: items.length
                      })}{' '}
                      · {formatBytes(bytes, i18n.language)}
                    </strong>
                    <button
                      className="k-button quiet"
                      disabled={!!busy}
                      onClick={() =>
                        setSelected(
                          new Set(
                            chosen.length === items.length
                              ? []
                              : items.map((item) => item.id)
                          )
                        )
                      }
                    >
                      {t(
                        chosen.length === items.length
                          ? 'common.actions.deselectAll'
                          : 'common.actions.selectAll'
                      )}
                    </button>
                  </div>
                  <ul className="file-drop-list">
                    {items.map((item) => (
                      <li key={item.id}>
                        <label>
                          <input
                            type="checkbox"
                            checked={selected.has(item.id)}
                            disabled={!!busy}
                            onChange={(event) => {
                              const next = new Set(selected);
                              if (event.target.checked) next.add(item.id);
                              else next.delete(item.id);
                              setSelected(next);
                            }}
                          />
                          {item.kind === 'video' ? <Video /> : <Music />}
                          <span className="min-w-0">
                            <strong
                              className="block truncate"
                              title={item.name}
                              dir="auto"
                            >
                              {item.name}
                            </strong>
                            <small className="k-muted block truncate">
                              {[
                                item.folder,
                                formatDuration(item.durationSec),
                                formatBytes(item.bytes, i18n.language)
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            </small>
                          </span>
                          {item.known && (
                            <small className="file-drop-known">
                              <CheckCircle2 />
                              {t('dropped.known')}
                            </small>
                          )}
                        </label>
                      </li>
                    ))}
                  </ul>
                  {chosen.length > 0 && (
                    <div className="file-drop-help">
                      <p>{t('dropped.copyHint')}</p>
                      {cost && cost.count > 0 && (
                        <p className="k-muted">
                          <strong>
                            {formatBytes(cost.bytes, i18n.language)}
                          </strong>{' '}
                          → {cost.destinations.join(' · ')}
                        </p>
                      )}
                      {(!cost || cost.unknown || cost.insufficient) && (
                        <p role="alert" className="text-coral">
                          {t(
                            cost?.insufficient
                              ? 'downloads.issues.DISK_FULL'
                              : 'dropped.unknown'
                          )}
                        </p>
                      )}
                    </div>
                  )}
                  <div className="file-drop-actions">
                    <button
                      className="k-button primary"
                      disabled={!!busy || !chosen.length}
                      onClick={() => void accept('play')}
                    >
                      <Play />
                      {t('dropped.play')}
                    </button>
                    <button
                      className="k-button"
                      disabled={!!busy || !copyReady}
                      onClick={() => void accept('copy')}
                    >
                      {busy === 'copy' ? (
                        <LoaderCircle className="animate-spin" />
                      ) : (
                        <Import />
                      )}
                      {t('dropped.copy')}
                    </button>
                    <button
                      className="k-button"
                      disabled={!!busy || !chosen.length}
                      onClick={() => void accept('convert')}
                    >
                      <ArrowLeftRight />
                      {t('conversion.dialog.actions.convert')}
                    </button>
                  </div>
                </>
              )}
            </>
          )}
          <footer>
            <Dialog.Close className="k-button" disabled={!!busy}>
              {t(error ? 'common.actions.close' : 'common.actions.cancel')}
            </Dialog.Close>
          </footer>
        </PanelContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
