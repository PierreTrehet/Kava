import { useLinkLabels, isolate } from './labels';
import { useTranslation } from 'react-i18next';
import { useState } from 'react';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  Clock3,
  Eraser,
  Inbox,
  Link,
  ListMusic,
  Play,
  Smartphone,
  Trash2
} from 'lucide-react';
import { Virtuoso } from 'react-virtuoso';
import { useLibraryStore } from '@/store/libraryStore';
import { usePlayerStore } from '@/store/playerStore';
import { startMedia } from '@/store/videoStore';
import { canPlay } from '@/lib/hybrid';
import { formatTime } from '@/lib/mediaFormat';
import { ConfirmButton } from './NearbyDevices';
import {
  activeBatch,
  enoughSpace,
  type Common,
  type Incoming,
  type Outgoing,
  type Peer
} from './model';

function BatchBadge({ batch }: { batch: Incoming | Outgoing }) {
  const { t, number } = useLinkLabels();
  const selected = 'confirmed' in batch ? batch.confirmed : null;
  const partial =
    selected != null && selected > 0 && selected < batch.count
      ? { done: number(selected), total: number(batch.count) }
      : undefined;
  const status = {
    waiting: t('link.waiting'),
    accepted: partial ? t('link.partialAccepted', partial) : t('link.accepted'),
    received: partial ? t('link.partialReceived', partial) : t('link.received'),
    revoked: t('link.withdrawn'),
    declined: t('link.declined')
  }[batch.status];
  return (
    <span
      className={
        'nearby-pill' + (batch.status === 'received' ? ' is-live' : '')
      }
    >
      {batch.status === 'received' ? (
        <Check />
      ) : activeBatch(batch) ? (
        <Clock3 />
      ) : null}
      {status}
    </span>
  );
}

function Sender({
  state,
  run,
  busy,
  batch,
  peer
}: Common & { batch: Outgoing; peer?: Peer }) {
  const { t, titles, date, batchLabel } = useLinkLabels();
  const name = state.peers.find((item) => item.id === batch.peer)?.name;
  const active = activeBatch(batch);
  return (
    <article className="nearby-card">
      <div className="k-line">
        <div className="nearby-title">
          <ArrowUpFromLine />
          <div>
            <h3 className="k-minor" dir="auto">
              {batchLabel(batch)}
            </h3>
            <span className="nearby-note">
              {t('link.toPhone', {
                name: isolate(
                  name ??
                    (batch.peer
                      ? t('link.removedPhone')
                      : t('link.choosePhone'))
                )
              })}{' '}
              · {date(batch.created)}
            </span>
          </div>
        </div>
        <BatchBadge batch={batch} />
      </div>
      <p>
        {titles(batch.count)}
        {' · '}
        {batch.links ? t('link.publicAndCopies') : t('link.copies')}
        {batch.queuePosition !== null
          ? ' · ' +
            t('link.resumeAt', {
              time: isolate(formatTime(batch.queuePosition / 1000))
            })
          : ''}
      </p>
      {active && (
        <>
          <p className="nearby-note">
            {!batch.peer
              ? t('link.choosePaired')
              : !state.live
                ? t('link.enableToReceive')
                : batch.status === 'accepted'
                  ? t('link.awaitReceipt')
                  : t('link.receiveHint')}
          </p>
          <div className="k-wrap">
            {!batch.peer && peer && (
              <button
                className="k-button primary"
                disabled={busy}
                onClick={() =>
                  void run(
                    { type: 'assign', peer: peer.id, id: batch.id },
                    t('link.offered')
                  )
                }
              >
                <Smartphone />
                {t('link.sendTo', { name: isolate(peer.name) })}
              </button>
            )}
            <ConfirmButton
              label={t('link.withdraw')}
              disabled={busy}
              action={() =>
                void run(
                  { type: 'withdraw', id: batch.id },
                  t('link.withdrawDone')
                )
              }
            >
              {t('link.withdrawHint')}
            </ConfirmButton>
          </div>
        </>
      )}
    </article>
  );
}

