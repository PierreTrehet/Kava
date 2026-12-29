import { useDeferredValue, useEffect, useId, useMemo, useState } from 'react';
import { useLinkLabels, isolate } from './labels';
import { useExceededSize } from '@/components/conversion/batch';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Clock3,
  CircleStop,
  Radio,
  Smartphone,
  Film,
  Headphones,
  ListMusic,
  LockKeyhole,
  Search,
  Send,
  ShieldCheck,
  X
} from 'lucide-react';
import { Virtuoso } from 'react-virtuoso';
import { formatTime, searchText } from '@/lib/mediaFormat';
import { useLibraryStore, type LibraryEntry } from '@/store/libraryStore';
import { useOrganizer } from '@/store/organizerStore';
import {
  fetchLibraryPlaylists,
  type LibraryPlaylistDTO
} from '@/pages/Library/ipc';
import { ConfirmButton } from './NearbyDevices';
import {
  changeStreaming,
  emptyPolicy,
  availableStreaming,
  streamingSources,
  streamingActive,
  streamingDraft,
  selectionSummary,
  type Common,
  type Handoff,
  type Peer,
  type Policy,
  type Selection,
  type StreamingSelection
} from './model';

type Grant = [keyof Policy, string, string];
const options: Grant[] = [
  ['stream', 'link.stream', 'link.streamHint'],
  ['links', 'link.pages', 'link.pagesHint'],
  ['positions', 'link.positions', 'link.positionsHint'],
  ['favorites', 'link.favorites', 'link.favoritesHint'],
  ['metadata', 'link.metadata', 'link.metadataHint'],
  ['writable', 'link.writable', 'link.writableHint']
];

function Toggle({
  value,
  title,
  detail,
  toggle
}: {
  value: boolean;
  title: string;
  detail: string;
  toggle: () => void;
}) {
  return (
    <label className="nearby-switch">
      <input type="checkbox" checked={value} onChange={toggle} />
      <span>
        <strong>{title}</strong>
        <small>{detail}</small>
      </span>
    </label>
  );
}

function rowDetail(
  item: LibraryEntry,
  { t, bytes }: ReturnType<typeof useLinkLabels>
) {
  const local = !!item.path && !item.missing;
  return [
    !local && t(item.webpageUrl ? 'link.savedLink' : 'link.noFile'),
    item.uploader,
    item.durationSec ? formatTime(item.durationSec) : '',
    local && (item.sizeBytes ? bytes(item.sizeBytes) : t('link.localFile'))
  ]
    .filter(Boolean)
    .join(' · ');
}

