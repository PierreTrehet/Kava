import { useTranslation } from 'react-i18next';
import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { toast } from 'sonner';
import {
  ArrowDown,
  ArrowUp,
  GripVertical,
  Smartphone,
  RefreshCw,
  HardDrive,
  ListPlus,
  Play,
  Shuffle
} from 'lucide-react';
import { openNearby } from '@/components/nearby/open';
import { useDesk, showDesk } from '@/store/deskStore';
import type { LibraryEntry as Media } from '@/store/libraryStore';
import { usePlaylistStore, type Playlist } from '@/store/playlistStore';
import { usePlayerStore } from '@/store/playerStore';
import { sessionQueue, type SessionScope } from '@/lib/listening';
import { formatTime, searchText } from '@/lib/mediaFormat';
import {
  composeForTime,
  mergeLists,
  reorder,
  orderedTracks,
  type Rule
} from '@/lib/curation';
import { orderFromSource } from '@/lib/libraryRules';
import { canPlay } from '@/lib/hybrid';
import { messageOf } from '@/lib/onlineMedia';
import type { Collection } from '@/lib/collections';
import { collections } from '../Downloads/CollectionOptions';
import {
  ToolBody,
  ToolTabs,
  useOperation,
  ConfirmChoice
} from './LibraryTools';
import { useCatalog, useRule } from './SelectionDesk';
import { DeskList, SaveList } from './DeskLists';

import { durationLabel, type DeskTools } from './deskActions';
import { GroupsDesk, M3uDesk } from './ListExchange';

const tabs = [
  'Ordre',
  'File de lecture',
  'Groupes',
  'Selon la durée',
  'Comparer',
  'M3U8'
] as const;
type ListPanel = (typeof tabs)[number];
type Props = { tools: DeskTools; list: Playlist };
function available(tools: DeskTools, ids: string[]) {
  return ids
    .map((id) => tools.index.get(id))
    .filter((item): item is Media => !!item);
}

export function ListDesk({ tools }: { tools: DeskTools }) {
  const { t } = useTranslation();
  const { lists, request } = tools;
  const [id, choose] = useState(request.id);
  const [panel, select] = useState<ListPanel>(
    request.queue
      ? tabs[1]
      : (tabs.find((tab) => request.mode === tab) ?? tabs[0])
  );
  const list = lists.find((l) => l.id === id) ?? lists[0];
  const applies = panel === 'Ordre' || panel === 'Comparer' || panel === 'M3U8';
  return (
    <ToolBody>
      <h3 className="k-subtitle">{t('downloads.playlistManager.title')}</h3>
      <ToolTabs active={panel} options={tabs} onChange={select} />
      {applies && list && (
        <div className="k-wrap">
          <select
            aria-label={t('desk.organizeList')}
            value={list.id}
            onChange={(e) => choose(e.target.value)}
          >
            {lists.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name} · {l.itemIds.length}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="k-button"
            onClick={() => tools.go({ type: 'playlist', id: list.id })}
          >
            {t('common.actions.open')}
          </button>
        </div>
      )}
      {applies && panel !== 'M3U8' && !list && (
        <div className="tools-box">
          <p>{t('desk.noLists')}</p>
          <button
            className="k-button"
            onClick={() => tools.go({ type: 'newPlaylist' })}
          >
            <ListPlus />
            {t('library.item.menu.create')}
          </button>
        </div>
      )}
      {panel === 'Ordre' && list && (
        <OrderPane key={list.id} tools={tools} list={list} />
      )}
      {panel === 'File de lecture' && <QueuePane tools={tools} />}
      {panel === 'Comparer' && list && (
        <ComparisonPane key={list.id} tools={tools} list={list} />
      )}
      {panel === 'Selon la durée' && <TimedPane tools={tools} />}
      {panel === 'Groupes' && <GroupsDesk tools={tools} />}
      {panel === 'M3U8' && <M3uDesk tools={tools} list={list} />}
    </ToolBody>
  );
}

