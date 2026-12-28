import { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { Cast, ChevronRight, CircleStop, RefreshCw, X } from 'lucide-react';
import { NetworkAddress } from '@/components/nearby/NetworkAddress';
import {
  networkChoice,
  type NetworkAdapter,
  type Status
} from '@/components/nearby/model';
import type { LibraryEntry } from '@/store/libraryStore';
import { useDesk } from '@/store/deskStore';
import { usePlayerStore } from '@/store/playerStore';
import { formatTime } from '@/lib/mediaFormat';
import {
  available,
  startCast,
  stopCast,
  useDesktopCast
} from './DesktopCastSession';
import './DesktopCast.css';

type Props = {
  entry: LibraryEntry;
  video?: boolean;
  container?: HTMLElement | null;
};
export function DesktopCastButton({ entry, video = false, container }: Props) {
  const { t } = useTranslation();
  const { panel, phase, issue, position } = useDesktopCast();
  const discreet = useDesk((s) => s.discreet || s.privateId === entry.id);
  const privateQueue = usePlayerStore((s) => s.privateQueue);
  const key = (video ? 'video:' : 'bar:') + entry.id;
  const label = phase ? 'Google Cast · ' + t('cast.' + phase) : t('cast.open');
  const [adapters, setAdapters] = useState<NetworkAdapter[]>([]);
  const [address, setAddress] = useState('');
  const [pending, setPending] = useState(false);
  const request = useRef(0);
  const refresh = async () => {
    const serial = ++request.current;
    setPending(true);
    useDesktopCast.setState({ issue: undefined });
    try {
      const data = await invoke<Pick<Status, 'interfaces'>>('nearby_status', {
        network: true
      });
      if (request.current !== serial) return;
      const list = data.interfaces ?? [];
      setAdapters(list);
      setAddress(
        (old) =>
          networkChoice(
            list.map((item) => item.address),
            undefined,
            old
          ).address
      );
    } catch {
      if (request.current === serial) {
        setAdapters([]);
        setAddress('');
        useDesktopCast.setState({ issue: 'network' });
      }
    } finally {
      if (request.current === serial) setPending(false);
    }
  };
  useEffect(
    () => () => {
      ++request.current;
      if (useDesktopCast.getState().panel === key)
        useDesktopCast.setState({ panel: undefined, issue: undefined });
    },
    [key]
  );
  const show = (open: boolean) => {
    request.current++;
    const disabled = open && !phase && !available(entry);
    useDesktopCast.setState({
      panel: open ? key : undefined,
      issue: disabled ? 'media' : undefined
    });
    if (open && !phase && !disabled) void refresh();
  };
  return (
    <Dialog.Root open={panel === key} onOpenChange={show}>
      <Dialog.Trigger asChild>
        <button
          type="button"
          className={
            'desktop-cast ' + (video ? 'video-control' : 'k-playback-action')
          }
          title={label}
          aria-label={label}
          aria-pressed={!!phase}
        >
          <Cast />
        </button>
      </Dialog.Trigger>
      <Dialog.Portal container={container}>
        <Dialog.Overlay className={video ? 'video-shade' : 'k-shade'} />
        <Dialog.Content
          className={
            'k-panel modal desktop-cast-panel' + (video ? ' video-tools' : '')
          }
          onKeyDown={(e) => e.stopPropagation()}
        >
          <header>
            <div>
              <Dialog.Title className="k-subtitle">
                <Cast aria-hidden />
                Google Cast
              </Dialog.Title>
              {issue !== 'media' && (
                <p className="k-muted truncate" dir="auto">
                  {discreet || privateQueue
                    ? t('cast.privateTitle')
                    : entry.title}
                </p>
              )}
            </div>
            <Dialog.Close
              className="k-icon"
              aria-label={t('common.actions.close')}
            >
              <X />
            </Dialog.Close>
          </header>
          <Dialog.Description className="k-text">
            {phase === 'waiting' || phase === 'starting'
              ? t('cast.untilReady')
              : phase
                ? t('cast.controls')
                : issue === 'media'
                  ? t('cast.media')
                  : t('cast.setup')}
          </Dialog.Description>
          {phase ? (
            <div className="cast-status">
              <strong role="status">{t('cast.' + phase)}</strong>
              {position !== undefined && (
                <span dir="ltr">{formatTime(position)}</span>
              )}
            </div>
          ) : (
            issue !== 'media' && (
              <>
                <div className="cast-network">
                  {adapters.length ? (
                    <NetworkAddress
                      adapters={adapters}
                      address={address}
                      choose={setAddress}
                    />
                  ) : (
                    <p className="k-muted" role="status">
                      {pending
                        ? t('common.states.loading')
                        : !issue
                          ? t('link.noAddress')
                          : null}
                    </p>
                  )}
                  <button
                    type="button"
                    className="k-icon"
                    title={t('link.refreshAddresses')}
                    aria-label={t('link.refreshAddresses')}
                    onClick={refresh}
                    disabled={pending}
                  >
                    <RefreshCw />
                  </button>
                </div>
                <p className="k-muted">{t('cast.privacy')}</p>
              </>
            )
          )}
          {issue && issue !== 'media' && (
            <p role="alert">{t('cast.' + issue)}</p>
          )}
          <footer>
            <Dialog.Close className="k-button">
              {t(
                phase || issue === 'media'
                  ? 'common.actions.close'
                  : 'common.actions.cancel'
              )}
            </Dialog.Close>
            {phase ? (
              <button
                type="button"
                className="k-button danger"
                disabled={phase === 'stopping'}
                onClick={() => stopCast()}
              >
                <CircleStop />
                {t('cast.stop')}
              </button>
            ) : (
              issue !== 'media' && (
                <button
                  type="button"
                  className="k-button primary"
                  disabled={pending || !address}
                  onClick={() => void startCast(entry, address)}
                >
                  {t('cast.start')}
                  <ChevronRight />
                </button>
              )
            )}
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function DesktopCastStop() {
  const { t } = useTranslation();
  const phase = useDesktopCast((s) => s.phase);
  if (!phase) return null;
  return (
    <button
      type="button"
      className="k-playback-action desktop-cast"
      aria-label={t('cast.stop')}
      title={t('cast.stop')}
      disabled={phase === 'stopping'}
      aria-pressed
      onClick={() => stopCast()}
    >
      <Cast />
    </button>
  );
}
