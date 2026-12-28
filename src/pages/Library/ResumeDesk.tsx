import { useTranslation } from 'react-i18next';
import { useMemo, useEffect, useRef, useLayoutEffect } from 'react';
import { captionLibrary, chapterKey } from '@/lib/captionLibrary';
import { captionTime, type CaptionHit } from '@/lib/captions';
import { clockLabel } from '@/lib/playbackTools';
import { chooseTrack, useListening } from '@/store/listeningStore';
import { canPlay } from '@/lib/hybrid';
import { searchText } from '@/lib/mediaFormat';
import { History, LibraryBig, Pause, Play, Pin, Search } from 'lucide-react';
import { useDesk, showDesk } from '@/store/deskStore';
import { usePlayerStore } from '@/store/playerStore';
import { useVideoStore } from '@/store/videoStore';
import { usePlaybackPositions } from '@/store/playbackPositions';
import { releaseAudio } from '@/lib/audioPlayback';
import { restoreSession } from '@/lib/listening';
import { formatDuration } from '@/lib/mediaFormat';
import { readDisplaySetting } from './libraryView';
import { DeskPreferences } from './DeskPreferences';
import { TitleCard, ToolBody, useOperation } from './LibraryTools';
import { DeskList } from './DeskLists';
import type { DeskTools } from './deskActions';
import type { LibraryEntry as Media } from '@/store/libraryStore';
import { useFolderStore } from '@/store/folderStore';
import { useDownloadsState } from '../Downloads/state';
import { useDeferredValue, useState } from 'react';
import { groupMatches } from '@/lib/listening';
import { useOrganizer } from '@/store/organizerStore';

export function ResumeDesk({ tools }: { tools: DeskTools }) {
  const { t, i18n } = useTranslation();
  const desk = useDesk();
  const { busy, error, run } = useOperation();
  const { items, index, lists } = tools;
  const positions = usePlaybackPositions((s) => s.records);
  const recent = useMemo(() => {
    const skip = new Set([
      ...desk.done,
      ...desk.hidden,
      ...positions.map((b) => b.id),
      ...desk.history.map((h) => h.id)
    ]);
    return items
      .filter((i) => !skip.has(i.id))
      .slice()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 12);
  }, [desk.done, desk.hidden, desk.history, items, positions]);
  const pins = useMemo(() => {
    try {
      return new Set<string>(
        JSON.parse(readDisplaySetting('pinnedPlaylists') || '[]')
      );
    } catch {
      return new Set<string>();
    }
  }, []);
  const session = desk.session;
  const { restored, missing } = session
    ? restoreSession(session, items)
    : { restored: undefined, missing: [] };
  const resume = restored && index.get(restored.currentId);
  const continueWith = positions.filter(
    (r) =>
      !desk.hidden.includes(r.id) &&
      !desk.done.includes(r.id) &&
      index.has(r.id)
  );
  const history = [...new Set(desk.history.map((h) => h.id))]
    .map((id) => index.get(id))
    .filter((e): e is Media => !!e);
  const active = usePlayerStore(
    (s) => s.status === 'playing' || s.status === 'loading'
  );
  return (
    <ToolBody busy={busy} error={error}>
      <div className="k-line">
        <h3 className="k-subtitle">{t('manager.resume')}</h3>
        <button
          className="k-button"
          aria-pressed={desk.discreet}
          onClick={() => desk.privacy(!desk.discreet)}
        >
          {desk.discreet ? t('desk.privateOn') : t('desk.privateMode')}
        </button>
      </div>
      {session && (
        <section className="tools-box">
          {resume && restored ? (
            <TitleCard item={resume}>
              <p>
                {t('desk.lastQueue', {
                  count: restored.queue.length,
                  time: formatDuration(restored.progressSec),
                  n: restored.queue.length,
                  date: new Date(session.updatedAt).toLocaleString(
                    i18n.language
                  )
                })}
              </p>
            </TitleCard>
          ) : (
            <p>{t('desk.queueMissing')}</p>
          )}
          {!!missing.length && (
            <p>
              {missing.length}{' '}
              {t('desk.unavailableItems', { count: missing.length })}{' '}
              {missing
                .slice(0, 4)
                .map((id) => index.get(id)?.title || t('desk.removedTitle'))
                .join(' · ')}
            </p>
          )}
          <div className="k-wrap">
            <button
              className="k-button primary"
              disabled={!restored || active}
              onClick={() =>
                void run(async () => {
                  if (!restored) return;
                  const player = usePlayerStore.getState();
                  if (useVideoStore.getState().current)
                    useVideoStore.getState().close();
                  if (player.currentId)
                    await releaseAudio(new Set([player.currentId]));
                  usePlayerStore.setState({ ...restored, privateQueue: false });
                  tools.go({ type: 'listening' });
                })
              }
            >
              <Pause />
              {t('desk.pauseRestore')}
            </button>
            {!active && (
              <button className="k-button" onClick={desk.dismissSession}>
                {t('desk.elsewhere')}
              </button>
            )}
          </div>
          {active && <span>{t('desk.pauseFirst')}</span>}
        </section>
      )}
      {!!continueWith.length && (
        <section>
          <h3 className="k-minor">{t('manager.active')}</h3>
          <div className="tools-list">
            {continueWith.slice(0, 20).map((r) => (
              <div className="k-line" key={r.id}>
                <button
                  className="desk-title"
                  onClick={() => tools.manage([r.id])}
                >
                  {index.get(r.id)?.title}
                </button>
                <button
                  className="k-button"
                  onClick={() => tools.play([index.get(r.id)!], r.position)}
                >
                  <Play />
                  {formatDuration(r.position)}
                </button>
              </div>
            ))}
          </div>
        </section>
      )}
      {!!pins.size && (
        <div className="k-wrap">
          {lists
            .filter((l) => pins.has(l.id))
            .map((l) => (
              <button
                key={l.id}
                className="k-button"
                onClick={() => tools.go({ type: 'playlist', id: l.id })}
              >
                <Pin />
                {l.name}
              </button>
            ))}
        </div>
      )}
      <h3 className="k-minor">{t('desk.newMedia')}</h3>
      <DeskList rows={recent} tools={tools} noSummary limit={5} />
      <details className="tools-box">
        <summary>
          <History size={16} className="inline" /> {t('desk.history')}
        </summary>
        <DeskPreferences />
        {!!history.length && !desk.discreet && (
          <DeskList tools={tools} rows={history} noSummary limit={10} />
        )}
      </details>
    </ToolBody>
  );
}