function OrderPane({ tools, list }: Props) {
  const { t } = useTranslation();

  const ids = list.itemIds;
  const { busy, run, error } = useOperation();
  const [sources, setSources] = useState<Collection[]>([]);
  const [restore, setRestore] = useState<string[]>();
  const [prev, setPrev] = useState<string[]>();
  const [move, setMove] = useState<{ start: number; end: number }>();
  const [page, change] = useState(0);
  const [notice, announce] = useState('');
  const region = useRef<HTMLDivElement>(null);
  const limit = 80;
  const offset = Math.min(
    page,
    Math.max(0, Math.floor((ids.length - 1) / limit) * limit)
  );
  const items = useMemo(() => available(tools, ids), [tools, ids]);
  const { rows, pending } = useCatalog(items);
  const source = sources.find((c) => c.playlistId === list.id);
  useEffect(() => {
    let stopped = false;
    void collections()
      .then((v) => {
        if (!stopped) setSources(v);
      })
      .catch((e) => toast.error(messageOf(e)));
    return () => {
      stopped = true;
    };
  }, []);
  const persist = (next: string[], focus?: string) => {
    if (busy || next.every((v, i) => ids[i] === v)) {
      setRestore(undefined);
      return;
    }
    void run(async () => {
      await usePlaylistStore
        .getState()
        .edit({ action: 'order', id: list.id, ids: next });
      setPrev(ids);
      setRestore(undefined);
      announce(
        focus
          ? t('desk.rankLabel', {
              title: tools.index.get(focus)?.title || t('manager.title'),
              n: next.indexOf(focus) + 1,
              total: ids.length
            })
          : t('desk.ordered')
      );
      if (focus) {
        const target = next.indexOf(focus);
        change(Math.floor(target / limit) * limit);
        requestAnimationFrame(() =>
          region.current
            ?.querySelector<HTMLButtonElement>(
              '[data-rank="' + target + '"] .desk-sort-handle'
            )
            ?.focus()
        );
      }
    });
  };
  const moveTo = (start: number, end: number) => {
    if (end !== start && end >= 0 && end < ids.length)
      persist(reorder(ids, start, end), ids[start]);
  };
  const hover = (event: PointerEvent<HTMLButtonElement>) => {
    if (!move || !region.current) return;
    const top = region.current.getBoundingClientRect();
    if (event.clientY < top.top + 32) region.current.scrollTop -= 16;
    if (event.clientY > top.bottom - 32) region.current.scrollTop += 16;
    const el = document
      .elementFromPoint(event.clientX, event.clientY)
      ?.closest<HTMLElement>('[data-rank]');
    if (!el || !region.current.contains(el)) return;
    const end = Number(el.dataset.rank);
    if (move.end !== end) setMove({ ...move, end });
  };
  return (
    <ToolBody busy={busy} error={error}>
      <div className="k-line">
        <strong>{durationLabel(items, t)}</strong>
        <div className="k-wrap">
          <button
            className="k-button primary"
            disabled={!items.some(canPlay)}
            onClick={() => tools.play(items)}
          >
            <Play />
            {t('library.actions.play')}
          </button>
          <button
            className="k-button"
            onClick={() =>
              showDesk('Mes fichiers', { id: list.id, mode: 'Hors connexion' })
            }
          >
            <HardDrive />
            {t('desk.ready')}
          </button>
          <button
            className="k-button"
            onClick={() => {
              tools.close();
              openNearby({ playlistIds: [list.id] });
            }}
          >
            <Smartphone />
            {t('desk.send')}
          </button>
        </div>
      </div>
      {source && (
        <div className="tools-box">
          <div className="k-line">
            <strong>{t('desk.linkedList')}</strong>
            <button
              className="k-button"
              onClick={() => tools.analyze(source.url)}
            >
              <RefreshCw />
              {t('desk.refreshSource')}
            </button>
          </div>
          <p className="k-muted">{t('desk.reviewSource')}</p>
        </div>
      )}
      <p className="k-muted">{t('desk.reorderTip')}</p>
      {pending}
      <div className="k-wrap">
        <button
          type="button"
          className="k-button"
          disabled={!!pending || items.length < 2}
          onClick={() =>
            setRestore(
              orderFromSource(
                ids,
                orderedTracks(items, rows).map((e) => e.id)
              )
            )
          }
        >
          {t('desk.trackOrder')}
        </button>
        {source && (
          <button
            className="k-button"
            onClick={() => setRestore(orderFromSource(ids, source.order))}
          >
            {t('desk.sourceOrder')}
          </button>
        )}
        {prev && (
          <button className="k-button" onClick={() => persist(prev)}>
            {t('desk.undoMove')}
          </button>
        )}
      </div>
      {restore && (
        <ConfirmChoice
          question={t('desk.reorderQuestion')}
          action={t('common.actions.apply')}
          accept={() => persist(restore)}
          cancel={() => setRestore(undefined)}
        />
      )}
      <span className="sr-only" role="status">
        {notice}
      </span>
      <div ref={region} className="tools-list">
        {ids.slice(offset, offset + limit).map((id, i) => {
          const item = tools.index.get(id);
          const rank = i + offset;
          const name = item?.title || t('desk.itemMissing');
          return (
            <div
              key={id}
              className="k-line"
              data-rank={rank}
              data-drop={move?.end === rank}
            >
              <button
                className="k-icon desk-sort-handle"
                aria-label={t('desk.moveItem', { title: name, n: rank + 1 })}
                aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setMove({ start: rank, end: rank });
                }}
                onPointerMove={hover}
                onPointerCancel={() => setMove(undefined)}
                onPointerUp={() => {
                  if (move) moveTo(move.start, move.end);
                  setMove(undefined);
                }}
                onKeyDown={(e) => {
                  if (e.altKey && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
                    e.preventDefault();
                    moveTo(rank, rank + (e.key === 'ArrowUp' ? -1 : 1));
                  }
                }}
              >
                <GripVertical />
              </button>
              <span className="k-muted">{rank + 1}</span>
              <button
                type="button"
                className="desk-title"
                disabled={!item}
                onClick={() => tools.manage([id])}
              >
                {name}
              </button>
              <div className="k-wrap">
                <button
                  className="k-icon"
                  disabled={!rank}
                  title={t('manager.moveUp')}
                  aria-label={t('manager.moveUp') + ' ' + name}
                  onClick={() => moveTo(rank, rank - 1)}
                >
                  <ArrowUp />
                </button>
                <button
                  className="k-icon"
                  disabled={rank === ids.length - 1}
                  title={t('manager.moveDown')}
                  aria-label={t('manager.moveDown') + ' ' + name}
                  onClick={() => moveTo(rank, rank + 1)}
                >
                  <ArrowDown />
                </button>
                {ids.length > 12 && (
                  <input
                    key={rank}
                    type="number"
                    className="w-24"
                    aria-label={t('desk.rank', { title: name })}
                    min={1}
                    max={ids.length}
                    defaultValue={rank + 1}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && e.currentTarget.validity.valid)
                        moveTo(rank, Number(e.currentTarget.value) - 1);
                    }}
                  />
                )}
              </div>
            </div>
          );
        })}
      </div>
      {ids.length > limit && (
        <div className="k-line">
          <button
            type="button"
            disabled={!offset}
            className="k-button"
            onClick={() => change(offset - limit)}
          >
            {t('playbackBar.previous')}
          </button>
          <span>
            {offset + 1}–{Math.min(offset + limit, ids.length)} / {ids.length}
          </span>
          <button
            type="button"
            disabled={offset + limit >= ids.length}
            className="k-button"
            onClick={() => change(offset + limit)}
          >
            {t('playbackBar.next')}
          </button>
        </div>
      )}
    </ToolBody>
  );
}

