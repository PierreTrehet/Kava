import { useTranslation } from 'react-i18next';
import { useEffect, useMemo, useState } from 'react';
import {
  History,
  Search,
  Disc3,
  SlidersHorizontal,
  ListMusic,
  FolderOpen,
  Archive,
  LibraryBig,
  type LucideIcon
} from 'lucide-react';
import { useLibraryNavigation } from '@/store/libraryNavigation';
import { useLibraryStore } from '@/store/libraryStore';
import { usePlaylistStore } from '@/store/playlistStore';
import { useOrganizer } from '@/store/organizerStore';
import {
  showDesk,
  useDesk,
  type DeskRequest,
  type DeskTab
} from '@/store/deskStore';
import { canPlay } from '@/lib/hybrid';
import { startMedia } from '@/store/videoStore';
import { messageOf } from '@/lib/onlineMedia';
import type { AppView } from '@/types/app';
import type { DeskTools } from './deskActions';
import DownloadDialog from '../Downloads/DownloadDialog';
import { ManageTitles } from './ManageTitles';
import { ResumeDesk, SearchDesk } from './ResumeDesk';
import { CreatorDesk, SelectionDesk } from './SelectionDesk';
import { ListDesk } from './ListDesk';
import { FileDesk } from './FileDesk';
import { BackupDesk } from './BackupDesk';
import { deskLabels } from './LibraryTools';
import './desk.css';

const links: [DeskTab, LucideIcon][] = [
  ['Reprendre', History],
  ['Rechercher', Search],
  ['Artistes et albums', Disc3],
  ['Mes sélections', SlidersHorizontal],
  ['Playlists', ListMusic],
  ['Mes fichiers', FolderOpen],
  ['Sauvegardes', Archive]
];
const panels = {
  Reprendre: ResumeDesk,
  Rechercher: SearchDesk,
  'Artistes et albums': CreatorDesk,
  'Mes sélections': SelectionDesk,
  Playlists: ListDesk,
  'Mes fichiers': FileDesk,
  Sauvegardes: BackupDesk
} satisfies Record<DeskTab, React.ComponentType<{ tools: DeskTools }>>;

export default function LibraryDesk({
  request,
  navigate
}: {
  request: DeskRequest;
  navigate: (view: AppView) => void;
}) {
  const { t } = useTranslation();
  const { tab } = request;
  const [selection, setSelection] = useState<string[]>([]);
  const items = useLibraryStore((s) => s.items);
  const ready = useLibraryStore((s) => s.hydrated);
  const lists = usePlaylistStore((s) => s.playlists);
  const [error, setError] = useState('');
  const index = useMemo(() => new Map(items.map((e) => [e.id, e])), [items]);
  const Panel = panels[tab];
  const close = () => useDesk.getState().show();
  const transfers = (detail: { url?: string; id?: string }) => {
    close();
    navigate('downloads');
    window.dispatchEvent(new CustomEvent('kava:selection', { detail }));
  };
  const tools: DeskTools = {
    items,
    index,
    lists,
    request,
    close,
    play: (rows, at) => {
      const allowed = rows.filter(canPlay);
      if (!allowed.length) return;
      close();
      void startMedia(
        allowed[0],
        allowed.map((e) => e.id),
        at
      );
    },
    go: (to) => {
      close();
      useLibraryNavigation.getState().go(to);
      navigate('library');
    },
    reveal: (id) => {
      const nav = useLibraryNavigation.getState();
      close();
      nav.go({ type: 'media' });
      nav.revealTrack(id);
      navigate('library');
    },
    manage: setSelection,
    transfer: (id) => transfers({ id }),
    analyze: (url) => transfers({ url })
  };
  useEffect(() => {
    void Promise.all([
      useOrganizer.getState().refresh(),
      usePlaylistStore.getState().hydrate()
    ]).catch((e) => setError(messageOf(e)));
  }, []);
  return (
    <DownloadDialog
      title={t('desk.myLibrary')}
      icon={LibraryBig}
      description={t('desk.librarySize', {
        items: items.length,
        lists: lists.length
      })}
      onClose={close}
    >
      <div className="desk-body">
        <nav aria-label={t('desk.organizeLibrary')}>
          {links.map(([label, Icon]) => (
            <button
              className="desk-tab"
              key={label}
              onClick={() => showDesk(label)}
              type="button"
              aria-current={label === tab ? 'page' : undefined}
            >
              <Icon size={17} aria-hidden />
              {t(deskLabels[label])}
            </button>
          ))}
        </nav>
        <div className="desk-content" key={tab}>
          {error && (
            <p role="alert" className="tools-error">
              {error}
            </p>
          )}
          {ready ? (
            <Panel
              tools={tools}
              key={[
                request.mode,
                request.id,
                request.query,
                request.queue
              ].join(':')}
            />
          ) : (
            <p role="status">{t('desk.opening')}</p>
          )}
        </div>
      </div>
      {!!selection.length && (
        <ManageTitles ids={selection} close={() => setSelection([])} />
      )}
    </DownloadDialog>
  );
}
