import { Select } from '@/components/ui/Select';
import { PanelContent } from '@/components/dialogs/PanelContent';
import * as Dialog from '@radix-ui/react-dialog';
import { useMemo, useState, type ReactNode } from 'react';
import {
  Check,
  ChevronRight,
  Copy,
  Folder,
  FolderCog,
  Globe,
  Heart,
  History,
  ListMusic,
  Music,
  RotateCcw,
  SlidersHorizontal,
  X
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useFolderStore } from '@/store/folderStore';
import { usePlaylistStore } from '@/store/playlistStore';
import { useLibraryNavigation } from '@/store/libraryNavigation';
import { sourceText } from '@/components/icons/SourceLabel';
import { SourceIcon } from '@/components/icons/SourceIcon';
import { sourceOf } from '@/lib/sourceLabels';
import type { LibraryEntry } from '@/store/libraryStore';
import { libraryResults, similarTitles } from './libraryView';

export type Filters = {
  activeFolderId: string;
  activePlaylistId: string | null;
  onlyFavorites: boolean;
  onlySimilar: boolean;
  onlyStarted: boolean;
  source: string;
  format: string;
};
export const initialFilters: Filters = {
  activeFolderId: 'all',
  activePlaylistId: null,
  onlyFavorites: false,
  onlySimilar: false,
  onlyStarted: false,
  source: 'all',
  format: 'all'
};

import { formatOf } from '@/lib/curation';
export function byCollection(items: LibraryEntry[], filters: Filters) {
  const {
    activeFolderId: folder,
    activePlaylistId: playlist,
    format,
    source
  } = filters;
  if (!playlist && folder === 'all' && format === 'all' && source === 'all')
    return items;
  const memberIds = playlist
    ? new Set(
        usePlaylistStore.getState().playlists.find((p) => p.id === playlist)
          ?.itemIds
      )
    : null;
  return items.filter(
    (entry) =>
      (!playlist ||
        entry.playlistId === playlist ||
        memberIds?.has(entry.id)) &&
      (folder === 'all' ||
        (folder === '__none' ? !entry.folderId : entry.folderId === folder)) &&
      (format === 'all' || formatOf(entry) === format) &&
      (source === 'all' || sourceOf(entry) === source)
  );
}

function Field({
  label,
  icon,
  value,
  onChange,
  children
}: {
  label: string;
  icon: ReactNode;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <label className="grid gap-2 font-bold">
      {label}
      <span className="k-field">
        {icon}
        <Select
          aria-label={label}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        >
          {children}
        </Select>
      </span>
    </label>
  );
}