function ReceivedQueue({
  batch,
  close
}: {
  batch: Incoming;
  close: () => void;
}) {
  const { t } = useTranslation();
  const [warning, setWarning] = useState('');
  const [starting, setStarting] = useState(false);
  const active = usePlayerStore((s) => s.currentId);
  const label = (
    <>
      <Play />
      {t('link.playFrom', {
        time: isolate(formatTime((batch.queuePosition ?? 0) / 1000))
      })}
    </>
  );
  async function play() {
    setStarting(true);
    setWarning('');
    try {
      await useLibraryStore.getState().refreshSnapshot();
      const items = new Map(
        useLibraryStore.getState().items.map((item) => [item.id, item])
      );
      const first = items.get(batch.queue[0]);
      if (!first || !batch.queue.every((id) => canPlay(items.get(id)))) {
        setWarning(t('link.queueMissing'));
        return;
      }
      await startMedia(first, batch.queue, (batch.queuePosition ?? 0) / 1000);
      close();
    } catch {
      setWarning(t('link.queueUnavailable'));
    } finally {
      setStarting(false);
    }
  }
  return (
    <>
      {active ? (
        <ConfirmButton
          label={label}
          action={() => void play()}
          danger={false}
          disabled={starting}
          className="k-button primary"
        >
          {t('link.replaceQueue')}
        </ConfirmButton>
      ) : (
        <button
          className="k-button primary"
          onClick={() => void play()}
          disabled={starting}
        >
          {label}
        </button>
      )}
      {warning && (
        <p role="alert" className="nearby-warning">
          {warning}
        </p>
      )}
    </>
  );
}

