import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { useLinkLabels, isolate } from './labels';
import { useExceededSize } from '@/components/conversion/batch';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Clock3,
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
import {
  fetchLibraryPlaylists,
  type LibraryPlaylistDTO
} from '@/pages/Library/ipc';
import { ConfirmButton } from './NearbyDevices';
import {
  emptyPolicy,
  selectionSummary,
  type Common,
  type Handoff,
  type Peer,
  type Policy,
  type Selection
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
  const local = item.path && !item.missing;
  return [
    item.uploader,
    item.durationSec ? formatTime(item.durationSec) : '',
    local
      ? item.sizeBytes
        ? bytes(item.sizeBytes)
        : t('link.localFile')
      : item.webpageUrl
        ? t('link.savedLink')
        : t('link.noFile')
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
  queue
}: {
  items: LibraryEntry[];
  lists: LibraryPlaylistDTO[];
  selection: Selection;
  set: (value: Selection) => void;
  queue?: Handoff;
}) {
  const labels = useLinkLabels();
  const { t, number, titles } = labels;
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState(
    !queue && selection.playlistIds.length > 0 && !selection.ids.length
  );
  const [only, setOnly] = useState(
    !queue && selection.ids.length > 0 && !selection.playlistIds.length
  );
  const terms = useDeferredValue(query);
  const field = group ? 'playlistIds' : 'ids';
  const checked = useMemo(() => new Set(selection[field]), [selection, field]);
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
    const changed = new Set(checked);
    for (const id of ids) {
      if (enable) changed.add(id);
      else changed.delete(id);
    }
    set({ ...selection, [field]: [...changed] });
    if (!changed.size) setOnly(false);
  }
  return (
    <section className="nearby-card nearby-picker">
      {!queue ? (
        <>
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
                {selection.ids.length > 0 &&
                  '· ' + number(selection.ids.length)}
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
              disabled={!selection.ids.length && !selection.playlistIds.length}
            >
              <X />
              {t('link.clear')}
            </button>
          </div>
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
                    <small>{item.detail}</small>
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
    </section>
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
  done
}: Common & {
  peer: Peer;
  mode: 'share' | 'send';
  initial: Selection;
  queue?: Handoff;
  done: () => void;
}) {
  const share = mode === 'share';
  const current = peer.selection;
  const [selection, setSelection] = useState<Selection>(() => {
    if (!share) return { ids: initial.ids, playlistIds: initial.playlistIds };
    return {
      ids: [...new Set([...current.ids, ...initial.ids])],
      playlistIds: [
        ...new Set([...current.playlistIds, ...initial.playlistIds])
      ]
    };
  });
  const [policy, setPolicy] = useState(peer.policy);
  const [links, setLinks] = useState(false);
  const [lists, setLists] = useState<LibraryPlaylistDTO[]>([]);
  const [pending, setPending] = useState(true);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const items = useLibraryStore((s) => s.items);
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
  const entries = useMemo(() => items.filter((item) => !item.preview), [items]);
  const summary = useMemo(
    () => selectionSummary(selection, entries, lists),
    [entries, lists, selection]
  );
  const count = summary.ids.length;
  const { t, number, titles, playlists, bytes } = useLinkLabels();
  const exceeded = useExceededSize(summary.ids);
  const missingPage = !share && !links && count > summary.files;
  const disabled =
    busy ||
    pending ||
    error ||
    !!summary.invalid ||
    count > 12000 ||
    (!share && (!count || missingPage)) ||
    (!count &&
      !selection.playlistIds.length &&
      share &&
      !current.ids.length &&
      !current.playlistIds.length);
  async function apply() {
    if (disabled) return;
    if (share) {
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
        <Picker
          selection={selection}
          set={setSelection}
          items={entries}
          lists={lists}
          queue={queue}
        />
      )}
      <section className="nearby-card nearby-summary">
        <div>
          <div className="nearby-eyebrow">
            {share ? t('link.continuous') : t('link.once')}
          </div>
          <h3 className="k-subtitle" dir="auto">
            {peer.name}
          </h3>
        </div>
        <div className="nearby-totals">
          <strong>{titles(count)}</strong>
          <span
            className="nearby-announce"
            role="status"
            aria-live="polite"
            aria-atomic="true"
          >
            {t('link.selection')} · {titles(selection.ids.length)} ·{' '}
            {playlists(selection.playlistIds.length)}
          </span>
          {exceeded.length > 0 && (
            <p role="alert" className="text-coral">
              {t('conversion.batch.exceeded')}{' '}
              {exceeded
                .slice(0, 3)
                .map((item) => item.title)
                .join(', ')}
              {exceeded.length > 3 && ' +' + number(exceeded.length - 3)}
            </p>
          )}
          <span>
            {selection.playlistIds.length
              ? playlists(selection.playlistIds.length) + ' · '
              : ''}
            {bytes(summary.bytes)}
            {summary.unknown > 0 ? ' · ' + t('link.unknownSize') : ''}
          </span>
          <small>
            {share ? t('link.futureTitles') : t('link.comparisonHint')}
          </small>
        </div>
        <div className="nearby-options">
          {share ? (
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
              <p className="nearby-warning">
                <AlertTriangle />
                {t('link.staleSelection')}
              </p>
            )}
            {count > 12000 && (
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
                {share ? (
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
      </section>
    </div>
  );
}