function QueuePane({ tools }: { tools: DeskTools }) {
  const { t } = useTranslation();
  const queue = usePlayerStore((s) => s.queue);
  const currentId = usePlayerStore((s) => s.currentId);
  const [scope, setScope] = useState<SessionScope>('all');
  const [selected, pick] = useState<Set<string>>(() => new Set());
  const [text, setText] = useState('');
  const known = useMemo(() => new Set(tools.index.keys()), [tools.index]);
  const { ids, excluded } = sessionQueue(
    { currentId, queue },
    known,
    scope,
    selected
  );
  const rows = available(tools, ids);
  const q = searchText(text);
  return (
    <ToolBody>
      <div className="k-wrap">
        <select
          aria-label={t('desk.queueScope')}
          value={scope}
          onChange={(e) => setScope(e.target.value as SessionScope)}
        >
          <option value="all">{t('desk.entire')}</option>
          <option value="rest">{t('desk.after')}</option>
          <option value="selection">{t('desk.picked')}</option>
        </select>
        <span role="status">
          {ids.length} {t('desk.chosen')}
        </span>
      </div>
      {!queue.length && <p>{t('desk.queueEmpty')}</p>}
      {scope === 'selection' && (
        <>
          <input
            type="search"
            placeholder={t('desk.findQueue')}
            aria-label={t('desk.findQueue')}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="tools-list">
            {available(tools, queue)
              .filter((e) => searchText(e.title + ' ' + e.uploader).includes(q))
              .map((item) => (
                <label key={item.id}>
                  <input
                    type="checkbox"
                    checked={selected.has(item.id)}
                    onChange={(e) => {
                      const next = new Set(selected);
                      if (e.target.checked) next.add(item.id);
                      else next.delete(item.id);
                      pick(next);
                    }}
                  />
                  {item.title}
                  {item.id === currentId ? ' · ' + t('manager.active') : ''}
                </label>
              ))}
          </div>
        </>
      )}
      {excluded > 0 && (
        <p className="k-muted">
          {excluded} {t('desk.excludedQueue', { count: excluded })}
        </p>
      )}
      <SaveList
        ids={ids}
        caption={t('desk.saveQueue')}
        after={(id) => showDesk('Playlists', { id })}
      />
      <p className="k-muted">{t('desk.queueHelp')}</p>
      <DeskList tools={tools} rows={rows} noSummary />
    </ToolBody>
  );
}

