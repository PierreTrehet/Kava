import { showDesk } from '@/store/deskStore';
import { Search as GlobalSearch } from 'lucide-react';
import { useMemo, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  ChevronRight,
  Download,
  Folder,
  Heart,
  Library,
  ListMusic,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Repeat2,
  Settings,
  SlidersHorizontal,
  X,
  type LucideIcon
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { MediaArtwork } from '@/components/media/MediaArtwork';
import { useConversionStore } from '@/store/conversionStore';
import { useFolderStore } from '@/store/folderStore';
import {
  useLibraryNavigation,
  type Destination
} from '@/store/libraryNavigation';
import { useLibraryStore, type LibraryEntry } from '@/store/libraryStore';
import { usePlaylistStore } from '@/store/playlistStore';
import { cn } from '@/lib/cn';
import type { AppView } from '@/types/app';

const kavaLogo = new URL('../../assets/Kava logo.svg', import.meta.url).href;
const kavaLeaf = new URL('../../assets/KavaLeafIcon.svg', import.meta.url).href;

type Props = {
  separator: import('react').ReactNode;
  activeView: AppView;
  onNavigate: (view: AppView) => void;
  collapsed: boolean;
  onToggle: () => void;
};

export function CollectionCover({ entry }: { entry?: LibraryEntry }) {
  return (
    <span className="collection-cover">
      {entry ? (
        <MediaArtwork
          source={entry.artworkPath}
          mediaPath={entry.path}
          revision={entry.sizeBytes}
          title={entry.title}
          kind={entry.kind}
        />
      ) : (
        <ListMusic aria-hidden="true" />
      )}
    </span>
  );
}

function NavLink({
  icon: Icon,
  label,
  current,
  collapsed,
  onClick,
  count
}: {
  icon: LucideIcon;
  label: string;
  current: boolean;
  collapsed: boolean;
  onClick: () => void;
  count?: number;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rail-action"
      aria-current={current ? 'page' : undefined}
      title={label}
      aria-label={label}
    >
      <Icon aria-hidden="true" />
      {!collapsed && <span className="truncate">{label}</span>}
      {Boolean(count) && <span className="rail-count">{count}</span>}
    </button>
  );
}

function recent<T extends { updatedAt: string }>(entries: T[]) {
  return [...entries]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 2);
}

function Collections({
  kind,
  collapsed,
  active,
  open
}: {
  kind: 'playlist' | 'folder';
  collapsed: boolean;
  active: boolean;
  open: (target: Destination) => void;
}) {
  const { t } = useTranslation();
  const [flyout, setFlyout] = useState(false);
  const [center, setCenter] = useState(0);
  const playlists = usePlaylistStore((s) => s.playlists);
  const folders = useFolderStore((s) => s.folders);
  const playlist = kind === 'playlist';
  const activeId = useLibraryNavigation((s) =>
    playlist ? s.activePlaylistId : s.activeFolderId
  );
  const section = useLibraryNavigation((s) => s.section);
  const items = useLibraryStore((s) => (playlist ? s.items : null));
  const entries = useMemo(
    () => (playlist ? recent(playlists) : recent(folders)),
    [playlist, folders, playlists]
  );
  const covers = useMemo(() => {
    if (!items || !entries.length) return new Map<string, LibraryEntry>();
    const keys = new Set(entries.map((e) => e.id));
    const index = new Map<string, LibraryEntry>();
    for (const item of items) {
      if (
        item.playlistId &&
        keys.has(item.playlistId) &&
        !index.has(item.playlistId)
      ) {
        index.set(item.playlistId, item);
        if (index.size === keys.size) break;
      }
    }
    return index;
  }, [entries, items]);

  const Icon = playlist ? ListMusic : Folder;
  const page = playlist ? 'playlists' : 'folders';
  const label = t(
    playlist ? 'library.playlistManager.title' : 'workspace.folders'
  );
  const manage = t(
    playlist
      ? 'library.page.actions.managePlaylists'
      : 'library.page.actions.manageFolders'
  );
  const create = t(
    playlist
      ? 'workspace.createPlaylist'
      : 'library.folderManager.createSection.title'
  );
  const selected =
    active &&
    (section === page ||
      (section === 'media' && Boolean(activeId) && activeId !== 'all'));
  const visit = (target: Destination) => {
    setFlyout(false);
    open(target);
  };
  const createButton = (
    <button
      type="button"
      className={collapsed ? 'k-button primary' : 'rail-add'}
      title={create}
      aria-label={create}
      onClick={() => visit({ type: playlist ? 'newPlaylist' : 'newFolder' })}
    >
      <Plus aria-hidden="true" />
      {collapsed && create}
    </button>
  );
  const links = entries.map((entry) => (
    <button
      key={entry.id}
      type="button"
      className="rail-item"
      onClick={() => visit({ type: kind, id: entry.id })}
      aria-current={
        active && section === 'media' && activeId === entry.id
          ? 'page'
          : undefined
      }
      aria-label={entry.name}
      title={entry.name}
    >
      {playlist ? (
        <CollectionCover entry={covers.get(entry.id)} />
      ) : (
        <Folder aria-hidden="true" />
      )}
      <span className="min-w-0 flex-1 truncate text-start">
        {entry.name}
        {collapsed && 'itemIds' in entry && (
          <small className="block">
            {entry.itemIds.length} {t('manager.media').toLowerCase()}
          </small>
        )}
      </span>
      {collapsed && <ChevronRight size={17} aria-hidden="true" />}
    </button>
  ));
  return (
    <section className={cn('rail-section', page)} aria-label={label}>
      {!collapsed ? (
        <>
          <div className="rail-heading">
            <button
              type="button"
              onClick={() => visit({ type: page })}
              aria-label={manage}
              title={manage}
              aria-current={active && section === page ? 'page' : undefined}
            >
              {label}
            </button>
            {createButton}
          </div>
          {links.length ? (
            links
          ) : (
            <button
              type="button"
              className="rail-new"
              onClick={() =>
                visit({ type: playlist ? 'newPlaylist' : 'newFolder' })
              }
            >
              {create}
            </button>
          )}
        </>
      ) : (
        <Dialog.Root open={flyout} onOpenChange={setFlyout}>
          <Dialog.Trigger
            className="rail-action"
            aria-current={selected ? 'page' : undefined}
            title={label}
            aria-label={label}
            onClick={(event) =>
              setCenter(event.currentTarget.getBoundingClientRect().top)
            }
          >
            <Icon aria-hidden="true" />
          </Dialog.Trigger>
          <Dialog.Portal>
            <Dialog.Overlay className="k-shade subtle" />
            <Dialog.Content
              className="k-panel rail-popover"
              aria-describedby={undefined}
              style={{
                top:
                  'clamp(12px, ' +
                  (center - 108) +
                  'px, max(12px, 100dvh - 372px))'
              }}
            >
              <div className="k-line">
                <Dialog.Title className="k-subtitle">{label}</Dialog.Title>
                <Dialog.Close
                  className="k-icon"
                  aria-label={t('common.actions.close')}
                >
                  <X />
                </Dialog.Close>
              </div>
              {links}
              {createButton}
              <button
                type="button"
                className="k-button quiet"
                onClick={() => visit({ type: page })}
              >
                <SlidersHorizontal />
                {manage}
              </button>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      )}
    </section>
  );
}