export function SearchDesk({ tools }: { tools: DeskTools }) {
  const { t } = useTranslation();
  const { items, lists } = tools;
  const [query, setQuery] = useState(tools.request.query ?? '');
  const { results: restore } = tools.request;
  const [expanded, setExpanded] = useState(restore?.expanded ?? '');
  const [offset, setOffset] = useState(restore?.offset ?? 0);
  const searchBox = useRef<HTMLInputElement>(null);
  const fromSearch = (target: string) => ({
    target,
    query,
    expanded,
    offset,
    scroll: searchBox.current?.closest('.desk-content')?.scrollTop ?? 0
  });
  useLayoutEffect(() => {
    if (!restore) return;
    const panel = searchBox.current?.closest<HTMLElement>('.desk-content');
    if (!panel) return;
    const focus = Array.from(
      panel.querySelectorAll<HTMLElement>('[data-result]')
    ).find((node) => node.dataset.result === restore.target);
    (focus ?? searchBox.current)?.focus({ preventScroll: true });
    panel.scrollTop = restore.scroll;
    if (focus) {
      const box = focus.getBoundingClientRect(),
        bounds = panel.getBoundingClientRect();
      if (box.bottom > bounds.bottom || box.top < bounds.top)
        focus.scrollIntoView({ block: 'nearest' });
    }
  }, [restore]);
  const q = useDeferredValue(query.trim());
  const folders = useFolderStore((s) => s.folders);
  const { timelineItems } = useDownloadsState('createdAt');
  const details = useOrganizer((s) => s.details);
  const marks = useDesk((s) => s.marks);
  const [lines, setLines] = useState<CaptionHit[]>([]);
  const useIndex = useListening((s) => s.useTextIndex);
  const metadata = useListening((s) => s.metadata);
  const tracks = useListening((s) => s.tracks);
  const revision = useListening((s) => s.revision);
  const [unavailable, report] = useState(false);
  useEffect(() => {
    if (!q || !useIndex) return;
    let live = true;
    const timeout = window.setTimeout(
      () =>
        void captionLibrary
          .search(q)
          .then((hits) => {
            if (live) {
              setLines(hits);
              report(false);
            }
          })
          .catch(() => {
            if (live) {
              report(true);
              setLines([]);
            }
          }),
      180
    );
    return () => {
      live = false;
      window.clearTimeout(timeout);
    };
  }, [q, useIndex, revision]);
  const passages = useMemo(() => {
    if (!q) return [];
    const words = searchText(q).split(/\s+/).filter(Boolean);
    const rows = marks.map((m) => ({
      id: m.id,
      mediaId: m.mediaId,
      text: m.text,
      at: m.time,
      label: t('desk.mark')
    }));
    for (const [id, info] of Object.entries(metadata)) {
      info.chapters?.forEach((c, i) =>
        rows.push({
          id: 'chap.' + id + '.' + i,
          mediaId: id,
          text: c.title,
          at: c.start,
          label: t('desk.chapter')
        })
      );
    }
    return rows.filter((m) => {
      const text = searchText(m.text);
      return words.every((w) => text.includes(w));
    });
  }, [metadata, q, marks, t]);
  const results = (rows: ((typeof passages)[number] & { track?: string })[]) =>
    rows.flatMap((r) => {
      const m = tools.index.get(r.mediaId);
      if (!m) return [];
      return [
        {
          id: r.id,
          name:
            clockLabel(r.at) +
            ' · ' +
            r.text +
            ' — ' +
            m.title +
            ' · ' +
            r.label,
          open: () => {
            if (!canPlay(m)) {
              tools.manage([m.id]);
              return;
            }
            if (r.track && m.kind === 'video')
              chooseTrack(m.id, { source: r.track });
            tools.play([m], r.at);
          }
        }
      ];
    });
  // Current metadata wins over an older snapshot, including after a relink.
  const persistentChapters = useIndex
    ? lines.filter(
        (row) => row.key === chapterKey && !Object.hasOwn(metadata, row.mediaId)
      )
    : [];
  const named = results([
    ...passages,
    ...persistentChapters.map((r, i) => ({
      ...r,
      id: 'chapter' + i,
      label: t('desk.chapter')
    }))
  ]);
  const sentences = useIndex
    ? results(
        lines
          .filter((r) => r.key !== chapterKey)
          .map((r, i) => ({
            ...r,
            id: r.key + '.' + i,
            track: r.key,
            at: captionTime(r.at, tracks[r.mediaId]?.delay),
            label: r.label + (r.language ? ' · ' + r.language : '')
          }))
      )
    : [];
  const found = useMemo(
    () =>
      q ? groupMatches(q, items, lists, folders, timelineItems, details) : null,
    [q, items, lists, folders, timelineItems, details]
  );
  const group = (
    label: string,
    rows: { id: string; name: string; open: () => void; target?: string }[]
  ) => {
    if (!rows.length) return null;
    const full = expanded === label;
    return (
      <section>
        <div className="k-line">
          <h3 className="k-minor">
            {label} · {rows.length}
          </h3>
          {rows.length > 4 && (
            <button
              className="panel-text-action"
              onClick={() => setExpanded(full ? '' : label)}
            >
              {full ? t('appShell.chrome.minimize') : t('desk.seeAll')}
            </button>
          )}
        </div>
        <div className="tools-list">
          {rows.slice(0, full ? rows.length : 4).map((r) => (
            <button key={r.id} data-result={r.target} onClick={r.open}>
              <LibraryBig size={16} />
              <span
                className="line-clamp-2 break-words text-start"
                title={r.name}
              >
                {r.name}
              </span>
            </button>
          ))}
        </div>
      </section>
    );
  };
  const count = found
    ? Object.values(found).reduce((n, arr) => n + arr.length, 0) +
      named.length +
      sentences.length
    : 0;
  return (
    <ToolBody>
      <h3 className="k-subtitle">{t('desk.searchAll')}</h3>
      <label className="k-wrap">
        <Search size={17} />
        <input
          type="search"
          ref={searchBox}
          className="flex-1"
          autoFocus={!restore}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setExpanded('');
            setOffset(0);
            setLines([]);
          }}
          placeholder={t('desk.searchHint')}
          aria-label={t('desk.searchAll')}
        />
      </label>
      {!found ? (
        <p className="k-muted">{t('desk.searchKeys')}</p>
      ) : (
        <>
          <div role="status" className="k-muted">
            {count} {t('desk.matches', { count })}
          </div>
          {group(t('desk.chapters'), named)}
          {group(t('desk.captionMatches'), sentences)}
          {useIndex && unavailable && (
            <p role="alert" className="tools-error">
              {t('desk.indexFailure')}
            </p>
          )}
          {useIndex && lines.length === 250 && (
            <p className="k-muted">{t('desk.refine')}</p>
          )}
          {!!found.media.length && (
            <section>
              <div className="k-line">
                <h3 className="k-minor">
                  {t('desk.media')} {found.media.length}
                </h3>
                {found.media.length > 4 && (
                  <button
                    className="panel-text-action"
                    onClick={() =>
                      setExpanded(expanded === 'media' ? '' : 'media')
                    }
                  >
                    {expanded === 'media'
                      ? t('appShell.chrome.minimize')
                      : t('desk.seeAll')}
                  </button>
                )}
              </div>
              <DeskList
                key={q}
                tools={tools}
                start={offset}
                onPage={setOffset}
                rows={
                  expanded === 'media' ? found.media : found.media.slice(0, 4)
                }
                noSummary
              />
            </section>
          )}
          {group(
            t('desk.performers'),
            found.artists.map((a) => ({
              id: a.name,
              name: a.name,
              open: () => showDesk('Artistes et albums', { query: a.name })
            }))
          )}
          {group(
            t('downloads.playlistManager.title'),
            found.playlists.map((p) => ({
              id: p.id,
              name:
                p.name +
                (p.reveal ? ' · ' + tools.index.get(p.reveal)?.title : ''),
              target: 'playlist:' + p.id,
              open: () =>
                tools.go({
                  type: 'playlist',
                  id: p.id,
                  reveal: p.reveal,
                  results: fromSearch('playlist:' + p.id)
                })
            }))
          )}
          {group(
            t('workspace.folders'),
            found.folders.map((f) => ({
              id: f.id,
              name: f.name,
              target: 'folder:' + f.id,
              open: () =>
                tools.go({
                  type: 'folder',
                  id: f.id,
                  results: fromSearch('folder:' + f.id)
                })
            }))
          )}
          {group(
            t('appShell.nav.downloads.label'),
            found.transfers.map((j) => ({
              id: j.id,
              name: j.meta?.title || j.sourceLabel || t('desk.transfer'),
              open: () => tools.transfer(j.id)
            }))
          )}
        </>
      )}
    </ToolBody>
  );
}