function ComparisonPane({ tools, list }: Props) {
  const { t } = useTranslation();
  const others = tools.lists.filter((p) => p.id !== list.id);
  const [choice, choose] = useState('');
  const other = others.find((l) => l.id === choice) ?? others[0];
  const [alternate, flip] = useState(false);
  const [mode, change] = useState<
    'Fusion' | 'En commun' | 'Première seule' | 'Seconde seule'
  >('Fusion');
  if (!other) return <p>{t('desk.secondList')}</p>;
  const { union, common, first, second } = mergeLists(
    list.itemIds,
    other.itemIds,
    alternate
  );
  const ids =
    mode === 'Fusion'
      ? union
      : mode === 'En commun'
        ? common
        : mode === 'Première seule'
          ? first
          : second;
  const rows = available(tools, ids);
  return (
    <ToolBody>
      <label>
        {t('desk.compareWith')}
        <select
          aria-label={t('desk.compareWith')}
          value={other.id}
          onChange={(e) => choose(e.target.value)}
        >
          {others.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name} · {o.itemIds.length}
            </option>
          ))}
        </select>
      </label>
      <p>
        {t('desk.comparison', {
          n: common.length,
          a: first.length,
          left: list.name,
          b: second.length,
          right: other.name
        })}
      </p>
      <ToolTabs
        options={
          ['Fusion', 'En commun', 'Première seule', 'Seconde seule'] as const
        }
        active={mode}
        onChange={change}
      />
      {mode === 'Fusion' && (
        <>
          <label>
            <input
              type="checkbox"
              checked={alternate}
              onChange={(e) => flip(e.target.checked)}
            />
            <Shuffle size={16} />
            {t('desk.alternate')}
          </label>
          <p className="k-muted">{t('desk.mergeOnce')}</p>
        </>
      )}
      {ids.length !== rows.length && (
        <p className="tools-error">
          {ids.length - rows.length}{' '}
          {t('desk.notAdded', { count: ids.length - rows.length })}
        </p>
      )}
      <SaveList
        ids={rows.map((r) => r.id)}
        caption={
          mode === 'Fusion' ? t('desk.createMerged') : t('desk.createFrom')
        }
      />
      <DeskList tools={tools} rows={rows} />
    </ToolBody>
  );
}