type Choice = {
  id: string;
  title: string;
  detail: string;
  kind: 'playlist' | 'audio' | 'video';
  search: string;
};
function Picker({
  items,
  lists,
  selection,
  set,
  queue,
  streaming
}: {
  items: LibraryEntry[];
  lists: LibraryPlaylistDTO[];
  selection: StreamingSelection;
  set: (value: StreamingSelection) => void;
  queue?: Handoff;
  streaming?: { ids: string[]; inherited: ReadonlySet<string> };
}) {
  const labels = useLinkLabels();
  const { t, number, titles } = labels;
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState(
    !queue && selection.playlistIds.length > 0 && !selection.ids.length
  );
  const [only, setOnly] = useState(
    !streaming &&
      !queue &&
      selection.ids.length > 0 &&
      !selection.playlistIds.length
  );
  const terms = useDeferredValue(query);
  const field = group ? 'playlistIds' : 'ids';
  const titlesInSelection = streaming?.ids ?? selection.ids;
  const selected = group ? selection.playlistIds : titlesInSelection;
  const checked = useMemo(() => new Set(selected), [selected]);
  const explicit = useMemo(() => new Set(selection.ids), [selection.ids]);
  const choices = useMemo<Choice[]>(() => {
    if (group)
      return lists.map((list) => ({
        kind: 'playlist',
        title: list.name,
        id: list.id,
        detail: titles(list.itemIds.length),
        search: searchText(list.name)
      }));
    const byId = new Map(items.map((item) => [item.id, item]));
    const rows = queue
      ? queue.ids
          .map((id) => byId.get(id))
          .filter((item): item is LibraryEntry => !!item)
      : items;
    return rows.map((item) => ({
      kind: item.kind,
      title: item.title,
      id: item.id,
      detail: rowDetail(item, labels),
      search: searchText(item.title + ' ' + item.uploader + ' ' + item.kind)
    }));
  }, [items, lists, queue, group, labels, titles]);
  const visible = useMemo(() => {
    const words = searchText(terms).split(/\s+/).filter(Boolean);
    return choices.filter(
      (item) =>
        (!only || checked.has(item.id)) &&
        words.every((word) => item.search.includes(word))
    );
  }, [choices, terms, checked, only]);
  const all = visible.length > 0 && visible.every((row) => checked.has(row.id));
  function change(ids: string[], enable: boolean) {
    if (streaming) {
      set(changeStreaming(selection, streaming.inherited, field, ids, enable));
      if (!enable && checked.size === ids.length) setOnly(false);
      return;
    }
    const changed = new Set(checked);
    for (const id of ids) {
      if (enable) changed.add(id);
      else changed.delete(id);
    }
    set({ ...selection, [field]: [...changed] });
    if (!changed.size) setOnly(false);
  }
  return (
    <>
      {!queue ? (
        <>
          {selection.all ? (
            <p className="nearby-note">{t('link.streamAllHint')}</p>
          ) : (
            <div className="k-line nearby-toolbar">
              <div className="k-choices">
                <button
                  className="k-choice"
                  aria-pressed={!group}
                  onClick={() => {
                    setGroup(false);
                    setOnly(false);
                    setQuery('');
                  }}
                >
                  {t('link.titleTab')}{' '}
                  {titlesInSelection.length > 0 &&
                    '· ' + number(titlesInSelection.length)}
                </button>
                <button
                  className="k-choice"
                  aria-pressed={group}
                  onClick={() => {
                    setGroup(true);
                    setOnly(false);
                    setQuery('');
                  }}
                >
                  {t('link.playlistsName')}{' '}
                  {selection.playlistIds.length > 0 &&
                    '· ' + number(selection.playlistIds.length)}
                </button>
              </div>
              <button
                className="k-button quiet"
                onClick={() => {
                  set({ ids: [], playlistIds: [] });
                  setOnly(false);
                }}
                disabled={
                  !selection.ids.length && !selection.playlistIds.length
                }
              >
                <X />
                {t('link.clear')}
              </button>
            </div>
          )}
          <label className="nearby-search">
            <Search />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label={
                group ? t('link.searchPlaylist') : t('link.searchTitle')
              }
              placeholder={
                group ? t('link.searchPlaylist') : t('link.titleOrArtist')
              }
            />
            {query && (
              <button
                className="k-icon"
                onClick={() => setQuery('')}
                aria-label={t('link.clearSearch')}
              >
                <X />
              </button>
            )}
          </label>
          <div className="k-line nearby-toolbar">
            <label className="nearby-inline">
              <input
                type="checkbox"
                checked={all}
                disabled={!visible.length}
                onChange={() =>
                  change(
                    visible.map((row) => row.id),
                    !all
                  )
                }
              />
              <span>
                {all ? t('link.uncheck') : t('link.checkAll')} ·{' '}
                {number(visible.length)}
              </span>
            </label>
            <button
              className="k-choice"
              aria-pressed={only}
              disabled={!checked.size && !only}
              onClick={() => setOnly(!only)}
            >
              {t('link.selection')}
            </button>
          </div>
        </>
      ) : (
        <div>
          <h3 className="k-subtitle">{t('link.continuation')}</h3>
          <p className="nearby-note">{t('link.continuationHint')}</p>
        </div>
      )}
      <div className="nearby-rows">
        {visible.length ? (
          <Virtuoso
            key={field}
            style={{ height: '100%' }}
            data={visible}
            computeItemKey={(_, item) => item.id}
            itemContent={(index, item) => {
              const viaList =
                !group &&
                streaming?.inherited.has(item.id) &&
                !explicit.has(item.id);
              const Icon =
                item.kind === 'playlist'
                  ? ListMusic
                  : item.kind === 'video'
                    ? Film
                    : Headphones;
              return (
                <label
                  className="nearby-row"
                  data-checked={checked.has(item.id)}
                  title={item.title}
                >
                  {queue ? (
                    <span className="nearby-rank">{index + 1}</span>
                  ) : (
                    <input
                      type="checkbox"
                      checked={checked.has(item.id)}
                      onChange={(e) => change([item.id], e.target.checked)}
                    />
                  )}
                  <span className="nearby-art">
                    <Icon />
                  </span>
                  <span className="nearby-track">
                    <strong dir="auto">{item.title}</strong>
                    <small>
                      {(viaList || (selection.all && !checked.has(item.id))) &&
                        t(
                          checked.has(item.id)
                            ? 'link.streamInherited'
                            : 'link.streamExcluded'
                        ) + ' · '}
                      {item.detail}
                    </small>
                  </span>
                </label>
              );
            }}
          />
        ) : (
          <div className="nearby-empty">
            <Search />
            <p>
              {query
                ? t('link.noResults')
                : group
                  ? t('link.noLists')
                  : t('link.noTitles')}
            </p>
            {only && (
              <button className="k-button quiet" onClick={() => setOnly(false)}>
                {t('link.showAll')}
              </button>
            )}
          </div>
        )}
      </div>
    </>
  );
}

