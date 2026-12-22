import { useMemo, useState } from 'react';
import {
  ArrowUpRight,
  ChevronLeft,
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
import { searchText } from '@/lib/mediaFormat';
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
  onEdit
}: {
  entry: Entry;
  first?: LibraryEntry;
  count: number;
  summary: string;
  onPlay: (entry: LibraryEntry) => void;
  onEdit: Edit;
}) {
  const { t } = useTranslation();
  const go = useLibraryNavigation((s) => s.go);
  const folder = 'path' in entry;
  const back = t(
    folder ? 'library.filters.folder.all' : 'library.filters.playlist.all'
  );
  return (
    <div className="k-line collection-header">
      {!folder && <CollectionCover entry={first} />}
      <div className="min-w-0 flex-1">
        <button
          type="button"
          className="flex items-center gap-1 font-extrabold text-emerald hover:underline"
          onClick={() => go({ type: folder ? 'folders' : 'playlists' })}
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
            : [count + ' ' + t('manager.media').toLowerCase(), summary]
                .filter(Boolean)
                .join(' · ')}
        </p>
      </div>
      {first && (
        <button className="k-button primary" onClick={() => onPlay(first)}>
          <Play />
          {t('library.actions.play')}
        </button>
      )}
      <CollectionActions entry={entry} onEdit={onEdit} />
    </div>
  );
}

export function CollectionBrowser({
  type,
  items,
  onEdit,
  onDownloads
}: {
  type: 'playlists' | 'folders';
  items: LibraryEntry[];
  onEdit: Edit;
  onDownloads: () => void;
}) {
  const { t } = useTranslation();
  const go = useLibraryNavigation((s) => s.go);
  const playlists = usePlaylistStore((s) => s.playlists);
  const folders = useFolderStore((s) => s.folders);
  const list = type === 'playlists';
  const [query, setQuery] = useState('');
  const records = list ? playlists : folders;
  const visible = useMemo(() => {
    const term = searchText(query);
    return records.filter(
      (entry) =>
        !term ||
        searchText(
          entry.name + ('path' in entry ? ' ' + entry.path : '')
        ).includes(term)
    );
  }, [records, query]);
  const members = useMemo(() => {
    const map = new Map<
      string,
      { audio: number; video: number; first: LibraryEntry }
    >();
    for (const item of items) {
      const id = list ? item.playlistId : item.folderId;
      if (!id) continue;
      const current = map.get(id) ?? { audio: 0, video: 0, first: item };
      current[item.kind]++;
      map.set(id, current);
    }
    return map;
  }, [list, items]);
  const create = t(
    list
      ? 'workspace.createPlaylist'
      : 'library.folderManager.createSection.title'
  );
  const placeholder = t(
    list ? 'workspace.findPlaylist' : 'workspace.findFolder'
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
        <p className="mt-4 k-muted">
          {t(list ? 'workspace.playlistIntro' : 'workspace.folderIntro')}
        </p>
      </header>
      <div className="k-line">
        <label className="k-search">
          <Search />
          <input
            type="search"
            value={query}
            aria-label={placeholder}
            placeholder={placeholder}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setQuery('');
            }}
          />
          {query && (
            <button
              className="k-icon"
              aria-label={t('workspace.clearSearch')}
              onClick={() => setQuery('')}
            >
              <X />
            </button>
          )}
        </label>
        <span role="status" className="k-muted k-text">
          {visible.length}{' '}
          {t(
            list ? 'library.playlistManager.title' : 'workspace.folders'
          ).toLowerCase()}
        </span>
      </div>
      <div className="k-scroll k-row-list">
        {visible.map((entry) => {
          const count = members.get(entry.id);
          const view = () =>
            go({ type: list ? 'playlist' : 'folder', id: entry.id });
          const hint =
            'path' in entry
              ? entry.path
              : [
                  t('library.folderManager.kind.audio') +
                    ' · ' +
                    (count?.audio ?? 0),
                  t('library.folderManager.kind.video') +
                    ' · ' +
                    (count?.video ?? 0)
                ].join('    /    ');
          return (
            <div
              key={entry.id}
              className="k-line collection-row"
              role="group"
              aria-label={entry.name}
            >
              <button type="button" className="collection-title" onClick={view}>
                {list ? (
                  <CollectionCover entry={count?.first} />
                ) : (
                  <span className="collection-cover">
                    <FolderOpen />
                  </span>
                )}
                <span className="min-w-0">
                  <strong className="block truncate k-minor" title={entry.name}>
                    {entry.name}
                  </strong>
                  <small className="block truncate k-text k-muted" title={hint}>
                    {hint}
                  </small>
                </span>
              </button>
              <div className="collection-count">
                <span>
                  {(count?.audio ?? 0) + (count?.video ?? 0)}{' '}
                  {t('manager.media').toLowerCase()}
                </span>
                {'kind' in entry && (
                  <small className="block text-emerald">
                    {t('library.folderManager.kind.' + entry.kind)}
                  </small>
                )}
              </div>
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
                query
                  ? 'manager.noResult'
                  : list
                    ? 'library.playlistManager.empty.title'
                    : 'library.folderManager.list.empty'
              )}
            </strong>
            {query ? (
              <button className="k-button" onClick={() => setQuery('')}>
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
      <div className="k-info">
        <HelpIcon />
        {t(list ? 'workspace.playlistHelp' : 'workspace.folderHelp')}
      </div>
    </section>
  );
}