function TimedPane({ tools }: { tools: DeskTools }) {
  const { t } = useTranslation();
  const [minutes, choose] = useState(35);
  const [kind, setKind] = useState<Rule['kind']>('all');
  const [fav, star] = useState(false);
  const [source, select] = useState('');
  const [view, apply] = useState('');
  const history = useDesk((s) => s.history);
  const views = useDesk((s) => s.views);
  const { rows, pending } = useCatalog(tools.items, !!view);
  const filter = useMemo(() => {
    const saved = views.find((v) => v.id === view)?.rule ?? {};
    return {
      ...saved,
      kind: kind === 'all' ? saved.kind : kind,
      playlistId: source || saved.playlistId,
      favorite: fav || saved.favorite,
      location: 'local' as const
    };
  }, [source, kind, fav, view, views]);
  const items = useRule(tools, filter, rows);
  const activeQueue = usePlayerStore((s) => s.queue);
  const {
    remaining,
    unknown,
    items: selection
  } = useMemo(
    () =>
      composeForTime(
        items,
        minutes * 60,
        new Set([...history.slice(0, 50).map((h) => h.id), ...activeQueue])
      ),
    [history, activeQueue, minutes, items]
  );
  return (
    <ToolBody>
      <div className="tools-grid">
        <label>
          {t('desk.timeAvailable')}
          <input
            type="number"
            min={1}
            max={1440}
            value={minutes || ''}
            onChange={(e) =>
              choose(
                Math.max(
                  0,
                  Math.min(1440, Math.round(Number(e.target.value) || 0))
                )
              )
            }
          />
        </label>
        <label>
          {t('downloads.formats.columns.type')}
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as Rule['kind'])}
          >
            <option value="all">{t('desk.bothKinds')}</option>
            <option value="audio">{t('common.labels.audio')}</option>
            <option value="video">{t('common.labels.video')}</option>
          </select>
        </label>
        <label>
          {t('common.labels.playlist')}
          <select value={source} onChange={(e) => select(e.target.value)}>
            <option value="">{t('library.filters.playlist.all')}</option>
            {tools.lists.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('desk.savedView')}
          <select value={view} onChange={(e) => apply(e.target.value)}>
            <option value="">{t('desk.whole')}</option>
            {views.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label>
        <input
          type="checkbox"
          checked={fav}
          onChange={(e) => star(e.target.checked)}
        />
        {t('desk.starsOnly')}
      </label>
      <p className="k-muted">{t('desk.durationHelp')}</p>
      {pending}
      <div className="tools-box" role="status">
        <strong>
          {t('desk.timeResult', {
            duration: formatTime(minutes * 60 - remaining),
            rest: formatTime(remaining)
          })}
        </strong>
        {unknown > 0 && (
          <p>
            {unknown} {t('desk.skippedDuration', { count: unknown })}
          </p>
        )}
      </div>
      <DeskList tools={tools} save rows={selection} />
    </ToolBody>
  );
}
