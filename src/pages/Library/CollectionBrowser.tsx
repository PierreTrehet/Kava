import { showDesk } from '@/store/deskStore';
import { openNearby } from '@/components/nearby/open';
import { Smartphone } from 'lucide-react';
import {
  useDeferredValue,
  useLayoutEffect,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject
} from 'react';
import {
  ArrowUpRight,
  ChevronDown,
  ChevronLeft,
  LocateFixed,
  Pin,
  FolderCheck,
  FolderOpen,
  ListMusic,
  Pencil,
  Play,
  Plus,
  Search,
  Trash2,
  X
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { CollectionCover } from '@/components/layout/SidebarNav';
import { openPath, type LibraryFolder } from '@/lib/ipc';
import { Select } from '@/components/ui/Select';
import { LetterIndex } from './ArtistIndex';
import { readDisplaySetting, saveDisplaySetting } from './libraryView';
import {
  browsePlaylists,
  indexPlaylists,
  playlistLetters,
  playlistScopes,
  playlistSorts,
  type PlaylistBrowse,
  type PlaylistResult
} from '@/lib/playlistIndex';
import { formatTotalDuration, searchText } from '@/lib/mediaFormat';
import { useLibraryNavigation } from '@/store/libraryNavigation';
import { usePlaylistStore, type Playlist } from '@/store/playlistStore';
import { useFolderStore } from '@/store/folderStore';
import type { LibraryEntry } from '@/store/libraryStore';

export type CollectionEditor = (
  | { kind: 'playlist'; entry: Playlist }
  | { kind: 'folder'; entry: LibraryFolder }
) & { remove: boolean };
type Entry = LibraryFolder | Playlist;
type Edit = (editor: CollectionEditor) => void;

function CollectionActions({ entry, onEdit }: { entry: Entry; onEdit: Edit }) {
  const { t } = useTranslation();
  const folder = 'path' in entry;
  const edit = (remove: boolean) =>
    onEdit(
      'path' in entry
        ? { kind: 'folder', entry, remove }
        : { kind: 'playlist', entry, remove }
    );
  const rename = t(
    folder ? 'library.folderManager.actions.edit' : 'manager.rename'
  );
  const discard = t(
    folder ? 'library.folderManager.actions.delete' : 'common.actions.delete'
  );
  return (
    <>
      {folder && (
        <button
          className="k-icon"
          title={t('manager.openFolder')}
          aria-label={t('manager.openFolder')}
          onClick={() =>
            void openPath(entry.path).catch(() =>
              toast.error(t('settings.downloads.errors.openFolder'))
            )
          }
        >
          <FolderOpen />
        </button>
      )}
      <button
        className="k-button"
        onClick={() => edit(false)}
        title={rename}
        aria-label={rename}
      >
        <Pencil />
        <span className="wide-label">{rename}</span>
      </button>
      <button
        className="k-icon danger"
        onClick={() => edit(true)}
        title={discard}
        aria-label={discard}
      >
        <Trash2 />
      </button>
    </>
  );
}

export function CollectionHeader({
  entry,
  first,
  count,
  summary,
  onPlay,
  onCurrent,
  onEdit
}: {
  entry: Entry;
  first?: LibraryEntry;
  count: number;
  summary: string;
  onPlay: (entry: LibraryEntry) => void;
  onCurrent?: () => void;
  onEdit: Edit;
}) {
  const { t } = useTranslation();
  const go = useLibraryNavigation((s) => s.go);
  const folder = 'path' in entry;
  const results = useLibraryNavigation((s) => s.results);
  const back = results
    ? t('desk.backToResults')
    : t(folder ? 'library.filters.folder.all' : 'library.filters.playlist.all');
  return (
    <div className="k-line collection-header">
      {!folder && <CollectionCover entry={first} />}
      <div className="min-w-0 flex-1">
        <button
          type="button"
          className="flex items-center gap-1 font-extrabold text-emerald hover:underline"
          onClick={() =>
            results
              ? showDesk('Rechercher', { query: results.query, results })
              : go({ type: folder ? 'folders' : 'playlists' })
          }
        >
          <ChevronLeft size={18} />
          {back}
        </button>
        <p
          className="truncate k-muted k-text"
          title={folder ? entry.path : summary}
        >
          {folder
            ? entry.path
            : [
                count +
                  ' ' +
                  t(
                    count === 1
                      ? 'library.list.table.columns.media'
                      : 'manager.media'
                  ).toLowerCase(),
                summary
              ]
                .filter(Boolean)
                .join(' · ')}
        </p>
      </div>
      {!folder && (
        <button
          type="button"
          className="k-icon"
          title={t('desk.sendPlaylist')}
          aria-label={t('desk.sendPlaylist')}
          onClick={() => openNearby({ playlistIds: [entry.id] })}
        >
          <Smartphone />
        </button>
      )}
      {onCurrent && (
        <button
          className="k-icon"
          aria-label={t('playlistBrowser.current')}
          title={t('playlistBrowser.current')}
          onClick={onCurrent}
        >
          <LocateFixed />
        </button>
      )}
      {first && (
        <button className="k-button primary" onClick={() => onPlay(first)}>
          <Play />
          {t('library.actions.play')}
          {!folder && ' · ' + count}
        </button>
      )}
      <CollectionActions entry={entry} onEdit={onEdit} />
    </div>
  );
}

function readPins(): Set<string> {
  try {
    const value: unknown = JSON.parse(
      readDisplaySetting('pinnedPlaylists') ?? '[]'
    );
    if (Array.isArray(value))
      return new Set(value.filter((id) => typeof id === 'string'));
  } catch {
    /* Ignore obsolete display preferences. */
  }
  return new Set();
}

// The library stays mounted when opening a collection or the player.
export function usePlaylistBrowse() {
  const [filters, setFilters] = useState<PlaylistBrowse>({
    query: '',
    sort: 'recent',
    scope: 'all'
  });
  const [pins, setPins] = useState(readPins);
  useEffect(() => {
    const reload = () => setPins(readPins());
    window.addEventListener('kava:pins', reload);
    return () => window.removeEventListener('kava:pins', reload);
  }, []);
  const topRef = useRef(0);
  return {
    filters,
    pins,
    topRef,
    update: (patch: Partial<PlaylistBrowse>) => {
      topRef.current = 0;
      setFilters((prev) => ({ ...prev, ...patch }));
    },
    toggle: (id: string, entries: Playlist[]) => {
      const next = new Set(
        entries.filter((e) => pins.has(e.id)).map((e) => e.id)
      );
      if (next.has(id)) next.delete(id);
      else next.add(id);
      setPins(next);
      saveDisplaySetting('pinnedPlaylists', JSON.stringify([...next]));
    }
  };
}

type Result = { entry: LibraryFolder; count: number } | PlaylistResult;

function isPlaylist(hit: Result): hit is PlaylistResult {
  return 'tracks' in hit;
}

export function CollectionBrowser({
  type,
  items,
  onEdit,
  onDownloads,
  browse,
  searchRef
}: {
  type: 'playlists' | 'folders';
  items: LibraryEntry[];
  onEdit: Edit;
  onDownloads: () => void;
  browse: ReturnType<typeof usePlaylistBrowse>;
  searchRef: RefObject<HTMLInputElement | null>;
}) {
  const { t, i18n } = useTranslation();
  const go = useLibraryNavigation((s) => s.go);
  const playlists = usePlaylistStore((s) => s.playlists);
  const folders = useFolderStore((s) => s.folders);
  const list = type === 'playlists';
  const { filters, pins, topRef, update, toggle } = browse;
  const [folderQuery, setFolderQuery] = useState('');
  const query = list ? filters.query : folderQuery;
  const setQuery = (value: string) =>
    list ? update({ query: value }) : setFolderQuery(value);
  const deferred = useDeferredValue(filters);
  const index = useMemo(
    () => (list ? indexPlaylists(playlists, items) : []),
    [items, playlists, list]
  );
  const matches = useMemo(
    () => browsePlaylists(index, deferred, pins, i18n.language),
    [index, deferred, pins, i18n.language]
  );
  const starts = useMemo(() => playlistLetters(matches), [matches]);
  const counts = useMemo(() => {
    const map = new Map<string, number>();
    if (!list)
      for (const { folderId } of items)
        if (folderId) map.set(folderId, (map.get(folderId) ?? 0) + 1);
    return map;
  }, [items, list]);
  const folderResults = useMemo(() => {
    const term = searchText(folderQuery);
    return folders
      .filter((f) => !term || searchText(f.name + ' ' + f.path).includes(term))
      .map((entry) => ({ entry, count: counts.get(entry.id) ?? 0 }));
  }, [counts, folders, folderQuery]);
  const visible: Result[] = list ? matches : folderResults;
  const filtered = Boolean(query.trim() || (list && filters.scope !== 'all'));
  const rows = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (rows.current) rows.current.scrollTop = list ? topRef.current : 0;
  }, [list, topRef, deferred, folderQuery]);
  const clear = () =>
    list ? update({ query: '', scope: 'all' }) : setFolderQuery('');
  const create = t(
    list
      ? 'workspace.createPlaylist'
      : 'library.folderManager.createSection.title'
  );
  const placeholder = t(
    list ? 'playlistBrowser.search' : 'workspace.findFolder'
  );
  const HelpIcon = list ? ListMusic : FolderCheck;
  return (
    <section className="k-page collections">
      <header className="k-separator">
        <div className="k-line">
          <h1 className="k-heading">
            {t(list ? 'library.playlistManager.title' : 'workspace.folders')}
          </h1>
          <button
            className="k-button primary"
            onClick={() => go({ type: list ? 'newPlaylist' : 'newFolder' })}
          >
            <Plus />
            {create}
          </button>
        </div>
        {!list && <p className="mt-4 k-muted">{t('workspace.folderIntro')}</p>}
      </header>
      <div className="k-line">
        <label className="k-search">
          <Search />
          <input
            type="search"
            ref={searchRef}
            value={query}
            aria-label={list ? t('workspace.findPlaylist') : placeholder}
            placeholder={placeholder}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setQuery('');
            }}
          />
          {query ? (
            <button
              className="k-icon"
              aria-label={t('workspace.clearSearch')}
              onClick={() => {
                setQuery('');
                searchRef.current?.focus();
              }}
            >
              <X />
            </button>
          ) : (
            <kbd>Ctrl F</kbd>
          )}
        </label>
        <span role="status" className="k-muted k-text">
          {visible.length}{' '}
          {t(
            visible.length === 1
              ? list
                ? 'library.page.labels.playlist'
                : 'library.page.labels.folder'
              : list
                ? 'library.playlistManager.title'
                : 'workspace.folders'
          ).toLowerCase()}
        </span>
      </div>
      {list && (
        <div className="k-line playlist-tools">
          <div className="k-tabs">
            {playlistScopes.map((scope) => (
              <button
                key={scope}
                type="button"
                aria-pressed={scope === filters.scope}
                onClick={() => update({ scope })}
              >
                {t(
                  scope === 'audio'
                    ? 'library.folderManager.kind.audio'
                    : scope === 'video'
                      ? 'library.filters.kind.video'
                      : 'playlistBrowser.' + scope
                )}
              </button>
            ))}
          </div>
          <label className="k-button sort-button">
            <span className="truncate">
              {t('playlistBrowser.' + filters.sort)}
            </span>
            <ChevronDown />
            <Select
              value={filters.sort}
              aria-label={t('manager.sort')}
              onChange={(e) =>
                update({ sort: e.target.value as PlaylistBrowse['sort'] })
              }
            >
              {playlistSorts.map((sort) => (
                <option key={sort} value={sort}>
                  {t('playlistBrowser.' + sort)}
                </option>
              ))}
            </Select>
          </label>
        </div>
      )}
      <div className="collection-results">
        <div
          className="k-scroll k-row-list"
          ref={rows}
          onScroll={(e) => {
            if (list) topRef.current = e.currentTarget.scrollTop;
          }}
        >
          {visible.map((hit) => {
            const { entry } = hit;
            const playlist = isPlaylist(hit) ? hit : null;
            const view = () =>
              playlist
                ? go({
                    type: 'playlist',
                    id: entry.id,
                    reveal: playlist.match?.id
                  })
                : go({ type: 'folder', id: entry.id });
            const count = isPlaylist(hit) ? hit.tracks.length : hit.count;
            const hint =
              'path' in entry
                ? entry.path
                : !count
                  ? t('playlistBrowser.empty')
                  : [
                      playlist?.audio &&
                        t('library.folderManager.kind.audio') +
                          ' · ' +
                          playlist.audio,
                      playlist?.video &&
                        t('library.filters.kind.video') +
                          ' · ' +
                          playlist.video,
                      playlist?.seconds &&
                        formatTotalDuration(playlist.seconds, i18n.language)
                    ]
                      .filter(Boolean)
                      .join('   /   ');
            const pinLabel = t(
              playlist?.pinned ? 'playlistBrowser.unpin' : 'playlistBrowser.pin'
            );
            const matched = [playlist?.match?.title, playlist?.match?.uploader]
              .filter(Boolean)
              .join(' · ');
            return (
              <div
                key={entry.id}
                className="k-line collection-row"
                role="group"
                aria-label={entry.name}
              >
                <button
                  type="button"
                  className="collection-title"
                  onClick={view}
                >
                  {playlist ? (
                    <CollectionCover
                      entry={playlist.match ?? playlist.tracks[0]}
                    />
                  ) : (
                    <span className="collection-cover">
                      <FolderOpen />
                    </span>
                  )}
                  <span className="min-w-0">
                    <strong
                      className="block truncate k-minor"
                      title={entry.name}
                    >
                      {entry.name}
                    </strong>
                    <small
                      className="block truncate k-text k-muted"
                      title={hint}
                    >
                      {hint}
                    </small>
                    {matched && (
                      <small
                        className="block truncate text-emerald font-bold"
                        title={matched}
                      >
                        {matched}
                      </small>
                    )}
                  </span>
                </button>
                <div className="collection-count">
                  <span>
                    {count}{' '}
                    {t(
                      count === 1
                        ? 'library.list.table.columns.media'
                        : 'manager.media'
                    ).toLowerCase()}
                  </span>
                  {'kind' in entry && (
                    <small className="block text-emerald">
                      {t('library.folderManager.kind.' + entry.kind)}
                    </small>
                  )}
                </div>
                {playlist && (
                  <button
                    type="button"
                    className="k-icon playlist-pin"
                    aria-label={pinLabel}
                    title={pinLabel}
                    aria-pressed={playlist.pinned}
                    onClick={() => toggle(entry.id, playlists)}
                  >
                    <Pin fill={playlist.pinned ? 'currentColor' : 'none'} />
                  </button>
                )}
                <button
                  type="button"
                  className="k-button soft"
                  onClick={view}
                  aria-label={t('common.actions.open')}
                  title={t('common.actions.open')}
                >
                  <ArrowUpRight />
                  <span className="wide-label">{t('common.actions.open')}</span>
                </button>
                <CollectionActions entry={entry} onEdit={onEdit} />
              </div>
            );
          })}
          {!visible.length && (
            <div className="k-empty">
              <HelpIcon />
              <strong>
                {t(
                  filtered
                    ? 'manager.noResult'
                    : list
                      ? 'library.playlistManager.empty.title'
                      : 'library.folderManager.list.empty'
                )}
              </strong>
              {filtered ? (
                <button className="k-button" onClick={clear}>
                  {t('manager.clear')}
                </button>
              ) : (
                !items.length && (
                  <button className="k-button" onClick={onDownloads}>
                    {t('appShell.nav.downloads.label')}
                  </button>
                )
              )}
            </div>
          )}
        </div>
        {list &&
          filters.sort === 'name' &&
          matches.length >= 10 &&
          starts.size > 1 && (
            <LetterIndex
              starts={starts}
              label={t('library.playlistManager.title') + ' A–Z'}
              onJump={(i) =>
                rows.current?.children[i]?.scrollIntoView({
                  block: 'start',
                  inline: 'nearest'
                })
              }
            />
          )}
      </div>
      <div className="k-info">
        <HelpIcon />
        {t(list ? 'workspace.playlistHelp' : 'workspace.folderHelp')}
      </div>
    </section>
  );
}
