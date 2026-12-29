import { useLinkLabels } from './labels';
import { useTranslation } from 'react-i18next';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState
} from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { toast } from 'sonner';
import {
  ArrowLeftRight,
  CircleCheck,
  CircleStop,
  History,
  ListMusic,
  LoaderCircle,
  MonitorSmartphone,
  Radio,
  Send,
  Smartphone,
  Wifi,
  WifiOff,
  X
} from 'lucide-react';
import { PanelContent } from '@/components/dialogs/PanelContent';
import { invokeCommand } from '@/lib/invokeCommand';
import { usePlaybackPositions } from '@/store/playbackPositions';
import { usePhoneCatalog } from '@/store/phoneStreams';
import { usePlayerStore } from '@/store/playerStore';
import { usePlaylistStore } from '@/store/playlistStore';
import { NearbyDevices } from './NearbyDevices';
import { NearbyExchange, NearbyJournal } from './NearbyExchange';
import { NearbyCollection } from './NearbyCollection';
import {
  activeBatch,
  handoff,
  matchesBookmark,
  type BookmarkEvent,
  type Control,
  type Handoff,
  type Page,
  type Selection,
  type Status,
  type Task
} from './model';
import { nearbyEvent, type NearbySelection } from './open';
import './nearby.css';

const pages = [
  ['devices', 'link.devices', MonitorSmartphone],
  ['send', 'link.send', Send],
  ['streaming', 'link.streaming', Radio],
  ['share', 'link.shareAccess', ListMusic],
  ['exchange', 'link.exchanges', ArrowLeftRight],
  ['journal', 'link.journal', History]
] as const;

type Draft = { mode?: 'send' | 'share'; selection: Selection; queue?: Handoff };
const empty: Draft = { selection: { ids: [], playlistIds: [] } };
const native = isTauri();

async function mirrorPositions() {
  const positions = Object.fromEntries(
    usePlaybackPositions.getState().records.map((item) => [
      item.id,
      {
        millis: Math.round(item.position * 1000),
        duration: Math.round(item.duration * 1000),
        updatedAt: item.updatedAt ?? 0
      }
    ])
  );
  const active = usePlayerStore.getState().currentId;
  await invokeCommand<void>('nearby_bookmarks', { active, positions });
}

function useBookmarks(live: boolean, share: string) {
  const { t } = useTranslation();
  useEffect(() => {
    if (!native || !live || !share) return;
    const sync = () =>
      void mirrorPositions().catch(() => {
        toast.error(t('link.resumeMissing'), {
          id: 'nearby-bookmarks'
        });
      });
    const unsubscribe = usePlaybackPositions.subscribe(sync);
    const playlists = usePlaylistStore.subscribe((next, last) => {
      if (next.playlists !== last.playlists) sync();
    });
    const player = usePlayerStore.subscribe((next, last) => {
      if (next.currentId !== last.currentId) sync();
    });
    const registered = listen<BookmarkEvent>(
      'kava-nearby-bookmark',
      ({ payload: event }) => {
        const positions = usePlaybackPositions.getState();
        const current = usePlayerStore.getState().currentId;
        if (matchesBookmark(event, positions.records, current)) {
          positions.saveSynced(
            event.id,
            event.millis,
            event.duration,
            event.updatedAt ?? Date.now()
          );
        } else sync();
      }
    );
    void registered.then(sync, () => undefined);
    return () => {
      unsubscribe();
      playlists();
      player();
      void registered.then(
        (off) => off(),
        () => undefined
      );
    };
  }, [live, share, t]);
}