export function NearbyCollection({
  peer,
  state,
  run,
  busy,
  mode,
  initial,
  queue,
  stream,
  prepareStream,
  done
}: Common & {
  peer: Peer;
  mode: 'share' | 'send' | 'streaming';
  stream: (selection: Selection) => void;
  prepareStream: (selection: Selection) => void;
  initial?: Selection;
  queue?: Handoff;
  done: () => void;
}) {
  const share = mode === 'share';
  const streaming = mode === 'streaming';
  const current = peer.selection;
  const authorized = streamingActive(peer.streaming);
  const stopHint = useId();
  const [draft, setDraft] = useState<ReturnType<typeof streamingDraft>>(() => {
    if (streaming) return streamingDraft(peer.streaming, initial);
    const empty = { ids: [], playlistIds: [] };
    const base = initial ?? empty;
    const manual =
      mode === 'send'
        ? { ids: base.ids, playlistIds: base.playlistIds }
        : {
            ids: [...new Set([...current.ids, ...base.ids])],
            playlistIds: [
              ...new Set([...current.playlistIds, ...base.playlistIds])
            ]
          };
    return { all: false, library: empty, manual };
  });
  const selection = draft.all ? draft.library : draft.manual;
  const [policy, setPolicy] = useState(peer.policy);
  const [links, setLinks] = useState(false);
  const [lists, setLists] = useState<LibraryPlaylistDTO[]>([]);
  const [pending, setPending] = useState(true);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const items = useLibraryStore((s) => s.items);
  const details = useOrganizer((s) => s.details);
  useEffect(() => {
    let active = true;
    setPending(true);
    setError(false);
    Promise.all([useLibraryStore.getState().hydrate(), fetchLibraryPlaylists()])
      .then(([, playlists]) => {
        if (active) setLists(playlists);
      })
      .catch(() => {
        if (active) setError(true);
      })
      .finally(() => {
        if (active) setPending(false);
      });
    return () => {
      active = false;
    };
  }, [retry]);
  const sources = useMemo(
    () => streamingSources(items, lists, details),
    [items, lists, details]
  );
  const entries = useMemo(
    () => (streaming ? sources.items : items.filter((item) => !item.preview)),
    [items, streaming, sources.items]
  );
  const groups = streaming ? sources.lists : lists;
  const summary = useMemo(
    () => selectionSummary(selection, entries, groups),
    [entries, groups, selection]
  );
  const setSelection = (next: StreamingSelection) => {
    setDraft((old) =>
      old.all ? { ...old, library: next } : { ...old, manual: next }
    );
    if (streaming) return;
    // Access also shows existing permissions. Never treat those as new choices
    // when the user switches directly from this tab to Streaming.
    const requested = (field: keyof Selection) => {
      if (!share) return next[field];
      const existing = new Set(current[field]);
      for (const id of initial?.[field] ?? []) existing.delete(id);
      return next[field].filter((id) => !existing.has(id));
    };
    prepareStream(
      availableStreaming(
        {
          ids: requested('ids'),
          playlistIds: requested('playlistIds')
        },
        sources
      )
    );
  };
  const openStreaming = () => stream(availableStreaming(selection, sources));
  const stopStreaming = async () => {
    const none = { ids: [], playlistIds: [] };
    if (
      await run(
        { type: 'streaming', peer: peer.id, selection: none },
        t('link.streamingStopped')
      )
    )
      setDraft((old) => ({ ...old, all: false, manual: none }));
  };
  const titleIds = useMemo(
    () =>
      streaming
        ? summary.ids.filter((id) => sources.ids.has(id))
        : selection.ids,
    [streaming, summary.ids, sources.ids, selection.ids]
  );
  const count = streaming ? titleIds.length : summary.ids.length;
  const { t, number, titles, playlists, bytes } = useLinkLabels();
  const exceeded = useExceededSize(summary.ids);
  const missingPage = mode === 'send' && !links && count > summary.files;
  const overLimit =
    count > 12000 ||
    (streaming &&
      (selection.ids.length + selection.playlistIds.length > 12000 ||
        (selection.excludedIds?.length ?? 0) > 12000));
  const disabled =
    busy ||
    pending ||
    error ||
    !!summary.invalid ||
    overLimit ||
    missingPage ||
    (!share && !count && !selection.all) ||
    (!count &&
      !selection.playlistIds.length &&
      share &&
      !current.ids.length &&
      !current.playlistIds.length);
  async function apply() {
    if (disabled) return;
    if (streaming) {
      await run(
        { type: 'streaming', peer: peer.id, selection },
        t('link.streamingSaved')
      );
    } else if (share) {
      const grant =
        count || selection.playlistIds.length ? policy : emptyPolicy;
      const result = await run(
        { type: 'share', peer: peer.id, selection, policy: grant },
        count || selection.playlistIds.length
          ? t('link.accessUpdated')
          : t('link.accessRemoved')
      );
      if (result && !count && !selection.playlistIds.length)
        setPolicy(emptyPolicy);
    } else {
      const result = await run(
        {
          type: 'send',
          peer: peer.id,
          selection,
          links,
          queuePosition: queue?.queuePosition ?? null
        },
        t('link.ready')
      );
      if (result) done();
    }
  }
  return (
    <div className="nearby-scroll nearby-collection">
      {pending || error ? (
        <div className="nearby-card nearby-empty">
          {pending ? t('link.openingLibrary') : t('link.libraryUnavailable')}
          {error && (
            <button className="k-button" onClick={() => setRetry((n) => n + 1)}>
              {t('link.retry')}
            </button>
          )}
        </div>
      ) : (
        <section className="nearby-card nearby-picker">
          {streaming && (
            <div
              className="k-choices nearby-stream-modes"
              role="group"
              aria-label={t('link.streaming')}
            >
              <button
                className="k-choice"
                aria-pressed={draft.all}
                onClick={() => setDraft((old) => ({ ...old, all: true }))}
              >
                {t('link.streamAll')}
              </button>
              <button
                className="k-choice"
                aria-pressed={!draft.all}
                onClick={() => setDraft((old) => ({ ...old, all: false }))}
              >
                {t('link.streamManual')}
              </button>
            </div>
          )}
          <Picker
            key={draft.all ? 'library' : 'manual'}
            selection={selection}
            set={setSelection}
            items={entries}
            lists={groups}
            queue={queue}
            streaming={
              streaming
                ? { ids: titleIds, inherited: summary.inherited }
                : undefined
            }
          />
        </section>
      )}
      <section className="nearby-card nearby-summary">
        <div>
          <div className="nearby-eyebrow">
            {streaming
              ? t('link.streamingToPhone')
              : share
                ? t('link.continuous')
                : t('link.once')}
          </div>
          <h3 className="k-subtitle" dir="auto">
            {peer.name}
          </h3>
        </div>
        <div className="nearby-totals">
          {streaming && (
            <span>
              {selection.all ? t('link.streamAll') : t('link.streamManual')}
            </span>
          )}
          <strong>{titles(count)}</strong>
          {streaming && count > summary.files && (
            <span>
              {t('link.streamCounts', {
                files: number(summary.files),
                links: number(count - summary.files)
              })}
            </span>
          )}
          <span
            className="nearby-announce"
            role="status"
            aria-live="polite"
            aria-atomic="true"
          >
            {t('link.selection')} · {titles(titleIds.length)} ·{' '}
            {playlists(selection.playlistIds.length)}
          </span>
          {!streaming && exceeded.length > 0 && (
            <p role="alert" className="text-coral">
              {t('conversion.batch.exceeded')}{' '}
              {exceeded
                .slice(0, 3)
                .map((item) => item.title)
                .join(', ')}
              {exceeded.length > 3 && ' +' + number(exceeded.length - 3)}
            </p>
          )}
          {!streaming && (
            <span>
              {selection.playlistIds.length
                ? playlists(selection.playlistIds.length) + ' · '
                : ''}
              {bytes(summary.bytes)}
              {summary.unknown > 0 ? ' · ' + t('link.unknownSize') : ''}
            </span>
          )}
          <small>
            {streaming
              ? t('link.streamingFiles')
              : share
                ? t('link.futureTitles')
                : t('link.comparisonHint')}
          </small>
        </div>
        <div className="nearby-options">
          {streaming ? (
            <>
              <div className="nearby-private">
                <Radio />
                <p>{t('link.streamingHint')}</p>
              </div>
              <div className="nearby-private">
                <Smartphone />
                <p>{t('link.streamingFromPhone')}</p>
              </div>
              {!!selection.playlistIds.length && (
                <p className="nearby-note">{t('link.futureTitles')}</p>
              )}
            </>
          ) : share ? (
            <>
              <div className="nearby-private">
                <ShieldCheck />
                <p>{t('link.restricted')}</p>
              </div>
              {options.map(([key, title, detail]) => (
                <Toggle
                  key={key}
                  value={policy[key]}
                  title={t(title)}
                  detail={t(detail)}
                  toggle={() => setPolicy({ ...policy, [key]: !policy[key] })}
                />
              ))}
            </>
          ) : (
            <>
              {!queue && (
                <button
                  className="k-button soft"
                  disabled={busy || pending || error}
                  onClick={openStreaming}
                >
                  <Radio />
                  {t('link.readWithoutCopy')}
                  <ArrowRight />
                </button>
              )}
              {queue && (
                <div className="nearby-private">
                  <Clock3 />
                  <p>
                    {t('link.suggestedResume', {
                      time: isolate(formatTime(queue.queuePosition / 1000))
                    })}
                  </p>
                </div>
              )}
              <Toggle
                value={links}
                title={t('link.attachPages')}
                detail={t('link.attachHint')}
                toggle={() => setLinks(!links)}
              />
              <p className="nearby-note">{t('link.phoneDecides')}</p>
              <p className="nearby-note">{t('link.embedded')}</p>
            </>
          )}
          {!state.live && <p className="nearby-note">{t('link.inactive')}</p>}
        </div>
        {!pending && !error && (
          <>
            {!!summary.invalid && (
              <>
                <p className="nearby-warning" role="alert">
                  <AlertTriangle />
                  {t(streaming ? 'link.staleStreams' : 'link.staleSelection')}
                </p>
                {streaming && (
                  <button
                    className="k-button"
                    disabled={busy}
                    onClick={() =>
                      setSelection(availableStreaming(selection, sources))
                    }
                  >
                    <X />
                    {t('link.removeUnavailable')}
                  </button>
                )}
              </>
            )}
            {overLimit && (
              <p className="nearby-warning">{t('link.limitSelection')}</p>
            )}
            {missingPage && (
              <p className="nearby-warning">{t('link.missingPage')}</p>
            )}
            {share && policy.writable && !peer.policy.writable ? (
              <ConfirmButton
                className="k-button primary"
                disabled={disabled}
                danger={false}
                label={
                  <>
                    <ShieldCheck />
                    {t('link.allowEdits')}
                  </>
                }
                action={() => void apply()}
              >
                {t('link.writableConfirm')}
              </ConfirmButton>
            ) : (
              <button
                className="k-button primary"
                disabled={disabled}
                onClick={() => void apply()}
              >
                {streaming ? (
                  <>
                    <Radio />
                    {authorized
                      ? t('link.streamingUpdate')
                      : t('link.streamingStart')}
                  </>
                ) : share ? (
                  count || selection.playlistIds.length ? (
                    <>
                      <Check />
                      {t('link.saveAccess')}
                    </>
                  ) : (
                    <>
                      <LockKeyhole />
                      {t('link.removeAccess')}
                    </>
                  )
                ) : queue ? (
                  <>
                    <ArrowRight />
                    {t('link.offerQueue')}
                  </>
                ) : (
                  <>
                    <Send />
                    {t('link.sendToPhone')}
                  </>
                )}
              </button>
            )}
          </>
        )}
        {streaming && authorized && (
          <div className="nearby-stream-stop">
            <button
              className="k-button danger"
              aria-describedby={stopHint}
              disabled={busy}
              onClick={() => void stopStreaming()}
            >
              <CircleStop /> {t('link.streamingStop')}
            </button>
            <small id={stopHint}>{t('link.streamingStopHint')}</small>
          </div>
        )}
      </section>
    </div>
  );
}
