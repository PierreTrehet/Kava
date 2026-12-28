import { Select } from '@/components/ui/Select';
import * as Dialog from '@radix-ui/react-dialog';
import {
  ArrowLeftRight,
  CheckSquare,
  ChevronRight,
  Film,
  Folder,
  Globe2,
  ListMusic,
  Music,
  RotateCcw,
  Search,
  SearchX,
  Square,
  X
} from 'lucide-react';
import {
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react';
import { useTranslation } from 'react-i18next';
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso';
import { PanelContent } from '@/components/dialogs/PanelContent';
import { SourceIcon } from '@/components/icons/SourceIcon';
import { sourceText } from '@/components/icons/SourceLabel';
import { MediaArtwork } from '@/components/media/MediaArtwork';
import { matchesLibraryText } from '@/pages/Library/libraryView';
import { deriveMediaLabels } from '@/pages/Library/mediaDisplay';
import { sourceOf } from '@/lib/sourceLabels';
import { formatDuration, searchText } from '@/lib/mediaFormat';
import {
  clearFacets,
  filterMedia,
  indexMedia,
  NO_COLLECTION,
  pickerGroups,
  type MediaFacets,
  type MediaKind,
  type PickerContext
} from '@/lib/conversionPicker';
import { useFolderStore } from '@/store/folderStore';
import { usePlaylistNames, usePlaylistStore } from '@/store/playlistStore';
import type { LibraryEntry } from '@/store/libraryStore';
import './ConversionPicker.css';

function Facet({
  title,
  icon,
  all,
  value,
  options,
  counts,
  onChange
}: {
  title: string;
  icon: ReactNode;
  all: string;
  value: string;
  options: [string, string][];
  counts: Map<string, number>;
  onChange: (value: string) => void;
}) {
  return (
    <label className="k-field pick-filter" data-active={!!value}>
      {icon}
      <Select
        aria-label={title}
        value={value}
        title={options.find(([id]) => id === value)?.[1] || title}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">{all}</option>
        {options.map(([id, name]) => (
          <option
            value={id}
            key={id}
            data-count={counts.get(id) ?? 0}
            aria-label={name + ' · ' + (counts.get(id) ?? 0)}
            disabled={value !== id && !counts.has(id)}
          >
            {name}
          </option>
        ))}
      </Select>
    </label>
  );
}

const kinds = [
  ['all', 'library.filters.kind.all', null],
  ['audio', 'common.labels.audio', Music],
  ['video', 'common.labels.video', Film]
] as const;

export function PickFile({
  context,
  items,
  onClose,
  onConvert,
  onMultiple
}: {
  context?: PickerContext;
  items: LibraryEntry[];
  onClose: () => void;
  onConvert: (entry: LibraryEntry, context: PickerContext) => void;
  onMultiple?: (entries: LibraryEntry[]) => void;
}) {
  const { t, i18n } = useTranslation();
  const searchBox = useRef<HTMLInputElement>(null);
  const list = useRef<VirtuosoHandle>(null);
  const buttons = useRef(new Map<number, HTMLButtonElement>());
  const pendingFocus = useRef<string | null>(null);
  const [query, setQuery] = useState('');
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const chosen = useMemo(
    () => items.filter((item) => selection.has(item.id)),
    [items, selection]
  );
  const extract = !!context?.extract;
  const [type, setType] = useState<MediaKind>(
    extract ? 'video' : (context?.kind ?? 'all')
  );
  const [filters, setFilters] = useState<MediaFacets>(
    context?.filters ?? clearFacets
  );
  const search = useDeferredValue(query);
  const playlists = usePlaylistStore((s) => s.playlists);
  const names = usePlaylistNames();
  const rows = useMemo(
    () => indexMedia(items, sourceOf, playlists),
    [items, playlists]
  );
  const folders = useFolderStore((s) => s.folders);
  const groups = useMemo(() => {
    const playlistNames = new Map(playlists.map((p) => [p.id, p.name]));
    const folderNames = new Map(folders.map((f) => [f.id, f.name]));
    const locale = i18n.language;
    return {
      playlist: pickerGroups(
        rows,
        'playlist',
        (row) =>
          row.playlist === NO_COLLECTION
            ? t('workspace.noPlaylist')
            : playlistNames.get(row.playlist) ||
              row.item.playlistName ||
              t('library.filters.playlist.unknown'),
        locale
      ),
      folder: pickerGroups(
        rows,
        'folder',
        (row) =>
          row.folder === NO_COLLECTION
            ? t('library.filters.folder.none')
            : folderNames.get(row.folder) ||
              row.item.folderName ||
              t('library.filters.folder.unknown'),
        locale
      ),
      source: pickerGroups(
        rows,
        'source',
        (row) => sourceText(row.source, t),
        locale
      )
    };
  }, [folders, playlists, rows, i18n.language, t]);
  const { results, counts } = useMemo(() => {
    const tokens = searchText(search).split(/\s+/).filter(Boolean);
    return filterMedia(rows, type, filters, (item) => {
      const labels = tokens.length && names.get(item.id);
      if (!labels) return matchesLibraryText(item, tokens);
      const playlists = searchText(labels);
      return matchesLibraryText(
        item,
        tokens.filter((token) => !playlists.includes(token))
      );
    });
  }, [rows, type, filters, search, names]);
  const active = !!(
    query ||
    (!extract && type !== 'all') ||
    filters.playlist ||
    filters.folder ||
    filters.source
  );
  const change = (patch: Partial<MediaFacets>) =>
    setFilters((current) => ({ ...current, ...patch }));
  useEffect(() => {
    // Background rescans can remove the last title from a selected collection.
    setFilters((current) => {
      const missing = (Object.keys(groups) as (keyof MediaFacets)[]).filter(
        (key) =>
          current[key] && !groups[key].some(([id]) => id === current[key])
      );
      if (!missing.length) return current;
      const next = { ...current };
      for (const key of missing) next[key] = '';
      return next;
    });
  }, [groups]);
  useEffect(() => {
    pendingFocus.current = null;
    list.current?.scrollTo({ top: 0 });
  }, [type, filters, search]);
  function reset() {
    setQuery('');
    setType(extract ? 'video' : 'all');
    setFilters(clearFacets);
    searchBox.current?.focus();
  }
  // With a virtualized list the destination button may not exist until
  // after the scroll. Its ref finishes the handoff in that case.
  function focusResult(index: number) {
    if (search !== query || !results.length) return;
    if (index < 0) {
      searchBox.current?.focus();
      return;
    }
    const next = Math.min(index, results.length - 1);
    const button = buttons.current.get(next);
    pendingFocus.current = button ? null : results[next].item.id;
    list.current?.scrollIntoView({ index: next, behavior: 'auto' });
    button?.focus({ preventScroll: true });
  }

  function select(entry: LibraryEntry) {
    if (search !== query) return;
    if (onMultiple) {
      const next = new Set(selection);
      if (next.has(entry.id)) next.delete(entry.id);
      else next.add(entry.id);
      setSelection(next);
      return;
    }
    onClose();
    onConvert(entry, { kind: type, filters, extract });
  }

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="k-shade" />
        <PanelContent
          className="k-panel modal conversion-picker"
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            searchBox.current?.focus();
          }}
        >
          <header>
            <Dialog.Title className="k-subtitle">
              <ArrowLeftRight />
              {t(
                onMultiple
                  ? 'conversion.batch.convert'
                  : extract
                    ? 'conversion.tools.extract'
                    : 'workspace.newConversion'
              )}
            </Dialog.Title>
            <Dialog.Close
              className="k-icon"
              aria-label={t('common.actions.close')}
            >
              <X />
            </Dialog.Close>
          </header>
          <div className="pick-search">
            <div className="k-search">
              <Search />
              <input
                type="search"
                ref={searchBox}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label={t('manager.searchShort')}
                placeholder={t('library.list.search.placeholder')}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === 'ArrowDown' && !e.altKey && results.length) {
                    e.preventDefault();
                    focusResult(0);
                  }
                  if (e.key === 'Enter' && results.length === 1) {
                    e.preventDefault();
                    select(results[0].item);
                  }
                }}
              />
              {query && (
                <button
                  className="k-icon"
                  aria-label={t('workspace.clearSearch')}
                  onClick={() => {
                    setQuery('');
                    searchBox.current?.focus();
                  }}
                >
                  <X />
                </button>
              )}
            </div>
            <div
              className="pick-filters"
              role="group"
              aria-label={t('workspace.filters')}
            >
              <Facet
                title={t('library.page.labels.playlist')}
                icon={<ListMusic />}
                all={t('library.filters.playlist.all')}
                value={filters.playlist}
                options={groups.playlist}
                counts={counts.playlist}
                onChange={(playlist) => change({ playlist })}
              />
              <Facet
                title={t('library.page.labels.folder')}
                icon={<Folder />}
                all={t('library.filters.folder.all')}
                value={filters.folder}
                options={groups.folder}
                counts={counts.folder}
                onChange={(folder) => change({ folder })}
              />
              <Facet
                title={t('manager.source')}
                icon={
                  filters.source ? (
                    <SourceIcon source={filters.source} fallback />
                  ) : (
                    <Globe2 />
                  )
                }
                all={t('manager.allSources')}
                value={filters.source}
                options={groups.source}
                counts={counts.source}
                onChange={(source) => change({ source })}
              />
            </div>
          </div>
          <div className="pick-tools">
            {extract ? (
              <span className="pick-videos">
                <Film />
                {t('common.labels.video')} <b>{counts.kind.video}</b>
              </span>
            ) : (
              <div
                className="k-tabs"
                role="group"
                aria-label={t('manager.media')}
              >
                {kinds.map(([key, label, Icon]) => (
                  <button
                    key={key}
                    aria-pressed={type === key}
                    aria-label={t(label)}
                    onClick={() => setType(key)}
                  >
                    {Icon && <Icon />}
                    {t(label)} <span>{counts.kind[key]}</span>
                  </button>
                ))}
              </div>
            )}
            <button
              className="k-button quiet"
              onClick={reset}
              disabled={!active}
            >
              <RotateCcw />
              {t('manager.clear')}
            </button>
          </div>
          <span aria-live="polite" aria-atomic="true" className="sr-only">
            {t('workspace.results')} {results.length}
          </span>
          {results.length ? (
            <Virtuoso
              ref={list}
              className="pick-results"
              style={{ height: Math.min(10, results.length) * 64 }}
              data={results}
              aria-busy={query !== search}
              computeItemKey={(_, row) => row.item.id}
              itemContent={(index, { item, source }) => {
                const { title, subtitle } = deriveMediaLabels(item);
                const provider = sourceText(source, t);
                const extension = item.path
                  .split(/[\\/]/)
                  .pop()
                  ?.split('.')
                  .pop()
                  ?.toUpperCase();
                return (
                  <button
                    className="k-pick-file"
                    aria-pressed={
                      onMultiple ? selection.has(item.id) : undefined
                    }
                    ref={(button) => {
                      if (!button) {
                        buttons.current.delete(index);
                        return;
                      }
                      buttons.current.set(index, button);
                      if (pendingFocus.current === item.id) {
                        pendingFocus.current = null;
                        button.focus({ preventScroll: true });
                      }
                    }}
                    onKeyDown={(event) => {
                      if (event.altKey || event.ctrlKey || event.metaKey)
                        return;
                      const target = {
                        ArrowDown: index + 1,
                        ArrowUp: index - 1,
                        Home: 0,
                        End: results.length - 1
                      }[event.key];
                      if (typeof target !== 'number') return;
                      event.preventDefault();
                      focusResult(target);
                    }}
                    onClick={() => select(item)}
                    title={item.path}
                  >
                    <span className="pick-image">
                      <span className="convert-cover" data-kind={item.kind}>
                        <MediaArtwork
                          source={item.artworkPath}
                          mediaPath={item.path}
                          revision={item.sizeBytes}
                          title={title}
                          kind={item.kind}
                        />
                      </span>
                    </span>
                    <span className="pick-name">
                      <strong className="truncate" dir="auto">
                        {title}
                      </strong>
                      <small className="truncate k-muted" dir="auto">
                        {[subtitle, names.get(item.id) || item.playlistName]
                          .filter(Boolean)
                          .join(' · ')}
                      </small>
                    </span>
                    <span className="pick-provider" title={provider}>
                      <SourceIcon source={source} fallback />
                      <bdi className="truncate">{provider}</bdi>
                    </span>
                    <span className="pick-format truncate" dir="ltr">
                      {extension}
                    </span>
                    <span className="pick-duration" dir="ltr">
                      {formatDuration(item.durationSec)}
                    </span>
                    {onMultiple ? (
                      selection.has(item.id) ? (
                        <CheckSquare className="pick-next" />
                      ) : (
                        <Square className="pick-next" />
                      )
                    ) : (
                      <ChevronRight className="pick-next" />
                    )}
                  </button>
                );
              }}
            />
          ) : (
            <div className="k-empty pick-empty">
              <SearchX />
              <strong className="k-minor">{t('manager.noResult')}</strong>
            </div>
          )}
          {onMultiple && (
            <footer>
              <span className="sr-only" role="status" aria-atomic="true">
                {t('downloads.playlist.modal.selectionCount', {
                  selected: chosen.length,
                  total: items.length
                })}
              </span>
              <button
                className="k-button quiet"
                disabled={!results.length || query !== search}
                onClick={() =>
                  setSelection(
                    new Set([
                      ...selection,
                      ...results.map(({ item }) => item.id)
                    ])
                  )
                }
              >
                {t('common.actions.selectAll')}
              </button>
              {chosen.length > 0 && (
                <button
                  className="k-button quiet"
                  onClick={() => setSelection(new Set())}
                >
                  {t('common.actions.deselectAll')}
                </button>
              )}
              <button
                className="k-button primary"
                disabled={!chosen.length}
                onClick={() => {
                  onClose();
                  onMultiple(chosen);
                }}
              >
                {t('conversion.batch.title')} ({chosen.length})
              </button>
            </footer>
          )}
        </PanelContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