export function NearbyHost() {
  const { t, problem, number } = useLinkLabels();
  const tray = useMemo(
    () => ({
      title: t('link.openDevices'),
      stop: t('link.stopSharing'),
      status: t('link.active'),
      order: t('link.savedOrder')
    }),
    [t]
  );
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<Status>();
  const [peerId, setPeerId] = useState('');
  const [page, setPage] = useState<Page>('devices');
  const [draft, setDraft] = useState<Draft>(empty);
  const [streamDraft, setStreamDraft] = useState<{
    peer: string;
    selection: Selection;
  }>();
  const [working, setWorking] = useState('');
  const [info, setInfo] = useState('');
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const active = useRef(false);
  const visible = useRef(false);
  const previous = useRef<Status | undefined>(undefined);
  const firstFocus = useRef<HTMLButtonElement>(null);
  const phoneSelector = useId();
  const live = !!state?.live;
  usePhoneCatalog(state?.live?.endpoint);
  const peer =
    state?.peers.find((phone) => phone.id === peerId) ?? state?.peers[0];
  const pending = state?.live?.invitation;
  const compare = !!pending && 'pending' in pending;
  const mirrored =
    state?.peers
      .filter((phone) => phone.policy.positions)
      .map((phone) => [phone.id, phone.selection]) ?? [];
  useBookmarks(live, mirrored.length ? JSON.stringify(mirrored) : '');

  const accept = useCallback(
    (next: Status) => {
      const prior = previous.current;
      previous.current = {
        ...next,
        interfaces: next.interfaces ?? prior?.interfaces ?? []
      };
      setState(previous.current);
      if (!visible.current && prior) {
        const waiting = next.incoming.some(
          (batch) =>
            batch.status === 'waiting' &&
            !prior.incoming.some((old) => old.id === batch.id)
        );
        const prompt = next.live?.invitation;
        const priorPrompt = prior.live?.invitation;
        const requested =
          prompt &&
          'pending' in prompt &&
          !(priorPrompt && 'pending' in priorPrompt);
        if (waiting || requested)
          toast.info(
            requested ? t('link.approvalRequest') : t('link.pendingReceipt'),
            {
              id: 'nearby-request',
              action: {
                label: t('link.check'),
                onClick: () =>
                  window.dispatchEvent(new CustomEvent(nearbyEvent))
              }
            }
          );
      }
    },
    [t]
  );

  const refresh = useCallback(
    async (network = false) => {
      if (!native || active.current) return;
      const ticket = ++sequence.current;
      try {
        const result = await invokeCommand<Status>('nearby_status', {
          network
        });
        if (ticket === sequence.current) accept(result);
      } catch (failure) {
        if (ticket === sequence.current && visible.current)
          setError(problem(failure));
      }
    },
    [accept, problem]
  );

  // Only the main app mounts NearbyHost. A headless Chrome job never opens
  // the LAN listener. The native side checks the saved pairing and network
  // under the same lock as Stop, so an in-flight retry cannot override it.
  const startupDone = useRef(false);
  const resume =
    state &&
    !live &&
    state.autoStart &&
    !state.manualNetwork &&
    state.peers.some((phone) => !phone.temporary);
  useEffect(() => {
    if (!native || startupDone.current || resume === undefined) return;
    if (!resume) {
      startupDone.current = true;
      return;
    }
    let cancelled = false;
    let pending = false;
    let timeout: number | undefined;
    let delay = 5000;
    const attempt = async () => {
      if (pending || cancelled || startupDone.current) return;
      window.clearTimeout(timeout);
      pending = true;
      try {
        const result = await invokeCommand<Status>('nearby_control', {
          action: { type: 'resume' } satisfies Control,
          labels: tray
        });
        if (cancelled) return;
        if (result.live || !result.autoStart) {
          startupDone.current = true;
          await refresh(visible.current);
          return;
        }
      } catch (failure) {
        if (cancelled) return;
        if (visible.current) setError(problem(failure));
        // Do not retry an invalid identity or a failing tray indefinitely.
        startupDone.current = true;
        return;
      } finally {
        pending = false;
      }
      // Windows can finish connecting to Wi-Fi after the main window opens.
      timeout = window.setTimeout(attempt, delay);
      delay = Math.min(delay * 2, 60000);
    };
    void attempt();
    window.addEventListener('online', attempt);
    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
      window.removeEventListener('online', attempt);
    };
  }, [resume, tray, refresh, problem]);

  const run = useCallback<Task>(
    async (action: Control, success?: string) => {
      if (!native || active.current) return;
      active.current = true;
      sequence.current++;
      setError('');
      setInfo('');
      setWorking(
        action.type === 'review' ? t('link.comparing') : t('link.updating')
      );
      try {
        const status = await invokeCommand<Status>('nearby_control', {
          action,
          labels: tray
        });
        accept(status);
        if (success) setInfo(success);
        return status;
      } catch (failure) {
        setError(problem(failure));
      } finally {
        active.current = false;
        setWorking('');
      }
    },
    [accept, problem, t, tray]
  );

  const show = useCallback(
    (selection: NearbySelection = {}) => {
      const queue = selection.queue ? handoff(usePlayerStore.getState()) : null;
      const current = previous.current;
      const initial = queue
        ? { ids: queue.ids, playlistIds: queue.playlistIds }
        : {
            ids: selection.ids ?? [],
            playlistIds: selection.playlistIds ?? []
          };
      const mode =
        selection.mode ??
        (initial.ids.length || initial.playlistIds.length ? 'send' : undefined);
      const requested = current?.live?.invitation;
      const focus =
        current?.incoming.some((batch) => batch.status === 'waiting') ||
        current?.outgoing.some((batch) => !batch.peer && activeBatch(batch));
      const target = mode ?? (focus ? 'exchange' : 'devices');
      visible.current = true;
      setPage(
        !current?.peers.length || (requested && 'pending' in requested)
          ? 'devices'
          : target
      );
      setInfo('');
      setError(selection.queue && !queue ? t('link.emptyQueue') : '');
      setDraft({ selection: initial, queue: queue ?? undefined, mode });
      setStreamDraft(undefined);
      setOpen(true);
      void refresh(true);
    },
    [refresh, t]
  );

  const close = useCallback(() => {
    visible.current = false;
    setOpen(false);
    setDraft(empty);
    setStreamDraft(undefined);
    // Closing before a phone scans immediately invalidates the displayed QR.
    // Keep a double-confirmation in progress until it completes or expires.
    const invitation = previous.current?.live?.invitation;
    if (invitation && !('pending' in invitation))
      void run({ type: 'cancelInvite' });
  }, [run]);

  useEffect(() => {
    const browser = (event: Event) =>
      show((event as CustomEvent<NearbySelection>).detail ?? {});
    window.addEventListener(nearbyEvent, browser);
    if (native && !previous.current) void refresh();
    const registrations = native
      ? [
          listen(nearbyEvent, () => show()),
          listen('kava-nearby-changed', () => void refresh())
        ]
      : [];
    return () => {
      window.removeEventListener(nearbyEvent, browser);
      registrations.forEach(
        (handle) =>
          void handle.then(
            (off) => off(),
            () => undefined
          )
      );
    };
  }, [show, refresh]);

  useEffect(() => {
    if (!open || !live) return;
    const timer = window.setInterval(
      () => void refresh(page === 'devices' && !compare),
      compare ? 1500 : 5500
    );
    return () => window.clearInterval(timer);
  }, [open, live, compare, page, refresh]);

  useEffect(() => {
    if (!open || !draft.mode || !peer || compare) return;
    setPage(draft.mode);
    setDraft((old) => ({ ...old, mode: undefined }));
  }, [open, peer, draft.mode, compare]);

  const previousTray = useRef(tray);
  useEffect(() => {
    if (native && live && previousTray.current !== tray) {
      void invokeCommand('nearby_control', {
        action: { type: 'relabel' },
        labels: tray
      }).catch(() => toast.error(t('link.trayUnavailable')));
    }
    previousTray.current = tray;
  }, [live, tray, t]);

  if (!open) return null;
  const busy = !!working;
  const controls = { busy, run };
  const count = state
    ? [...state.incoming, ...state.outgoing].filter(activeBatch).length
    : 0;
  const chosen = peer ? page : 'devices';
  const go = (next: Page, id?: string, selection?: Selection) => {
    // Only a direct switch from Send or Access carries a draft. Choosing a
    // different phone or reopening the devices page never transfers it.
    const fromPicker =
      next === 'streaming' && !id && (chosen === 'send' || chosen === 'share');
    const destination = id ?? peer?.id;
    const edited =
      streamDraft?.peer === destination ? streamDraft?.selection : undefined;
    const incoming = fromPicker
      ? (edited ??
        (draft.selection.ids.length || draft.selection.playlistIds.length
          ? draft.selection
          : undefined))
      : selection;
    setStreamDraft(
      destination && incoming
        ? { peer: destination, selection: incoming }
        : undefined
    );
    if (id) setPeerId(id);
    setInfo('');
    setError('');
    setPage(next);
  };

  return (
    <Dialog.Root
      open
      onOpenChange={(value) => {
        if (!value) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="nearby-shade" />
        <PanelContent
          className={
            'nearby-panel' + (!native || (!live && !peer) ? ' compact' : '')
          }
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            firstFocus.current?.focus();
          }}
        >
          <header className="nearby-head">
            <div>
              <Dialog.Title className="k-subtitle">
                {t('link.openDevices')}
              </Dialog.Title>
              <div className="nearby-connection">
                {live ? <Wifi /> : <WifiOff />}
                {live ? t('link.active') : t('link.stopped')}
              </div>
            </div>
            <div className="nearby-actions">
              {live && chosen !== 'devices' && (
                <button
                  className="k-button"
                  title={t('link.stopSharing')}
                  aria-description={t('link.stopSharing')}
                  disabled={busy}
                  onClick={() =>
                    void run({ type: 'stop' }, t('link.sharingStopped'))
                  }
                >
                  <CircleStop />
                  {t('link.stop')}
                </button>
              )}
              <Dialog.Close
                className="k-icon"
                ref={firstFocus}
                aria-label={t('link.closeDevices')}
              >
                <X />
              </Dialog.Close>
            </div>
          </header>
          {native && state && state.peers.length > 0 && (
            <nav className="nearby-nav" aria-label={t('link.sharing')}>
              {pages.map(([key, label, Icon]) => (
                <button
                  key={key}
                  className="k-choice"
                  aria-pressed={key === chosen}
                  onClick={() => go(key)}
                >
                  <Icon />
                  {t(label)}
                  {key === 'exchange' && count > 0 && (
                    <span className="nearby-count">{number(count)}</span>
                  )}
                  {key === 'devices' && compare && ' · ' + number(1)}
                </button>
              ))}
            </nav>
          )}
          {peer &&
            state &&
            state.peers.length > 1 &&
            ['send', 'streaming', 'share', 'exchange'].includes(chosen) && (
              <div className="nearby-who">
                <label htmlFor={phoneSelector}>
                  <Smartphone />
                  {t('link.destination')}
                </label>
                <select
                  id={phoneSelector}
                  value={peer.id}
                  onChange={(event) => go(chosen, event.target.value)}
                >
                  {state.peers.map((item) => (
                    <option key={item.id} value={item.id} dir="auto">
                      {item.name} · {item.id.slice(-4)}
                    </option>
                  ))}
                </select>
              </div>
            )}
          {(working || error || info) && (
            <div
              className={'nearby-message' + (error ? ' is-error' : '')}
              role={error ? 'alert' : 'status'}
            >
              {working ? (
                <LoaderCircle className="nearby-spin" />
              ) : info && !error ? (
                <CircleCheck />
              ) : null}
              <span>{working || error || info}</span>
              {!working && (
                <button
                  className="k-icon"
                  onClick={() => {
                    setInfo('');
                    setError('');
                  }}
                  aria-label={t('link.hideMessage')}
                >
                  <X />
                </button>
              )}
            </div>
          )}
          {!native ? (
            <div className="nearby-empty">
              <MonitorSmartphone />
              <h3 className="k-subtitle">{t('link.nativeOnly')}</h3>
              <p>{t('link.nativeHint')}</p>
            </div>
          ) : !state ? (
            <div className="nearby-empty">
              {error ? (
                <button className="k-button" onClick={() => void refresh(true)}>
                  {t('link.retry')}
                </button>
              ) : (
                t('link.opening')
              )}
            </div>
          ) : chosen === 'devices' ? (
            <NearbyDevices
              {...controls}
              state={state}
              refresh={() => void refresh(true)}
              navigate={go}
            />
          ) : chosen === 'exchange' ? (
            <NearbyExchange
              {...controls}
              state={state}
              peer={peer}
              close={close}
            />
          ) : chosen === 'journal' ? (
            <NearbyJournal {...controls} state={state} />
          ) : peer ? (
            <NearbyCollection
              key={chosen + '-' + peer.id}
              {...controls}
              state={state}
              peer={peer}
              mode={chosen}
              stream={(selection) => go('streaming', peer.id, selection)}
              prepareStream={(selection) =>
                setStreamDraft({ peer: peer.id, selection })
              }
              initial={
                chosen === 'streaming'
                  ? streamDraft?.peer === peer.id
                    ? streamDraft.selection
                    : undefined
                  : chosen === 'share' && draft.queue
                    ? empty.selection
                    : draft.selection
              }
              queue={chosen === 'send' ? draft.queue : undefined}
              done={() => {
                setPage('exchange');
                setDraft(empty);
              }}
            />
          ) : null}
        </PanelContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
