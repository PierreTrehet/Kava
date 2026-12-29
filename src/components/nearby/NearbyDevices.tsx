import { useLinkLabels, isolate } from './labels';
import { useTranslation } from 'react-i18next';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  ChevronRight,
  CircleCheck,
  CircleStop,
  ListMusic,
  LoaderCircle,
  LockKeyhole,
  MonitorSmartphone,
  QrCode,
  Radio,
  RefreshCw,
  Send,
  ShieldCheck,
  Smartphone,
  Tv,
  Unlink,
  Wifi,
  WifiOff,
  X
} from 'lucide-react';
import { PanelContent } from '@/components/dialogs/PanelContent';
import { useLibraryStore } from '@/store/libraryStore';
import { useOrganizer } from '@/store/organizerStore';
import { usePlaylistStore } from '@/store/playlistStore';
import { NetworkAddress, networkLabel } from './NetworkAddress';
import {
  manualCode,
  networkChoice,
  selectionSummary,
  streamingActive,
  streamingSources,
  tvAccess,
  type Code,
  type Common,
  type Live,
  type Page,
  type Peer
} from './model';

export function ConfirmButton({
  label,
  children,
  action,
  danger = true,
  disabled = false,
  className = 'k-button danger'
}: {
  label: ReactNode;
  children: ReactNode;
  action: () => void;
  danger?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <Dialog.Root>
      <Dialog.Trigger disabled={disabled} className={className}>
        {label}
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="nearby-shade nearby-subshade" />
        <PanelContent className="nearby-panel nearby-confirm">
          <Dialog.Title className="k-subtitle">{label}</Dialog.Title>
          <Dialog.Description className="k-muted">
            {children}
          </Dialog.Description>
          <div className="k-wrap">
            <Dialog.Close className="k-button">{t('link.cancel')}</Dialog.Close>
            <Dialog.Close
              disabled={disabled}
              className={danger ? 'k-button danger' : 'k-button primary'}
              onClick={action}
            >
              {t('link.confirm')}
            </Dialog.Close>
          </div>
        </PanelContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Qr({ code }: { code: Code }) {
  const { t } = useTranslation();
  const { width, cells } = code;
  const path = useMemo(() => {
    let dark = '';
    for (let index = 0; index < cells.length; index++) {
      if (cells[index] === '1')
        dark +=
          'M' +
          (4 + (index % width)) +
          ' ' +
          (4 + Math.floor(index / width)) +
          'h1v1h-1z';
    }
    return dark;
  }, [width, cells]);
  return (
    <svg
      className="nearby-qr"
      role="img"
      aria-label={t('link.qrAlt')}
      viewBox={'0 0 ' + (width + 8) + ' ' + (width + 8)}
      shapeRendering="crispEdges"
    >
      <rect width="100%" height="100%" fill="white" />
      <path d={path} fill="#081b11" />
    </svg>
  );
}

function InvitationCard({
  live,
  run,
  busy
}: { live: Live } & Pick<Common, 'run' | 'busy'>) {
  const { t, number } = useLinkLabels();
  const invitation = live.invitation;
  const [time, setTime] = useState(Date.now);
  useEffect(() => {
    if (!invitation?.expires) return;
    const timer = window.setInterval(() => setTime(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [invitation?.expires]);
  const left = invitation
    ? Math.min(120, Math.ceil((invitation.expires - time) / 1000))
    : 0;
  if (!invitation || left <= 0)
    return (
      <div className="nearby-intro">
        <div className="nearby-symbol">
          <QrCode />
        </div>
        <h3 className="k-subtitle">{t('link.pair')}</h3>
        <p>{t('link.pairHint')}</p>
        <button
          disabled={busy}
          className="k-button primary"
          onClick={() => void run({ type: 'invite' })}
        >
          <QrCode />
          {t('link.invite')}
        </button>
        <p className="nearby-note">{t('link.expiry')}</p>
      </div>
    );
  if ('pending' in invitation) {
    const pending = invitation.pending;
    return (
      <div className="nearby-intro">
        <div className="nearby-symbol">
          <ShieldCheck />
        </div>
        <div className="nearby-eyebrow">{t('link.verifyPair')}</div>
        <h3 className="k-subtitle" dir="auto">
          {pending.name}
        </h3>
        <p>
          {pending.remember ? t('link.rememberPair') : t('link.temporaryPair')}
        </p>
        <strong className="nearby-compare" dir="ltr">
          {manualCode(pending.comparison)}
        </strong>
        <p>{t('link.codeMatch')}</p>
        {pending.approved ? (
          <span className="nearby-pill">
            <LoaderCircle className="nearby-spin" />
            {t('link.awaitPhone')}
          </span>
        ) : (
          <button
            className="k-button primary"
            disabled={busy}
            onClick={() =>
              void run({ type: 'confirm', id: pending.id, accept: true })
            }
          >
            <CircleCheck />
            {t('link.authorize')}
          </button>
        )}
        <button
          className="k-button quiet"
          disabled={busy}
          onClick={() =>
            void run({ type: 'confirm', id: pending.id, accept: false })
          }
        >
          <X />
          {t('link.decline')}
        </button>
        <span className="nearby-note">
          {t('link.remaining', { time: number(left) })}
        </span>
      </div>
    );
  }
  return (
    <div className="nearby-invitation">
      <div className="k-line">
        <h3 className="k-minor">{t('link.scan')}</h3>
        <button
          className="k-icon"
          aria-label={t('link.invalidateAndClose')}
          title={t('link.invalidate')}
          disabled={busy}
          onClick={() => void run({ type: 'cancelInvite' })}
        >
          <X />
        </button>
      </div>
      <Qr code={invitation} />
      <div className="k-line">
        <span className="nearby-note">
          {t('link.singleUse', { time: number(left) })}
        </span>
        <button
          className="k-button quiet"
          disabled={busy}
          onClick={() => void run({ type: 'invite' })}
        >
          <RefreshCw />
          {t('link.renew')}
        </button>
      </div>
      <p className="nearby-note">{t('link.androidScan')}</p>
      <details key={invitation.expires}>
        <summary>{t('link.manual')}</summary>
        <dl className="nearby-codes">
          <dt>{t('link.endpoint')}</dt>
          <dd dir="ltr">{live.endpoint}</dd>
          <dt>{t('link.fingerprint')}</dt>
          <dd dir="ltr">{manualCode(invitation.pin)}</dd>
          <dt>{t('link.singleCode')}</dt>
          <dd dir="ltr">{manualCode(invitation.manual)}</dd>
        </dl>
      </details>
    </div>
  );
}

function Phone({
  peer,
  state,
  run,
  busy,
  navigate
}: { peer: Peer; navigate: (page: Page, peer: string) => void } & Common) {
  const { t, date, titles, playlists } = useLinkLabels();
  const last = state.live?.lastSeen[peer.id] ?? 0;
  const seen = !!last && state.time - last < 60_000;
  const shared = peer.selection.ids.length + peer.selection.playlistIds.length;
  const items = useLibraryStore((s) => s.items);
  const details = useOrganizer((s) => s.details);
  const lists = usePlaylistStore((s) => s.playlists);
  const streaming = useMemo(() => {
    const grant = peer.streaming;
    if (!grant || !streamingActive(grant)) return null;
    const source = streamingSources(items, lists, details);
    return selectionSummary(grant, source.items, source.lists);
  }, [peer.streaming, items, lists, details]);
  const tv = tvAccess(state.live, peer);
  const receiver = state.live?.cast?.[peer.id];
  return (
    <article className="nearby-card">
      <div className="k-line">
        <div className="nearby-title">
          <Smartphone />
          <div>
            <h3 className="k-minor" dir="auto">
              {peer.name}
            </h3>
            <span className="nearby-note">
              {peer.temporary
                ? t('link.temporary')
                : t('link.pairedAt', { date: date(peer.created) })}
            </span>
          </div>
        </div>
        <span className={'nearby-pill' + (seen ? ' is-live' : '')}>
          {seen ? <Radio /> : <WifiOff />}
          {seen ? t('link.recent') : t('link.offline')}
        </span>
      </div>
      {last > 0 && (
        <span className="nearby-note">
          {t('link.seen', { date: date(last) })}
        </span>
      )}
      <div className="nearby-note">
        {!shared && !streaming && t('link.private')}
        {shared > 0 &&
          t('link.accessQuantity', {
            lists: playlists(peer.selection.playlistIds.length),
            titles: titles(peer.selection.ids.length)
          })}
        {streaming && peer.streaming && (
          <p>
            {t('link.streaming')} ·{' '}
            {peer.streaming.all ? t('link.streamAll') : t('link.streamManual')}
            {!!peer.streaming.playlistIds.length &&
              ' · ' + playlists(peer.streaming.playlistIds.length)}
            {!streaming.invalid && ' · ' + titles(streaming.ids.length)}
          </p>
        )}
      </div>
      {tv && !tv.allow ? (
        <div className="nearby-private" role="status">
          <Tv />
          <p>
            {receiver
              ? t('link.tvActive', { address: isolate(receiver) })
              : t('link.tvReady')}
          </p>
        </div>
      ) : (
        !!state.live &&
        !!shared &&
        !peer.policy.stream && (
          <p className="nearby-note">{t('link.tvNeedsStream')}</p>
        )
      )}
      <div className="k-wrap">
        <button
          className="k-button primary"
          onClick={() => navigate('send', peer.id)}
        >
          <Send />
          {t('link.send')}
        </button>
        <button
          className="k-button"
          onClick={() => navigate('streaming', peer.id)}
        >
          <Radio />
          {t('link.streaming')}
        </button>
        <button className="k-button" onClick={() => navigate('share', peer.id)}>
          <ListMusic />
          {t('link.shareAccess')}
        </button>
        {tv &&
          (tv.allow ? (
            <ConfirmButton
              key={tv.epoch}
              className="k-button"
              disabled={
                busy ||
                !state.live ||
                !state.interfaces?.some(
                  (item) => item.address === state.live?.address
                )
              }
              danger={false}
              action={() => void run(tv)}
              label={
                <>
                  <Tv />
                  {t('link.tvGrant')}
                </>
              }
            >
              {t('link.tvHint', { name: isolate(peer.name) })}
            </ConfirmButton>
          ) : (
            <button
              className="k-button danger"
              disabled={busy}
              onClick={() => void run(tv)}
            >
              <CircleStop />
              {t('link.tvRevoke')}
            </button>
          ))}
        <ConfirmButton
          className="k-button quiet"
          disabled={busy}
          action={() =>
            void run({ type: 'forget', peer: peer.id }, t('link.revokedHint'))
          }
          label={
            <>
              <Unlink />
              {t('link.revoke')}
            </>
          }
        >
          {t('link.revokeHint', { name: isolate(peer.name) })}
        </ConfirmButton>
      </div>
    </article>
  );
}

export function NearbyDevices({
  state,
  run,
  busy,
  refresh,
  navigate
}: Common & {
  refresh: () => void;
  navigate: (page: Page, peer: string) => void;
}) {
  const { t, number } = useLinkLabels();
  const { live, peers } = state;
  const [choice, setChoice] = useState('');
  const adapters = state.interfaces ?? [];
  const current = adapters.find((item) => item.address === live?.address);
  const { address, choices, missing } = networkChoice(
    adapters.map((item) => item.address),
    live?.address,
    choice
  );
  const addresses = address ? (
    <NetworkAddress
      adapters={adapters.filter((item) => choices.includes(item.address))}
      address={address}
      choose={setChoice}
    />
  ) : null;
  const move = (
    <>
      {addresses}
      {address && (
        <ConfirmButton
          key={address}
          label={t('link.move')}
          disabled={busy}
          danger={false}
          className="k-button primary"
          action={() =>
            void run(
              { type: 'rebind', address },
              peers.length ? t('link.moved') : t('link.newQr')
            )
          }
        >
          {t('link.moveHint', { address: isolate(address) })}
        </ConfirmButton>
      )}
    </>
  );
  const update = (
    <button className="k-button quiet" onClick={refresh} disabled={busy}>
      <RefreshCw />
      {t('link.refreshAddresses')}
    </button>
  );
  async function start() {
    if (!address) return;
    const result = await run({ type: 'start', address });
    if (result?.live && !result.peers.length) await run({ type: 'invite' });
  }
  return (
    <div className="nearby-scroll nearby-devices">
      <div className="nearby-stack">
        {peers.some((phone) => !phone.temporary) && (
          <section className="nearby-card">
            <label className="nearby-switch">
              <input
                type="checkbox"
                checked={state.autoStart}
                disabled={busy}
                onChange={(event) =>
                  void run({
                    type: 'autoStart',
                    enabled: event.currentTarget.checked
                  })
                }
              />
              <span>
                <strong>{t('link.autoStart')}</strong>
                <small>{t('link.autoStartHint')}</small>
              </span>
            </label>
            {state.autoStart && state.manualNetwork && (
              <p className="nearby-warning" role="status">
                {t('link.manualNetwork')}
              </p>
            )}
          </section>
        )}
        <section className="nearby-card nearby-pair">
          {current?.kind === 'virtual' && (
            <p className="nearby-warning" role="status">
              {t('link.virtualHint')}
            </p>
          )}
          {live && !missing ? (
            <InvitationCard live={live} run={run} busy={busy} />
          ) : live ? (
            <div className="nearby-intro" role="status">
              <div className="nearby-symbol">
                <WifiOff />
              </div>
              <h3 className="k-subtitle">{t('link.networkChanged')}</h3>
              <p>{t('link.networkHint')}</p>
              {move}
              {update}
            </div>
          ) : (
            <div className="nearby-intro">
              <div className="nearby-symbol">
                <MonitorSmartphone />
              </div>
              <h3 className="k-subtitle">
                {peers.length ? t('link.reconnect') : t('link.connect')}
              </h3>
              <p>{t('link.privateWifi')}</p>
              {address ? (
                <>
                  {addresses}
                  <button
                    className="k-button primary"
                    disabled={busy}
                    onClick={() => void start()}
                  >
                    <Wifi />{' '}
                    {peers.length
                      ? t('link.startSharing')
                      : t('link.startAndInvite')}
                  </button>
                </>
              ) : (
                <p className="nearby-warning">{t('link.noAddress')}</p>
              )}
              {update}
            </div>
          )}
        </section>
        {live && (
          <section className="nearby-card">
            <div className="k-line">
              <div>
                <h3 className="k-minor" dir="ltr">
                  {current
                    ? networkLabel(
                        current,
                        t('link.virtualNetwork'),
                        live.endpoint
                      )
                    : live.endpoint}
                </h3>
                <p className="nearby-note">
                  {missing
                    ? t('link.addressLost')
                    : live.discovery
                      ? t('link.discoveryActive')
                      : t('link.manualAvailable')}
                </p>
              </div>
              <button
                className="k-button danger"
                disabled={busy}
                onClick={() =>
                  void run({ type: 'stop' }, t('link.sharingStopped'))
                }
              >
                <CircleStop />
                {t('link.stop')}
              </button>
            </div>
            {!missing && choices.length > 0 && (
              <details
                className="nearby-help"
                open={current?.kind === 'virtual' || undefined}
              >
                <summary>
                  <ChevronRight />
                  {t('link.changeAddress')}
                </summary>
                <div className="nearby-stack">
                  {move}
                  {update}
                </div>
              </details>
            )}
            <p className="nearby-note">{t('link.closeHint')}</p>
          </section>
        )}
      </div>
      <div className="nearby-stack">
        <div className="k-line">
          <h3 className="k-subtitle">{t('link.phones')}</h3>
          <span className="nearby-pill">{number(peers.length)}</span>
        </div>
        {peers.map((peer) => (
          <Phone key={peer.id} {...{ state, run, busy, peer, navigate }} />
        ))}
        {!peers.length && (
          <section className="nearby-card nearby-steps">
            <div className="nearby-title">
              <QrCode />
              <strong>{t('link.scanStep')}</strong>
            </div>
            <p>{t('link.scanStepHint')}</p>
            <div className="nearby-title">
              <ShieldCheck />
              <strong>{t('link.checkStep')}</strong>
            </div>
            <p>{t('link.checkStepHint')}</p>
            <div className="nearby-title">
              <ListMusic />
              <strong>{t('link.shareStep')}</strong>
            </div>
            <p>{t('link.shareStepHint')}</p>
          </section>
        )}
        <div className="nearby-private">
          <LockKeyhole />
          <p>{t('link.privacy')}</p>
        </div>
        <details className="nearby-help">
          <summary>
            <ChevronRight />
            {t('link.trouble')}
          </summary>
          <p>{t('link.troubleHint')}</p>
          <p>{t('link.troubleAddress')}</p>
          <ConfirmButton
            disabled={busy}
            action={() => void run({ type: 'rotate' }, t('link.resetDone'))}
            label={t('link.reset')}
          >
            {t('link.resetHint')}
          </ConfirmButton>
        </details>
      </div>
    </div>
  );
}