export function SidebarNav({
  activeView,
  onNavigate,
  collapsed,
  separator,
  onToggle
}: Props) {
  const { t } = useTranslation();
  const { section, activePlaylistId, activeFolderId, onlyFavorites, go } =
    useLibraryNavigation();
  const running = useConversionStore(
    (s) =>
      s.jobs.filter(
        (job) => job.status === 'running' || job.status === 'queued'
      ).length
  );
  const open = (target: Destination) => {
    go(target);
    onNavigate('library');
  };
  const library = activeView === 'library';
  const media = library && (section === 'media' || section === 'listening');
  const toggleLabel = t(collapsed ? 'workspace.expand' : 'workspace.collapse');
  const Toggle = collapsed ? PanelLeftOpen : PanelLeftClose;
  return (
    <aside className="kava-rail" data-collapsed={collapsed}>
      <div className="rail-brand">
        <span className="rail-logo">
          <img
            src={collapsed ? kavaLeaf : kavaLogo}
            alt={t('appShell.brand.name')}
            draggable={false}
          />
        </span>
        <button
          type="button"
          className="rail-toggle"
          onClick={onToggle}
          aria-expanded={!collapsed}
          aria-controls="main-navigation"
          aria-label={toggleLabel}
          title={toggleLabel + ' (Ctrl+B)'}
          aria-keyshortcuts="Control+b"
        >
          <Toggle aria-hidden="true" />
        </button>
      </div>
      <nav id="main-navigation" aria-label={t('workspace.navigation')}>
        <div className="rail-scroll">
          <NavLink
            icon={GlobalSearch}
            collapsed={collapsed}
            current={false}
            label={t('manager.searchShort') + ' · Ctrl + K'}
            onClick={() => showDesk('Rechercher')}
          />
          <NavLink
            collapsed={collapsed}
            icon={Download}
            label={t('appShell.nav.downloads.label')}
            current={activeView === 'downloads'}
            onClick={() => onNavigate('downloads')}
          />
          <NavLink
            collapsed={collapsed}
            icon={Library}
            label={t('appShell.nav.library.label')}
            current={
              media &&
              !onlyFavorites &&
              !activePlaylistId &&
              ['all', '__none'].includes(activeFolderId)
            }
            onClick={() => open({ type: 'media' })}
          />
          <NavLink
            collapsed={collapsed}
            icon={Heart}
            label={t('manager.favorites')}
            current={media && onlyFavorites}
            onClick={() => open({ type: 'favorites' })}
          />
          <NavLink
            collapsed={collapsed}
            icon={Repeat2}
            label={t('manager.conversions')}
            count={running}
            current={library && section === 'conversions'}
            onClick={() => open({ type: 'conversions' })}
          />
          <Collections
            kind="playlist"
            collapsed={collapsed}
            active={library}
            open={open}
          />
          <Collections
            kind="folder"
            collapsed={collapsed}
            active={library}
            open={open}
          />
        </div>
        {!collapsed && <div className="rail-botanical" aria-hidden="true" />}
        <div className="rail-settings">
          <NavLink
            collapsed={collapsed}
            icon={Settings}
            label={t('appShell.nav.settings.label')}
            current={activeView === 'settings'}
            onClick={() => onNavigate('settings')}
          />
        </div>
      </nav>
      {separator}
    </aside>
  );
}