export function LibraryFilters({
  value,
  items,
  base,
  search,
  started,
  favorites,
  onClose,
  onSave,
  onApply
}: {
  value: Filters;
  items: LibraryEntry[];
  base: LibraryEntry[];
  search: string;
  started: Map<string, number>;
  favorites: Set<string>;
  onClose: () => void;
  onSave?: (filters: Filters) => void;
  onApply: (filters: Filters) => void;
}) {
  const { t, i18n } = useTranslation();
  const go = useLibraryNavigation((s) => s.go);
  const playlists = usePlaylistStore((s) => s.playlists);
  const folders = useFolderStore((s) => s.folders);
  const [draft, setDraft] = useState(value);
  const change = (patch: Partial<Filters>) =>
    setDraft((previous) => ({ ...previous, ...patch }));
  const formats = useMemo(
    () => Array.from(new Set(items.map(formatOf))).sort(),
    [items]
  );
  const sources = useMemo(
    () => Array.from(new Set(items.map(sourceOf))).sort(),
    [items]
  );
  // A phone name is a temporary source and must not become a saved local rule.
  const localSource =
    draft.source === 'all' ||
    items.some((item) => !item.phoneStream && sourceOf(item) === draft.source);
  const count = useMemo(() => {
    let subset = byCollection(base, draft);
    if (draft.onlyStarted)
      subset = subset.filter((entry) => started.has(entry.id));
    return libraryResults(
      subset,
      search,
      draft.onlyFavorites ? favorites : null,
      draft.onlySimilar ? similarTitles(items) : null,
      'recent',
      new Intl.Collator(i18n.language),
      true
    ).length;
  }, [base, draft, items, started, favorites, search, i18n.language]);
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="k-shade subtle" />
        <PanelContent
          className="k-panel drawer library-filters"
          aria-describedby={undefined}
        >
          <header className="k-separator">
            <Dialog.Title className="k-subtitle">
              {t('manager.filters')}
            </Dialog.Title>
            <Dialog.Close
              className="k-icon"
              aria-label={t('common.actions.close')}
            >
              <X />
            </Dialog.Close>
          </header>
          <div className="k-scroll">
            <Field
              label={t('library.page.labels.playlist')}
              icon={<ListMusic />}
              value={draft.activePlaylistId ?? ''}
              onChange={(id) => change({ activePlaylistId: id || null })}
            >
              <option value="">{t('library.filters.playlist.all')}</option>
              {playlists.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </Field>
            <Field
              label={t('library.page.labels.folder')}
              icon={<Folder />}
              value={draft.activeFolderId}
              onChange={(id) => change({ activeFolderId: id })}
            >
              <option value="all">{t('library.filters.folder.all')}</option>
              <option value="__none">{t('library.filters.folder.none')}</option>
              {folders.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </Field>
            <Field
              label={t('library.filters.formatPlaceholder')}
              icon={<Music />}
              value={draft.format}
              onChange={(format) => change({ format })}
            >
              <option value="all">{t('library.list.filters.formatAll')}</option>
              {formats.map((format) => (
                <option key={format} value={format}>
                  {format === 'en ligne'
                    ? t('desk.online')
                    : format.toUpperCase()}
                </option>
              ))}
            </Field>
            <Field
              label={t('manager.source')}
              icon={
                draft.source === 'all' ? (
                  <Globe />
                ) : (
                  <SourceIcon source={draft.source} fallback />
                )
              }
              value={draft.source}
              onChange={(source) => change({ source })}
            >
              <option value="all">{t('manager.allSources')}</option>
              {sources.map((source) => (
                <option key={source} value={source}>
                  {sourceText(source, t)}
                </option>
              ))}
            </Field>
            <div className="k-filter-switches">
              {(
                [
                  ['onlyFavorites', Heart, 'favorites'],
                  ['onlySimilar', Copy, 'similar'],
                  ['onlyStarted', History, 'continueWatching']
                ] as const
              ).map(([key, Icon, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={draft[key]}
                  className="k-line"
                  onClick={() => change({ [key]: !draft[key] })}
                >
                  <Icon />
                  <span className="flex-1 text-start">
                    {t('manager.' + label)}
                  </span>
                  {draft[key] ? <Check /> : <ChevronRight />}
                </button>
              ))}
            </div>
            <div className="k-wrap">
              <button
                className="k-button"
                onClick={() => {
                  onClose();
                  go({ type: 'playlists' });
                }}
              >
                <SlidersHorizontal />
                {t('library.page.actions.managePlaylists')}
              </button>
              <button
                className="k-button"
                onClick={() => {
                  onClose();
                  go({ type: 'folders' });
                }}
              >
                <FolderCog />
                {t('library.page.actions.manageFolders')}
              </button>
            </div>
          </div>
          <footer>
            {onSave && localSource && (
              <button
                className="k-button"
                type="button"
                onClick={() => onSave(draft)}
              >
                {t('desk.saveView')}
              </button>
            )}
            <button
              className="k-button soft"
              onClick={() => setDraft(initialFilters)}
            >
              <RotateCcw />
              {t('manager.clear')}
            </button>
            <button
              className="k-button primary flex-1"
              onClick={() => onApply(draft)}
            >
              <Check />
              {t('common.actions.apply')}{' '}
              <span aria-live="polite">({count})</span>
            </button>
          </footer>
        </PanelContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