function Receiver({
  state,
  run,
  busy,
  batch,
  close
}: Common & { batch: Incoming; close: () => void }) {
  const { t, titles, date, bytes, number, batchLabel } = useLinkLabels();
  const [show, setShow] = useState(false);
  const phone = state.peers.find((item) => item.id === batch.peer)?.name;
  const waiting = batch.status === 'waiting';
  const enough = enoughSpace(batch);
  return (
    <article className="nearby-card">
      <div className="k-line">
        <div className="nearby-title">
          <ArrowDownToLine />
          <div>
            <h3 className="k-minor" dir="auto">
              {batchLabel(batch)}
            </h3>
            <span className="nearby-note">
              {t('link.fromPhone', {
                name: isolate(phone ?? t('link.removedPhone'))
              })}{' '}
              · {date(batch.created)}
            </span>
          </div>
        </div>
        <BatchBadge batch={batch} />
      </div>
      <div className="k-wrap">
        <strong>{titles(batch.count)}</strong>
        {batch.playlist && (
          <span className="nearby-pill">
            <ListMusic />
            {batch.playlist}
          </span>
        )}
        {batch.items.some((item) => item.link) && (
          <span className="nearby-pill">
            <Link />
            {t('link.pages')}
          </span>
        )}
        <button
          aria-expanded={show}
          className="k-button quiet"
          onClick={() => setShow(!show)}
        >
          {show ? t('link.hide') : t('link.checkTitles')}
        </button>
      </div>
      {show && (
        <Virtuoso
          style={{ height: Math.min(batch.items.length * 56, 226) }}
          data={batch.items}
          itemContent={(_, item) => (
            <div className="nearby-row">
              <div className="nearby-track">
                <strong dir="auto">{item.title}</strong>
                <small>
                  {[
                    item.creator,
                    item.format.toUpperCase(),
                    item.link ? t('link.page') : ''
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </div>
              <small>{bytes(item.size)}</small>
            </div>
          )}
        />
      )}
      {waiting && batch.reviewed && (
        <div className="nearby-totals">
          <strong>
            {t('link.toReceive', { size: bytes(batch.required) })}
          </strong>
          <span>
            {t('link.presentCount', { amount: number(batch.duplicates) })} ·{' '}
            {batch.free === null
              ? t('link.spaceUnknown')
              : t('link.spaceFree', { size: bytes(batch.free) })}
          </span>
          {batch.peak > 0 && (
            <small>{t('link.spacePeak', { size: bytes(batch.peak) })}</small>
          )}
          {!enough && <p className="nearby-warning">{t('link.needSpace')}</p>}
        </div>
      )}
      {batch.status === 'accepted' && (
        <div className="nearby-progress">
          <progress
            max={batch.count}
            value={batch.received}
            aria-label={t('link.verified')}
          />
          <span>
            {t('link.verifiedCount', {
              done: number(batch.received),
              total: number(batch.count)
            })}
          </span>
        </div>
      )}
      {activeBatch(batch) && (
        <div className="k-wrap">
          {waiting && batch.reviewed && enough && (
            <button
              className="k-button primary"
              disabled={busy}
              onClick={() =>
                void run(
                  { type: 'review', id: batch.id, accept: true },
                  t('link.allowed')
                )
              }
            >
              <ArrowDownToLine />
              {t('link.receive')}
            </button>
          )}
          {waiting && (
            <button
              className={batch.reviewed ? 'k-button' : 'k-button primary'}
              disabled={busy}
              onClick={() =>
                void run({ type: 'review', id: batch.id, accept: false })
              }
            >
              {batch.reviewed ? t('link.refresh') : t('link.compareCopies')}
            </button>
          )}
          <ConfirmButton
            action={() =>
              void run({ type: 'reject', id: batch.id }, t('link.interrupted'))
            }
            label={waiting ? t('link.decline') : t('link.stopReceipt')}
            disabled={busy}
          >
            {t('link.stopReceiptHint')}
          </ConfirmButton>
        </div>
      )}
      {batch.status === 'received' &&
        batch.queue.length > 0 &&
        batch.queuePosition !== null && (
          <ReceivedQueue batch={batch} close={close} />
        )}
    </article>
  );
}

export function NearbyExchange({
  peer,
  close,
  ...common
}: Common & { peer?: Peer; close: () => void }) {
  const { t } = useTranslation();
  const combined = [
    ...common.state.incoming.map((batch) => ({
      batch,
      receiving: true as const
    })),
    ...common.state.outgoing.map((batch) => ({
      batch,
      receiving: false as const
    }))
  ].sort(
    (a, b) =>
      Number(activeBatch(b.batch)) - Number(activeBatch(a.batch)) ||
      b.batch.created - a.batch.created
  );
  return (
    <div className="nearby-scroll nearby-exchange">
      <div>
        <h3 className="k-subtitle">{t('link.transfers')}</h3>
        <p className="nearby-note">{t('link.transferHint')}</p>
      </div>
      {!combined.length && (
        <div className="nearby-empty">
          <Inbox />
          <strong>{t('link.noTransfers')}</strong>
          <p>{t('link.startTransfers')}</p>
        </div>
      )}
      {combined.map((entry) =>
        entry.receiving ? (
          <Receiver
            key={'in-' + entry.batch.id}
            {...common}
            close={close}
            batch={entry.batch}
          />
        ) : (
          <Sender
            key={'out-' + entry.batch.id}
            {...common}
            peer={peer}
            batch={entry.batch}
          />
        )
      )}
    </div>
  );
}

export function NearbyJournal({ state, run, busy }: Common) {
  const { t, date, log } = useLinkLabels();
  return (
    <div className="nearby-scroll nearby-exchange">
      <div className="k-line">
        <div>
          <h3 className="k-subtitle">{t('link.pcLog')}</h3>
          <p className="nearby-note">{t('link.logHint')}</p>
        </div>
        <ConfirmButton
          action={() => void run({ type: 'clearLog' }, t('link.logCleared'))}
          disabled={
            busy ||
            (!state.journal.length &&
              !state.incoming.length &&
              !state.outgoing.length)
          }
          label={
            <>
              <Eraser />
              {t('link.clear')}
            </>
          }
        >
          {t('link.clearLogHint')}
        </ConfirmButton>
      </div>
      {!state.journal.length ? (
        <div className="nearby-empty">
          <Trash2 />
          {t('link.noLog')}
        </div>
      ) : (
        <ol className="nearby-log">
          {state.journal.map((entry, index) => (
            <li key={entry.time + '-' + index}>
              <time dateTime={new Date(entry.time).toISOString()}>
                {date(entry.time)}
              </time>
              <span>{log(entry)}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
