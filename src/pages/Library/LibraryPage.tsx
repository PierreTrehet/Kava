import { useDesk, showDesk } from '@/store/deskStore';
import { LibraryBig, Monitor, MonitorSmartphone } from 'lucide-react';
import { usePhoneStreams } from '@/store/phoneStreams';
import { locationItems, type LocationFilter } from '@/components/nearby/model';
import { FilePenLine, Smartphone, ListPlus as AddToLists } from 'lucide-react';
import { ManageTitles } from './ManageTitles';
import { openNearby } from '@/components/nearby/open';
import { canPlay } from '@/lib/hybrid';
import { Select } from '@/components/ui/Select';
import { useDownloadPaths } from '@/store/preferencesStore';
import { useShallow } from 'zustand/react/shallow';
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent
} from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/cn';
import { NowPlayingPanel } from '@/components/player/NowPlayingPanel';
import { LibraryList, ResumeShelf } from './LibraryList';
import {
  LibraryFilters,
  byCollection,
  initialFilters,
  type Filters
} from './LibraryFilters';
import {
  CollectionBrowser,
  CollectionHeader,
  usePlaylistBrowse,
  type CollectionEditor
} from './CollectionBrowser';
import { playlistQueue } from '@/lib/playlistIndex';
import { formatBytes, formatTotalDuration } from '@/lib/mediaFormat';
import {
  LIBRARY_SORTS,
  libraryResults,
  readDisplaySetting,
  saveDisplaySetting,
  similarTitles,
  type LibrarySort
} from './libraryView';
import { RemoveMediaDialog } from './RemoveMediaDialog';
import { PlaylistManagerDialog } from './PlaylistManagerDialog';
import { PlaylistAssociationDialog } from '@/components/associations/PlaylistAssociationDialog';
import { FolderAssociationDialog } from '@/components/associations/FolderAssociationDialog';
import { FolderManagerDialog } from '@/components/associations/FolderManagerDialog';
import { ConversionEditor } from '@/components/conversion/ConversionEditor';
import { ConversionsPage } from '@/components/conversion/ConversionsPage';
import { openBatch } from '@/components/conversion/batch';
import type { PickerContext } from '@/lib/conversionPicker';
import {
  useLibraryStore,
  type LibraryEntry,
  type LibrarySelection
} from '@/store/libraryStore';
import { useLibraryNavigation } from '@/store/libraryNavigation';
import { useFavoriteStore } from '@/store/favoriteStore';
import { usePlayerStore } from '@/store/playerStore';
import { usePlaylistStore } from '@/store/playlistStore';
import { useFolderStore } from '@/store/folderStore';
import { useConversionStore } from '@/store/conversionStore';
import {
  openPath,
  createLibraryFolder,
  deleteLibraryFolder,
  setDownloadFolder,
  updateLibraryFolder,
  type LibraryFolder,
  type DownloadJob
} from '@/lib/ipc';
import { pauseMedia, startMedia } from '@/store/videoStore';
import { usePlaybackPositions } from '@/store/playbackPositions';
import {
  FolderPlus,
  ListMusic,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
  Heart,
  List,
  X,
  SlidersHorizontal,
  CheckSquare,
  LayoutGrid,
  Rows3,
  ListPlus,
  ListStart,
  FolderOpen,
  ArrowLeftRight,
  Link,
  Download,
  ArrowDownWideNarrow,
  ChevronDown,
  ListChecks,
  Library,
  Play
} from 'lucide-react';
import { librarySource } from '@/lib/sourceLabels';
import { useQueueStore } from '@/store/queueStore';
import './library.css';

const libraryViews = [
  { mode: 'listView', Icon: List },
  { mode: 'compact', Icon: Rows3 },
  { mode: 'grid', Icon: LayoutGrid }
] as const;
type LibraryView = (typeof libraryViews)[number]['mode'];

// Only inspect mounted rows on explicit view changes, never on scroll.
function visibleAnchor(viewport: HTMLElement | null) {
  if (!viewport) return;
  if (!viewport.querySelector('[data-virtuoso-scroller]')?.scrollTop) return;
  const box = viewport.getBoundingClientRect();
  let first: string | undefined;
  for (const card of viewport.querySelectorAll<HTMLElement>(
    '[data-media-id]'
  )) {
    const rect = card.getBoundingClientRect();
    if (rect.bottom <= box.top + 1 || rect.top >= box.bottom - 1) continue;
    if (card.getAttribute('aria-current') === 'true')
      return card.dataset.mediaId;
    first ??= card.dataset.mediaId;
  }
  return first;
}

function useLibraryLayout() {
  const viewportRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<{ mode: LibraryView; anchor?: string }>(
    () => {
      const saved = readDisplaySetting('layout');
      const mode = libraryViews.find((v) => v.mode === saved)?.mode;
      if (mode) return { mode };
      if (
        readDisplaySetting('grid') !== 'false' &&
        readDisplaySetting('compact') !== 'true'
      )
        return { mode: 'grid' };
      return {
        mode: readDisplaySetting('compact') === 'true' ? 'compact' : 'listView'
      };
    }
  );
  const changeLayout = (mode: LibraryView) => {
    if (layout.mode === mode) return;
    const anchor = visibleAnchor(viewportRef.current);
    saveDisplaySetting('layout', mode);
    setLayout({ mode, anchor });
  };
  const resetScroll = useCallback(() => {
    setLayout((previous) =>
      previous.anchor ? { mode: previous.mode } : previous
    );
    viewportRef.current
      ?.querySelector('[data-virtuoso-scroller]')
      ?.scrollTo({ top: 0 });
  }, []);
  return { layout, changeLayout, viewportRef, resetScroll };
}

const mergeEntryWithJob = (
  entry: LibraryEntry,
  job: DownloadJob
): LibraryEntry => {
  const mergedWebpage =
    entry.webpageUrl ?? job.webpage_url ?? job.url ?? undefined;
  const mergedLicense = entry.licenseLabel ?? job.license_label ?? undefined;
  const mergedDuration = entry.durationSec ?? job.duration_sec ?? undefined;
  const mergedSize = entry.sizeBytes ?? job.size_bytes ?? undefined;
  const mergedArtwork = entry.artworkPath ?? job.thumb_url ?? undefined;
  const { source: mergedSource, sourceLabel: mergedSourceLabel } =
    librarySource(
      entry.source !== 'unknown' ? entry.source : job.source,
      mergedWebpage,
      entry.sourceLabel
    );

  const unchanged =
    mergedSource === entry.source &&
    mergedWebpage === entry.webpageUrl &&
    mergedLicense === entry.licenseLabel &&
    mergedDuration === entry.durationSec &&
    mergedSize === entry.sizeBytes &&
    mergedArtwork === entry.artworkPath &&
    mergedSourceLabel === entry.sourceLabel;

  if (unchanged) {
    return entry;
  }

  return {
    ...entry,
    source: mergedSource,
    webpageUrl: mergedWebpage,
    licenseLabel: mergedLicense,
    durationSec: mergedDuration,
    sizeBytes: mergedSize,
    artworkPath: mergedArtwork,
    sourceLabel: mergedSourceLabel
  };
};

type LibraryPageProps = {
  onPrimarySelectionChange: (selection: LibrarySelection | null) => void;
  onOpenQueue: () => void;
  onDownloads: () => void;
  onMiniPlayer: () => void;
};

export function LibraryPage({
  onOpenQueue,
  onPrimarySelectionChange,
  onDownloads,
  onMiniPlayer
}: LibraryPageProps) {
  const {
    section,
    creator,
    activePlaylistId,
    activeFolderId,
    onlyFavorites,
    filter,
    go,
    closeCreator,
    reveal,
    revealTrack,
    revision
  } = useLibraryNavigation();
  const [editor, setEditor] = useState<CollectionEditor | null>(null);
  const closeEditor = () => {
    setEditor(null);
    closeCreator();
  };
  const { t, i18n } = useTranslation();
  const {
    items,
    loading,
    backgroundRefreshing,
    needsRescan,
    error,
    rescanInBackground,
    clearFolder: clearFolderAssociations
  } = useLibraryStore(
    useShallow((state) => ({
      items: state.items,
      loading: state.loading,
      backgroundRefreshing: state.backgroundRefreshing,
      needsRescan: state.needsRescan,
      error: state.error,
      applySnapshot: state.applySnapshot,
      rescanInBackground: state.rescanInBackground,
      clearFolder: state.clearFolder
    }))
  );

  const playlists = usePlaylistStore((s) => s.playlists);
  const editPlaylist = usePlaylistStore((s) => s.edit);
  const assignPlaylist = usePlaylistStore((s) => s.assign);

  const {
    folders,
    upsert: upsertFolder,
    remove: removeFolder
  } = useFolderStore(
    useShallow((state) => ({
      folders: state.folders,
      upsert: state.upsert,
      remove: state.remove
    }))
  );

  const refreshConversions = useConversionStore((state) => state.refresh);
  const queueJobs = useQueueStore((state) => state.completed);
  const defaultPaths = useDownloadPaths();
  const setLibraryItems = useLibraryStore((state) => state.setItems);

  const currentId = usePlayerStore((s) => s.currentId);
  const status = usePlayerStore((s) => s.status);

  const [search, setSearch] = useState('');
  const searchField = useRef<HTMLInputElement>(null);
  const collectionSearch = useRef<HTMLInputElement>(null);
  const playlistBrowser = usePlaylistBrowse();
  const favorites = useFavoriteStore((s) => s.ids);
  const toggleFavorite = useFavoriteStore((s) => s.toggle);
  const [confirmRemoval, setConfirmRemoval] = useState<LibraryEntry[]>([]);
  const { layout, changeLayout, viewportRef, resetScroll } = useLibraryLayout();
  const [extra, setExtra] = useState(initialFilters);
  const filters = useMemo(
    () => ({ ...extra, onlyFavorites, activePlaylistId, activeFolderId }),
    [extra, onlyFavorites, activePlaylistId, activeFolderId]
  );
  const { onlySimilar, onlyStarted, source, format } = filters;
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [manage, setManage] = useState<{
    ids: string[];
    initial?: 'Playlists' | 'Fiche' | 'Relier';
  }>();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [primarySelectedId, setPrimarySelectedId] = useState<string | null>(
    null
  );
  const [choosing, setChoosing] = useState(false);
  const [kindFilter, setKindFilter] = useState<'all' | 'audio' | 'video'>(
    'all'
  );
  const { connected, items: phoneItems } = usePhoneStreams();
  const [place, setPlace] = useState<LocationFilter>('all');
  const showLocations =
    connected &&
    !activePlaylistId &&
    activeFolderId === 'all' &&
    !onlyFavorites;
  const location = showLocations ? place : 'all';
  useEffect(() => {
    if (!showLocations) setPlace('all');
  }, [showLocations]);
  const locatedItems = useMemo(
    () => locationItems(items, phoneItems, location, showLocations),
    [items, phoneItems, location, showLocations]
  );
  const applyFilters = (next: Filters) => {
    filter({
      onlyFavorites: next.onlyFavorites,
      activeFolderId: next.activeFolderId,
      activePlaylistId: next.activePlaylistId
    });
    setExtra(next);
    setFiltersOpen(false);
  };
  const resetFilters = () => {
    setPlace('all');
    setSearch('');
    setKindFilter('all');
    applyFilters(initialFilters);
  };
  const lastRevision = useRef(revision);
  useEffect(() => {
    if (lastRevision.current === revision) return;
    lastRevision.current = revision;
    setSearch('');
    setExtra(initialFilters);
    setKindFilter('all');
    setChoosing(false);
    setSelectedIds([]);
    setPrimarySelectedId(null);
  }, [revision]);
  const positions = usePlaybackPositions((s) => s.records);
  const hidden = useDesk((s) => s.hidden);
  const completed = useDesk((s) => s.done);
  const conceal = useMemo(
    () => new Set([...hidden, ...completed]),
    [hidden, completed]
  );
  const watched = useMemo(
    () => new Map(positions.map((r) => [r.id, r.position / r.duration])),
    [positions]
  );
  const [order, setOrder] = useState<LibrarySort>(() => {
    const saved = readDisplaySetting('order');
    return LIBRARY_SORTS.find((sort) => sort === saved) ?? 'recent';
  });
  useEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      const field = collectionSearch.current ?? searchField.current;
      if (
        event.defaultPrevented ||
        !(event.ctrlKey || event.metaKey) ||
        event.key.toLowerCase() !== 'f' ||
        !field?.offsetParent ||
        field.closest('[inert]') ||
        document.querySelector('[role="dialog"]')
      )
        return;
      event.preventDefault();
      field.focus();
      field.select();
    };
    window.addEventListener('keydown', focusSearch);
    return () => window.removeEventListener('keydown', focusSearch);
  }, []);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    phoneId?: string;
  } | null>(null);
  const [playlistDialogSelection, setPlaylistDialogSelection] = useState<
    string[] | null
  >(null);
  const [folderDialogSelection, setFolderDialogSelection] = useState<
    string[] | null
  >(null);
  const [converting, setConverting] = useState<{
    entry: LibraryEntry;
    picker?: PickerContext;
  } | null>(null);
  const conversionReturn = useRef<'back' | 'listening' | 'conversions'>(
    'conversions'
  );
  useEffect(() => {
    if (section !== 'conversions') setConverting(null);
  }, [section]);
  useEffect(() => {
    if (!playlistDialogSelection) {
      return;
    }
    const existingIds = new Set(items.map((entry) => entry.id));
    const filtered = playlistDialogSelection.filter((id) =>
      existingIds.has(id)
    );
    if (filtered.length === 0) {
      setPlaylistDialogSelection(null);
    } else if (filtered.length !== playlistDialogSelection.length) {
      setPlaylistDialogSelection(filtered);
    }
  }, [items, playlistDialogSelection]);

  useEffect(() => {
    if (!folderDialogSelection) {
      return;
    }
    const existingIds = new Set(items.map((entry) => entry.id));
    const filtered = folderDialogSelection.filter((id) => existingIds.has(id));
    if (filtered.length === 0) {
      setFolderDialogSelection(null);
    } else if (filtered.length !== folderDialogSelection.length) {
      setFolderDialogSelection(filtered);
    }
  }, [items, folderDialogSelection]);

  const isPlaying = status === 'playing';

  useEffect(() => {
    if (!items.length || !queueJobs?.length) return;
    const queueLookup = new Map(queueJobs.map((job) => [job.id, job]));
    const merged = items.map((entry) => {
      const job = queueLookup.get(entry.id);
      return job ? mergeEntryWithJob(entry, job) : entry;
    });
    if (merged.some((entry, i) => entry !== items[i])) setLibraryItems(merged);
  }, [items, queueJobs, setLibraryItems]);

  const collectionPlaylist = playlists.find(
    (list) => list.id === activePlaylistId
  );
  const collectionFolder = folders.find(
    (folder) => folder.id === activeFolderId
  );
  useEffect(() => {
    if (activePlaylistId && !collectionPlaylist)
      filter({ activePlaylistId: null });
    if (
      activeFolderId !== 'all' &&
      activeFolderId !== '__none' &&
      !collectionFolder
    )
      filter({ activeFolderId: 'all' });
  }, [
    activePlaylistId,
    collectionPlaylist,
    activeFolderId,
    collectionFolder,
    filter
  ]);
  useEffect(() => {
    void refreshConversions().catch((error) =>
      console.error('library: unable to refresh conversions', error)
    );
  }, [refreshConversions]);
  const deferredSearch = useDeferredValue(search);
  // A new result set starts at its first entry. Hiding the library or switching
  // layout within the same results should keep the prior scroll position.
  useLayoutEffect(resetScroll, [
    resetScroll,
    filters,
    kindFilter,
    location,
    order,
    deferredSearch
  ]);
  const byKind = useMemo(
    () =>
      kindFilter === 'all'
        ? locatedItems
        : locatedItems.filter((entry) => entry.kind === kindFilter),
    [locatedItems, kindFilter]
  );
  const filteredByKind = useMemo(
    () => byCollection(byKind, filters),
    [byKind, filters]
  );
  const favoriteFilter = onlyFavorites ? favorites : null;
  const collator = useMemo(
    () =>
      new Intl.Collator(i18n.language, { sensitivity: 'base', numeric: true }),
    [i18n.language]
  );
  const similar = useMemo(
    () => (onlySimilar ? similarTitles(locatedItems) : null),
    [locatedItems, onlySimilar]
  );
  const sortedItems = useMemo(
    () =>
      libraryResults(
        filteredByKind,
        deferredSearch,
        favoriteFilter,
        similar,
        order,
        collator
      ),
    [filteredByKind, deferredSearch, favoriteFilter, similar, order, collator]
  );
  // Bookmarks are already in last-played order. Never re-sort the full collection on a time tick.
  const sortedMap = useMemo(
    () => new Map(sortedItems.map((item) => [item.id, item])),
    [sortedItems]
  );
  const started = useMemo(
    () =>
      positions
        .filter((b) => !conceal.has(b.id))
        .map((position) => sortedMap.get(position.id))
        .filter((item): item is LibraryEntry => Boolean(item)),
    [positions, sortedMap, conceal]
  );
  const visibleItems = useMemo(() => {
    if (onlyStarted) return started;
    if (!collectionPlaylist || order !== 'recent') return sortedItems;
    const orderMap = new Map(
      collectionPlaylist.itemIds.map((id, i) => [id, i])
    );
    return sortedItems
      .slice()
      .sort(
        (a, b) =>
          (orderMap.get(a.id) ?? Infinity) - (orderMap.get(b.id) ?? Infinity)
      );
  }, [collectionPlaylist, onlyStarted, started, sortedItems, order]);
  const playlistCounts = useMemo(() => {
    if (!collectionPlaylist) return null;
    const counts = { all: 0, audio: 0, video: 0 };
    const members = new Set(collectionPlaylist.itemIds);
    for (const item of items)
      if (members.has(item.id) || item.playlistId === collectionPlaylist.id) {
        counts.all++;
        counts[item.kind]++;
      }
    return counts;
  }, [items, collectionPlaylist]);
  const language = i18n.language;
  const summary = useMemo(() => {
    let bytes = 0;
    let seconds = 0;
    for (const entry of visibleItems) {
      seconds += entry.durationSec || 0;
      bytes += entry.sizeBytes || 0;
    }
    return [
      seconds && formatTotalDuration(seconds, language),
      bytes && formatBytes(bytes, language)
    ]
      .filter(Boolean)
      .join(' · ');
  }, [visibleItems, language]);
  const advancedCount = [
    Boolean(activePlaylistId),
    activeFolderId !== 'all',
    format !== 'all',
    source !== 'all',
    onlySimilar,
    onlyStarted
  ].filter(Boolean).length;
  const filtered = Boolean(
    search ||
    advancedCount ||
    onlyFavorites ||
    kindFilter !== 'all' ||
    location !== 'all'
  );
  const currentCollection = collectionPlaylist ?? collectionFolder;
  const isGrid = layout.mode === 'grid';
  const showStarted =
    isGrid &&
    !onlyStarted &&
    !onlySimilar &&
    !search &&
    !currentCollection &&
    !onlyFavorites;
  useEffect(() => {
    if (!contextMenu) {
      return;
    }

    document.querySelector<HTMLButtonElement>('[role="menu"] button')?.focus();
    const handlePointer = () => setContextMenu(null);
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setContextMenu(null);
      }
    };

    document.addEventListener('click', handlePointer);
    document.addEventListener('keydown', handleEscape);

    return () => {
      document.removeEventListener('click', handlePointer);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [contextMenu]);

  const handleSelect = useCallback(
    (
      entry: LibraryEntry,
      event: ReactMouseEvent<HTMLElement>,
      additive = false
    ) => {
      if (event.button !== 0) {
        return;
      }
      if (entry.phoneStream) {
        if (!additive && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
          setPrimarySelectedId(entry.id);
          setSelectedIds([]);
        }
        return;
      }
      const isCtrlPressed = additive || event.metaKey || event.ctrlKey;
      const isShiftPressed = event.shiftKey;

      let nextSelected: string[] = [];
      if (isShiftPressed && primarySelectedId) {
        const anchorIndex = visibleItems.findIndex(
          (item) => item.id === primarySelectedId
        );
        const currentIndex = visibleItems.findIndex(
          (item) => item.id === entry.id
        );
        if (anchorIndex !== -1 && currentIndex !== -1) {
          const [start, end] =
            anchorIndex <= currentIndex
              ? [anchorIndex, currentIndex]
              : [currentIndex, anchorIndex];
          nextSelected = visibleItems
            .slice(start, end + 1)
            .filter((item) => !item.phoneStream)
            .map((item) => item.id);
        } else {
          nextSelected = [entry.id];
        }
      } else if (isCtrlPressed) {
        if (selectedIds.includes(entry.id)) {
          nextSelected = selectedIds.filter((id) => id !== entry.id);
        } else {
          nextSelected = [...selectedIds, entry.id];
        }
      } else {
        nextSelected = [entry.id];
      }

      nextSelected = Array.from(new Set(nextSelected));

      let nextPrimary: string | null = primarySelectedId;
      if (isShiftPressed) {
        nextPrimary = primarySelectedId ?? entry.id;
      } else if (isCtrlPressed) {
        if (selectedIds.includes(entry.id)) {
          if (nextSelected.length === 0) {
            nextPrimary = null;
          } else if (
            primarySelectedId === entry.id &&
            !nextSelected.includes(entry.id)
          ) {
            nextPrimary = nextSelected[nextSelected.length - 1] ?? null;
          }
        } else {
          nextPrimary = entry.id;
        }
      } else {
        nextPrimary = entry.id;
      }

      setSelectedIds(nextSelected);
      setPrimarySelectedId(nextPrimary);
      setContextMenu(null);
    },
    [primarySelectedId, selectedIds, visibleItems]
  );

  const handleContextMenu = useCallback(
    (entry: LibraryEntry, event: ReactMouseEvent<HTMLElement>) => {
      event.preventDefault();
      event.stopPropagation();
      if (
        'nativeEvent' in event &&
        typeof event.nativeEvent.stopImmediatePropagation === 'function'
      ) {
        event.nativeEvent.stopImmediatePropagation();
      }
      const alreadySelected =
        section === 'media' && selectedIds.includes(entry.id);
      if (!alreadySelected) {
        setSelectedIds(entry.phoneStream ? [] : [entry.id]);
        setPrimarySelectedId(entry.id);
      }
      setContextMenu({
        phoneId: entry.phoneStream ? entry.id : undefined,
        x: event.clientX || event.currentTarget.getBoundingClientRect().left,
        y: event.clientY || event.currentTarget.getBoundingClientRect().bottom
      });
    },
    [selectedIds, section]
  );

  const markSelection = useCallback((entry: LibraryEntry) => {
    setPrimarySelectedId(entry.id);
    setSelectedIds([]);
    setChoosing(false);
  }, []);

  const entriesById = useMemo(() => {
    return items.reduce<Record<string, LibraryEntry>>((acc, entry) => {
      acc[entry.id] = entry;
      return acc;
    }, {});
  }, [items]);

  const handlePlay = useCallback(
    (entry: LibraryEntry, resume = false) => {
      if (!canPlay(entry)) {
        toast.error(t('library.page.toasts.fileMissing'), {
          description: t('library.page.toasts.fileMissingDescription')
        });
        return;
      }

      markSelection(entry);
      const player = usePlayerStore.getState();
      const inPlaylist =
        section === 'media' &&
        collectionPlaylist &&
        collectionPlaylist.itemIds.includes(entry.id);
      // A filtered-out phone item is absent from the local index. It is not
      // evidence of a hand-built mixed queue. A new pick follows the results.
      const keepQueue =
        player.queue.includes(entry.id) &&
        (player.currentId === entry.id ||
          player.queueEdited ||
          (!player.queue.some((id) => id.startsWith('preview-phone-')) &&
            (!player.currentId ||
              player.queue.some(
                (id) => entriesById[id]?.kind !== entry.kind
              ))));
      const queue = inPlaylist
        ? playlistQueue(visibleItems)
        : keepQueue
          ? player.queue
          : visibleItems
              .filter((item) => item.kind === entry.kind && canPlay(item))
              .map((item) => item.id);
      if (inPlaylist && entry.id === player.currentId)
        player.replaceQueue(queue);
      const offset =
        resume || onlyStarted
          ? usePlaybackPositions
              .getState()
              .records.find((r) => r.id === entry.id)?.position
          : undefined;
      void startMedia(entry, queue, offset);
    },
    [
      collectionPlaylist,
      entriesById,
      markSelection,
      onlyStarted,
      section,
      t,
      visibleItems
    ]
  );

  const handlePause = pauseMedia;

  const playlistDialogEntries = useMemo(() => {
    if (!playlistDialogSelection) {
      return [];
    }
    return playlistDialogSelection
      .map((id) => entriesById[id])
      .filter((entry): entry is LibraryEntry => Boolean(entry));
  }, [entriesById, playlistDialogSelection]);

  const playlistDialogCommonId = useMemo(() => {
    if (playlistDialogEntries.length === 0) {
      return null;
    }
    const candidate = playlistDialogEntries[0].playlistId ?? null;
    if (
      playlistDialogEntries.every(
        (entry) => (entry.playlistId ?? null) === candidate
      )
    ) {
      return candidate;
    }
    return undefined;
  }, [playlistDialogEntries]);

  const playlistDialogItemTitle = useMemo(() => {
    if (playlistDialogEntries.length !== 1) {
      return undefined;
    }
    const [entry] = playlistDialogEntries;
    return entry.title || entry.uploader;
  }, [playlistDialogEntries]);

  const folderDialogEntries = useMemo(() => {
    if (!folderDialogSelection) {
      return [];
    }
    return folderDialogSelection
      .map((id) => entriesById[id])
      .filter((entry): entry is LibraryEntry => Boolean(entry));
  }, [entriesById, folderDialogSelection]);

  const folderDialogCommonId = useMemo(() => {
    if (folderDialogEntries.length === 0) {
      return null;
    }
    const candidate = folderDialogEntries[0].folderId ?? null;
    if (
      folderDialogEntries.every(
        (entry) => (entry.folderId ?? null) === candidate
      )
    ) {
      return candidate;
    }
    return undefined;
  }, [folderDialogEntries]);

  const folderDialogKind = useMemo<'audio' | 'video' | 'mixed'>(() => {
    if (folderDialogEntries.length === 0) {
      return 'audio';
    }
    const firstKind = folderDialogEntries[0].kind;
    const uniform = folderDialogEntries.every(
      (entry) => entry.kind === firstKind
    );
    if (uniform) {
      return firstKind;
    }
    return 'mixed';
  }, [folderDialogEntries]);

  const folderDialogItemTitle = useMemo(() => {
    if (folderDialogEntries.length !== 1) {
      return undefined;
    }
    const [entry] = folderDialogEntries;
    return entry.title || entry.uploader;
  }, [folderDialogEntries]);

  const handleQuickCreatePlaylist = useCallback(
    async (name: string) => {
      const trimmed = name.trim();
      if (!trimmed) {
        throw new Error(t('library.page.errors.playlistNameRequired'));
      }
      try {
        const created = await editPlaylist({
          action: 'create',
          name: trimmed,
          ids: []
        });
        toast.success(
          t('library.page.toasts.playlistCreated', { name: created.name })
        );
        return created;
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : t('library.page.toasts.playlistCreateFailedMessage');
        toast.error(t('library.page.toasts.playlistCreateFailedTitle'), {
          description: message
        });
        throw err instanceof Error ? err : new Error(message);
      }
    },
    [editPlaylist, t]
  );

  const handlePlaylistAssociation = useCallback(
    async (playlistId: string | null, keepOthers: boolean) => {
      if (playlistDialogEntries.length === 0) {
        throw new Error(t('library.page.errors.noSelection'));
      }
      try {
        const ids = playlistDialogEntries.map((entry) => entry.id);
        const label =
          playlistId && keepOthers
            ? (await editPlaylist({ action: 'add', id: playlistId, ids })).name
            : await assignPlaylist(ids, playlistId);
        toast.success(
          playlistId
            ? t('library.page.toasts.playlistAssociationSuccess', {
                name: label ?? t('library.page.labels.playlist')
              })
            : t('library.page.toasts.playlistDissociated')
        );
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : t('library.page.toasts.playlistAssociationFailedMessage');
        toast.error(t('library.page.toasts.genericAssociationError'), {
          description: message
        });
        throw err instanceof Error ? err : new Error(message);
      }
    },
    [playlistDialogEntries, assignPlaylist, editPlaylist, t]
  );

  const handleCreateFolder = useCallback(
    async ({
      name,
      kind,
      path
    }: {
      name: string;
      kind: 'audio' | 'video' | 'mixed';
      path: string;
    }) => {
      try {
        const record = await createLibraryFolder({ name, kind, path });
        upsertFolder(record);
        void rescanInBackground({ force: true });
        toast.success(
          t('library.page.toasts.folderCreated', { name: record.name })
        );
        return record;
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : t('library.page.toasts.folderCreateFailedMessage');
        toast.error(t('library.page.toasts.folderCreateFailedTitle'), {
          description: message
        });
        throw err instanceof Error ? err : new Error(message);
      }
    },
    [rescanInBackground, t, upsertFolder]
  );

  const handleUpdateFolder = useCallback(
    async ({
      id,
      name,
      kind,
      path
    }: {
      id: string;
      name: string;
      kind: 'audio' | 'video' | 'mixed';
      path: string;
    }) => {
      try {
        const record = await updateLibraryFolder({ id, name, kind, path });
        upsertFolder(record);
        void rescanInBackground({ force: true });
        toast.success(
          t('library.page.toasts.folderUpdated', { name: record.name })
        );
        return record;
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : t('library.page.toasts.folderUpdateFailedMessage');
        toast.error(t('library.page.toasts.folderUpdateFailedTitle'), {
          description: message
        });
        throw err instanceof Error ? err : new Error(message);
      }
    },
    [rescanInBackground, t, upsertFolder]
  );

  const handleDeleteFolder = useCallback(
    async (id: string) => {
      try {
        await deleteLibraryFolder({ id });
        removeFolder(id);
        clearFolderAssociations(id);
        void rescanInBackground({ force: true });
        if (activeFolderId === id) {
          filter({ activeFolderId: 'all' });
        }
        toast.success(t('library.page.toasts.folderDeleted'));
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : t('library.page.toasts.folderDeleteFailedMessage');
        toast.error(t('library.page.toasts.folderDeleteFailedTitle'), {
          description: message
        });
        throw err instanceof Error ? err : new Error(message);
      }
    },
    [
      activeFolderId,
      filter,
      clearFolderAssociations,
      removeFolder,
      rescanInBackground,
      t
    ]
  );

  const handleFolderAssociation = useCallback(
    async (
      folderId: string | null,
      reportProgress: (count: number) => void
    ) => {
      if (folderDialogEntries.length === 0) {
        throw new Error(t('library.page.errors.noSelection'));
      }
      const moved = new Map<
        string,
        Pick<
          LibraryEntry,
          'path' | 'folderId' | 'folderName' | 'folderPath' | 'folderKind'
        >
      >();
      try {
        let lastSuccessName: string | null = null;
        for (const entry of folderDialogEntries) {
          const response = await setDownloadFolder({
            id: entry.id,
            folderId: folderId ?? null,
            path: entry.path,
            kind: entry.kind
          });
          if (response.folderId && response.folderName) {
            const rawKind = response.folderKind ?? 'mixed';
            const resolvedKind: LibraryFolder['kind'] =
              rawKind === 'audio' || rawKind === 'video' || rawKind === 'mixed'
                ? rawKind
                : 'mixed';
            const timestamp = new Date().toISOString();
            if (!lastSuccessName)
              upsertFolder({
                id: response.folderId,
                name: response.folderName,
                path: response.folderPath ?? '',
                kind: resolvedKind,
                createdAt: response.folderCreatedAt ?? timestamp,
                updatedAt: response.folderUpdatedAt ?? timestamp
              });
            moved.set(entry.id, {
              path: response.resolvedPath ?? entry.path,
              folderId: response.folderId ?? undefined,
              folderName: response.folderName ?? undefined,
              folderPath: response.folderPath ?? undefined,
              folderKind: resolvedKind
            });
            lastSuccessName = response.folderName ?? null;
          } else {
            moved.set(entry.id, {
              path: response.resolvedPath ?? entry.path,
              folderId: undefined,
              folderName: undefined,
              folderPath: undefined,
              folderKind: undefined
            });
          }
          reportProgress(moved.size);
        }

        toast.success(
          folderId
            ? t('library.page.toasts.folderAssociationSuccess', {
                name: lastSuccessName ?? t('library.page.labels.folder')
              })
            : t('library.page.toasts.folderDetached')
        );
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : t('library.page.toasts.folderAssociationFailedMessage');
        toast.error(t('library.page.toasts.folderAssociationFailedTitle'), {
          description: message
        });
        throw err instanceof Error ? err : new Error(message);
      } finally {
        // A disk can go offline mid-selection. Apply just the successful moves,
        // preserving independent metadata edits and skipped/removed items.
        if (moved.size > 0) {
          const library = useLibraryStore.getState();
          library.setItems(
            library.items.map((entry) => {
              const update = moved.get(entry.id);
              return update ? { ...entry, ...update } : entry;
            })
          );
        }
      }
    },
    [folderDialogEntries, t, upsertFolder]
  );

  const handleOpenPlaylistDialogForSelection = useCallback(() => {
    if (selectedIds.length === 0) {
      return;
    }
    setPlaylistDialogSelection(Array.from(new Set(selectedIds)));
    setPrimarySelectedId((prev) => prev ?? selectedIds[0]);
    setContextMenu(null);
  }, [selectedIds]);

  const handleOpenFolderDialogForSelection = useCallback(() => {
    if (selectedIds.length === 0) {
      return;
    }
    setFolderDialogSelection(Array.from(new Set(selectedIds)));
    setPrimarySelectedId((prev) => prev ?? selectedIds[0]);
    setContextMenu(null);
  }, [selectedIds]);

  const startConversion = useCallback(
    (entry: LibraryEntry, picker?: PickerContext) => {
      conversionReturn.current =
        section === 'listening' || section === 'conversions' ? section : 'back';
      setConverting({ entry, picker });
      go({ type: 'conversions' });
    },
    [go, section]
  );

  const activeId = currentId ?? null;

  const preferredId =
    connected && primarySelectedId && !sortedMap.has(primarySelectedId)
      ? null
      : primarySelectedId;
  const playSelected = connected ? handlePlay : undefined;
  useEffect(() => {
    onPrimarySelectionChange?.(
      preferredId ? { id: preferredId, play: playSelected } : null
    );
  }, [onPrimarySelectionChange, preferredId, playSelected]);

  const selectionCount = selectedIds.length;
  const convertSelection = () => {
    setContextMenu(null);
    openBatch(selectedIds.map((id) => entriesById[id]).filter(Boolean), {
      onSuccess: () => setConverting(null)
    });
  };
  const onlyCopies =
    selectionCount > 0 &&
    selectedIds.every(
      (id) => entriesById[id]?.path && !entriesById[id].missing
    );
  const openManager = (initial?: 'Fiche' | 'Relier' | 'Playlists') => {
    setContextMenu(null);
    setManage({ ids: [...selectedIds], initial });
  };
  const selectableCount = useMemo(
    () =>
      visibleItems.reduce(
        (count, item) => count + Number(!item.phoneStream),
        0
      ),
    [visibleItems]
  );
  const selectVisible = () => {
    const ids = visibleItems
      .filter((item) => !item.phoneStream)
      .map((item) => item.id);
    setSelectedIds(ids);
    setPrimarySelectedId(ids[0] ?? null);
  };
  const unselect = () => {
    setChoosing(false);
    setSelectedIds([]);
    setPrimarySelectedId(null);
    setContextMenu(null);
  };
  useEffect(() => {
    if (!selectedIds.length || section !== 'media') return;
    const visible = new Set(visibleItems.map((item) => item.id));
    if (selectedIds.some((id) => !visible.has(id))) {
      const next = selectedIds.filter((id) => visible.has(id));
      setSelectedIds(next);
      if (primarySelectedId && !visible.has(primarySelectedId))
        setPrimarySelectedId(next[0] ?? null);
    }
  }, [visibleItems, selectedIds, primarySelectedId, section]);
  const enqueueSelection = (next: boolean) => {
    const ids = contextMenu?.phoneId
      ? [contextMenu.phoneId]
      : selectedIds.filter(
          (id) => canPlay(entriesById[id]) && id !== currentId
        );
    usePlayerStore.getState().enqueue(ids, next);
    setContextMenu(null);
    toast.success(t('manager.inQueue'));
  };
  const contextMenuNode =
    contextMenu && typeof document !== 'undefined'
      ? (() => {
          const phone = contextMenu.phoneId
            ? sortedMap.get(contextMenu.phoneId)
            : undefined;
          if (contextMenu.phoneId && !phone?.phoneStream) return null;
          const single =
            phone ??
            (selectedIds.length === 1 ? entriesById[selectedIds[0]] : null);
          const canEnqueue = phone
            ? phone.id !== currentId
            : selectedIds.some(
                (id) => canPlay(entriesById[id]) && id !== currentId
              );
          const estimatedWidth = 275;
          const estimatedHeight = phone ? 189 : 604;
          const padding = 12;
          let posX = contextMenu.x;
          let posY = contextMenu.y;
          if (typeof window !== 'undefined') {
            const viewportWidth = window.innerWidth;
            const viewportHeight = window.innerHeight;
            if (posX + estimatedWidth > viewportWidth - padding) {
              posX = Math.max(
                padding,
                viewportWidth - estimatedWidth - padding
              );
            }
            if (posY + estimatedHeight > viewportHeight - padding) {
              posY = Math.max(
                padding,
                viewportHeight - estimatedHeight - padding
              );
            }
          }
          const selectionLabel = phone
            ? phone.sourceLabel
            : selectionCount === 1
              ? t('library.page.context.singleSelection')
              : t('library.page.context.multiSelection', {
                  count: selectionCount
                });
          return createPortal(
            <div
              className="fixed inset-0 z-50"
              onContextMenu={(event) => event.preventDefault()}
              onClick={() => setContextMenu(null)}
            >
              <div
                role="menu"
                onKeyDown={(e) => {
                  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key))
                    return;
                  e.preventDefault();
                  const options = Array.from(
                    e.currentTarget.querySelectorAll<HTMLButtonElement>(
                      'button:not(:disabled)'
                    )
                  );
                  const current = options.indexOf(
                    document.activeElement as HTMLButtonElement
                  );
                  const index =
                    e.key === 'Home'
                      ? 0
                      : e.key === 'End'
                        ? options.length - 1
                        : (current +
                            (e.key === 'ArrowDown' ? 1 : -1) +
                            options.length) %
                          options.length;
                  options[index]?.focus();
                }}
                className="absolute k-media-menu"
                style={{
                  top: posY,
                  left: posX,
                  maxHeight: 'calc(100vh - 24px)',
                  overflowY: 'auto'
                }}
                onClick={(event) => event.stopPropagation()}
              >
                <p className="px-3 py-2 text-xs font-semibold uppercase tracking-wide text-emerald/60">
                  {selectionLabel}
                </p>
                {single && (
                  <>
                    <button
                      className="kava-menu-action"
                      role="menuitem"
                      onClick={() => {
                        setContextMenu(null);
                        if (canPlay(single)) handlePlay(single);
                        else openManager('Relier');
                      }}
                    >
                      <Play size={16} />
                      {canPlay(single)
                        ? t('library.actions.play')
                        : t('desk.relink')}
                    </button>
                    {!phone && (
                      <button
                        className="kava-menu-action"
                        role="menuitem"
                        onClick={() => {
                          setContextMenu(null);
                          void toggleFavorite(
                            single.id,
                            !favorites.has(single.id)
                          );
                        }}
                      >
                        <Heart size={16} />
                        {t(
                          favorites.has(single.id)
                            ? 'manager.unfavorite'
                            : 'manager.favorite'
                        )}
                      </button>
                    )}
                  </>
                )}
                {canEnqueue && (
                  <>
                    <button
                      role="menuitem"
                      type="button"
                      onClick={() => enqueueSelection(true)}
                      className="kava-menu-action"
                    >
                      <ListStart size={16} />
                      {t('manager.listenNext')}
                    </button>
                    <button
                      role="menuitem"
                      type="button"
                      onClick={() => enqueueSelection(false)}
                      className="kava-menu-action"
                    >
                      <ListPlus size={16} />
                      {t('manager.addQueue')}
                    </button>
                  </>
                )}
                {!phone && (
                  <>
                    <button
                      role="menuitem"
                      className="kava-menu-action"
                      onClick={() => openManager()}
                    >
                      <FilePenLine size={16} />
                      {single ? t('desk.manageOne') : t('desk.fix')}
                    </button>
                    <button
                      role="menuitem"
                      className="kava-menu-action"
                      onClick={() => openManager('Playlists')}
                    >
                      <AddToLists size={16} />
                      {t('desk.addLists')}
                    </button>
                    <button
                      role="menuitem"
                      className="kava-menu-action"
                      onClick={() => {
                        setContextMenu(null);
                        openNearby({ ids: selectedIds });
                      }}
                    >
                      <Smartphone size={16} />
                      {t('desk.sendPhone')}
                    </button>
                    {!single && (
                      <button
                        role="menuitem"
                        className="kava-menu-action"
                        onClick={convertSelection}
                      >
                        <ArrowLeftRight size={16} />
                        {t('conversion.batch.convert')}
                      </button>
                    )}
                    {single && (
                      <>
                        {onlyCopies && (
                          <>
                            <button
                              role="menuitem"
                              type="button"
                              className="kava-menu-action"
                              onClick={() => {
                                setContextMenu(null);
                                startConversion(single);
                              }}
                            >
                              <ArrowLeftRight size={16} />
                              {t('library.actions.convert')}
                            </button>
                            <button
                              role="menuitem"
                              type="button"
                              className="kava-menu-action"
                              onClick={() => {
                                setContextMenu(null);
                                void openPath(
                                  single.path.replace(/[^/\\]+$/, '')
                                ).catch(() =>
                                  toast.error(
                                    t('settings.downloads.errors.openFolder')
                                  )
                                );
                              }}
                            >
                              <FolderOpen size={16} />
                              {t('manager.openFolder')}
                            </button>
                          </>
                        )}
                        {single.webpageUrl && (
                          <button
                            role="menuitem"
                            type="button"
                            className="kava-menu-action"
                            onClick={async () => {
                              setContextMenu(null);
                              try {
                                await navigator.clipboard.writeText(
                                  single.webpageUrl!
                                );
                                toast.success(t('manager.copied'));
                              } catch {
                                toast.error(t('manager.actionFailed'));
                              }
                            }}
                          >
                            <Link size={16} />
                            {t('manager.copyLink')}
                          </button>
                        )}
                      </>
                    )}

                    <button
                      role="menuitem"
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        handleOpenPlaylistDialogForSelection();
                      }}
                      className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-sm text-ink transition hover:bg-mint/30"
                    >
                      <ListMusic
                        className="h-4 w-4 text-emerald/80"
                        strokeWidth={2.2}
                      />
                      {t('library.actions.associatePlaylist')}
                    </button>
                    <button
                      disabled={!onlyCopies}
                      role="menuitem"
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        handleOpenFolderDialogForSelection();
                      }}
                      className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-sm text-ink transition hover:bg-mint/30"
                    >
                      <FolderPlus
                        className="h-4 w-4 text-emerald/80"
                        strokeWidth={2.2}
                      />
                      {t('library.actions.associateFolder')}
                    </button>
                    <button
                      role="menuitem"
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        setConfirmRemoval(
                          selectedIds
                            .map((id) => entriesById[id])
                            .filter(Boolean)
                        );
                        setContextMenu(null);
                      }}
                      className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-sm text-coral transition hover:bg-coral/10"
                    >
                      <Trash2 className="h-4 w-4" strokeWidth={2.2} />
                      {t('library.actions.delete')}
                    </button>
                  </>
                )}
              </div>
            </div>,
            document.body
          );
        })()
      : null;

  const listTitle = onlyStarted
    ? t('manager.continueWatching')
    : onlySimilar
      ? t('manager.similar')
      : onlyFavorites
        ? t('workspace.favoriteMedia')
        : search
          ? t('workspace.results')
          : isGrid && order === 'recent' && !currentCollection
            ? t('manager.recent')
            : t('manager.libraryAll');
  const layoutButtons = (
    <div
      role="group"
      aria-label={t('manager.layout')}
      className="k-choices layout-switch"
    >
      {libraryViews.map(({ mode, Icon }) => (
        <button
          key={mode}
          className="k-choice"
          type="button"
          aria-pressed={layout.mode === mode}
          title={t('manager.' + mode)}
          aria-label={t('manager.' + mode)}
          onClick={() => changeLayout(mode)}
        >
          <Icon />
        </button>
      ))}
    </div>
  );
  const sortButton = (
    <label className="k-button sort-button">
      {!isGrid && <ArrowDownWideNarrow />}
      <span className="truncate">
        {t(isGrid && order === 'recent' ? 'manager.sort' : 'manager.' + order)}
      </span>
      <ChevronDown />
      <Select
        value={order}
        aria-label={t('manager.sort')}
        onChange={(e) => {
          const value = e.target.value as LibrarySort;
          setOrder(value);
          saveDisplaySetting('order', value);
        }}
      >
        {LIBRARY_SORTS.map((sort) => (
          <option key={sort} value={sort}>
            {t('manager.' + sort)}
          </option>
        ))}
      </Select>
    </label>
  );
  const tableHeader = (
    <>
      {showStarted && (
        <ResumeShelf
          entries={started}
          positions={watched}
          onPlay={handlePlay}
          onPause={handlePause}
          onItemContextMenu={handleContextMenu}
          playingId={isPlaying ? activeId : null}
          showAll={() => setExtra({ ...extra, onlyStarted: true })}
        />
      )}
      <div className="k-line media-header">
        <div className="k-wrap min-w-0" title={summary}>
          <h2 className="k-subtitle">{listTitle}</h2>
          {(!isGrid || filtered) && (
            <small className="k-muted">
              {visibleItems.length.toLocaleString(language)}
            </small>
          )}
          {!isGrid && summary && (
            <small className="media-summary k-muted">{summary}</small>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {!selectionCount && selectableCount > 0 && (
            <button
              className="k-button quiet"
              aria-pressed={choosing}
              aria-label={t('manager.select')}
              title={t('manager.select')}
              onClick={() => setChoosing(!choosing)}
            >
              <ListChecks />
              <span className="wide-label">{t('manager.select')}</span>
            </button>
          )}
          {sortButton}
        </div>
      </div>
    </>
  );
  return (
    <div
      className="flex h-full min-h-0 flex-1 flex-col"
      onKeyDown={(event) => {
        if (
          section !== 'media' ||
          !(event.target instanceof HTMLElement) ||
          event.target.closest(
            'input,select,textarea,[contenteditable],[role=dialog]'
          )
        )
          return;
        if (
          (event.ctrlKey || event.metaKey) &&
          event.key.toLowerCase() === 'a'
        ) {
          event.preventDefault();
          selectVisible();
        } else if (event.key === 'Escape' && !contextMenu) unselect();
      }}
    >
      {section === 'listening' && (
        <NowPlayingPanel
          preview={
            sortedMap.get(preferredId ?? '') ??
            entriesById[preferredId ?? ''] ??
            visibleItems[0]
          }
          onRequestPlay={handlePlay}
          onOpenQueue={onOpenQueue}
          onMiniPlayer={onMiniPlayer}
          onMore={handleContextMenu}
        />
      )}
      {section === 'conversions' &&
        (converting ? (
          <ConversionEditor
            key={converting.entry.path}
            entry={converting.entry}
            picker={converting.picker}
            items={items}
            defaultPaths={defaultPaths}
            onChange={(entry, picker) => setConverting({ entry, picker })}
            onCancel={() => {
              setConverting(null);
              go({ type: conversionReturn.current });
            }}
            onHistory={() => setConverting(null)}
            onSuccess={() => {
              setConverting((current) =>
                current === converting ? null : current
              );
              void refreshConversions().catch(() =>
                toast.error(t('manager.actionFailed'))
              );
            }}
          />
        ) : (
          <ConversionsPage
            items={items}
            onConvert={startConversion}
            onPlay={handlePlay}
          />
        ))}
      {(section === 'playlists' || section === 'folders') && (
        <CollectionBrowser
          key={section}
          type={section}
          browse={playlistBrowser}
          searchRef={collectionSearch}
          items={items}
          onEdit={setEditor}
          onDownloads={onDownloads}
        />
      )}
      <div
        className="k-page kava-library"
        hidden={section !== 'media'}
        inert={section !== 'media'}
      >
        <header className="library-top">
          <div className="k-line library-heading">
            <h1 className="k-heading truncate" title={currentCollection?.name}>
              {currentCollection?.name ??
                t(onlyFavorites ? 'manager.favorites' : 'library.page.title')}
            </h1>
            <button
              type="button"
              className="k-button ms-auto"
              title={t('desk.organizeLibrary')}
              aria-label={t('desk.organizeLibrary')}
              onClick={() =>
                showDesk(collectionPlaylist ? 'Playlists' : 'Reprendre', {
                  id: collectionPlaylist?.id
                })
              }
            >
              <LibraryBig />
              <span className="wide-label">{t('desk.organize')}</span>
            </button>
            <button
              type="button"
              className="k-icon"
              title={t('desk.devices')}
              aria-label={t('desk.devices')}
              onClick={() => openNearby()}
            >
              <Smartphone />
            </button>
            <label className="k-search library-search">
              <Search />
              <input
                type="search"
                ref={searchField}
                aria-label={t('library.list.search.ariaLabel')}
                placeholder={t('manager.searchShort')}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setSearch('');
                }}
              />
              {search ? (
                <button
                  className="k-icon"
                  type="button"
                  onClick={() => {
                    setSearch('');
                    searchField.current?.focus();
                  }}
                  aria-label={t('workspace.clearSearch')}
                >
                  <X />
                </button>
              ) : (
                <kbd>Ctrl F</kbd>
              )}
            </label>
          </div>
          {showLocations && (
            <div
              className="k-choices library-locations"
              role="group"
              aria-label={t('link.location')}
            >
              {(
                [
                  ['all', 'link.everywhere', MonitorSmartphone],
                  ['pc', 'link.locationPc', Monitor],
                  ['phone', 'link.phoneOnly', Smartphone]
                ] as const
              ).map(([id, label, Icon]) => (
                <button
                  key={id}
                  type="button"
                  className="k-choice"
                  aria-pressed={location === id}
                  onClick={() => {
                    setPlace(id);
                    unselect();
                  }}
                >
                  <Icon />
                  {t(label)}
                </button>
              ))}
            </div>
          )}
          <div className="k-line library-controls">
            {!playlistCounts ||
            (playlistCounts.audio > 0 && playlistCounts.video > 0) ||
            kindFilter !== 'all' ? (
              <div className="k-tabs">
                {(['all', 'audio', 'video'] as const).map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    aria-pressed={kindFilter === kind}
                    onClick={() => setKindFilter(kind)}
                  >
                    {t(
                      showLocations && kind === 'all'
                        ? 'desk.bothKinds'
                        : 'library.filters.kind.' + kind
                    )}
                    {playlistCounts && ' · ' + playlistCounts[kind]}
                  </button>
                ))}
              </div>
            ) : (
              <span className="k-muted">
                {t(
                  playlistCounts.all
                    ? 'library.filters.kind.' +
                        (playlistCounts.audio ? 'audio' : 'video')
                    : 'playlistBrowser.empty'
                )}
              </span>
            )}
            <div className="library-tools">
              <button
                type="button"
                title={t('manager.sync')}
                aria-label={t('manager.sync')}
                className={cn('k-icon', needsRescan && 'text-emerald')}
                disabled={loading || backgroundRefreshing}
                onClick={() => void rescanInBackground({ force: true })}
              >
                <RefreshCw
                  className={cn(
                    (loading || backgroundRefreshing) && 'animate-spin'
                  )}
                />
              </button>
              <span className="tool-divider" />
              <button
                type="button"
                className={cn(
                  'k-button library-filter',
                  advancedCount > 0 && 'soft'
                )}
                onClick={() => setFiltersOpen(true)}
                aria-label={t('manager.filters')}
                title={t('manager.filters')}
              >
                <SlidersHorizontal />
                <span className="wide-label">{t('workspace.filters')}</span>
                {advancedCount > 0 && <b>{advancedCount}</b>}
              </button>
              {advancedCount > 0 && (
                <button
                  type="button"
                  className="k-icon"
                  title={t('manager.clear')}
                  aria-label={t('manager.clear')}
                  onClick={resetFilters}
                >
                  <X />
                </button>
              )}
              <span className="tool-divider" />
              {layoutButtons}
            </div>
          </div>
        </header>

        {filtersOpen && (
          <LibraryFilters
            onSave={
              location === 'phone'
                ? undefined
                : (v) => {
                    setFiltersOpen(false);
                    showDesk('Mes sélections', {
                      rule: {
                        q: search,
                        kind: kindFilter,
                        location: location === 'pc' ? 'local' : undefined,
                        similar: v.onlySimilar,
                        status: v.onlyStarted ? 'started' : 'all',
                        favorite: v.onlyFavorites,
                        playlistId: v.activePlaylistId ?? undefined,
                        folderId:
                          v.activeFolderId === 'all'
                            ? undefined
                            : v.activeFolderId,
                        source: v.source === 'all' ? undefined : v.source,
                        format: v.format === 'all' ? undefined : v.format
                      }
                    });
                  }
            }
            value={filters}
            items={locatedItems}
            base={byKind}
            search={search}
            started={watched}
            favorites={favorites}
            onClose={() => setFiltersOpen(false)}
            onApply={applyFilters}
          />
        )}
        {currentCollection && !selectionCount && (
          <CollectionHeader
            entry={currentCollection}
            first={
              collectionPlaylist ? visibleItems.find(canPlay) : visibleItems[0]
            }
            onCurrent={
              collectionPlaylist &&
              activeId &&
              visibleItems.some((e) => e.id === activeId)
                ? () => revealTrack(activeId)
                : undefined
            }
            summary={summary}
            count={visibleItems.length}
            onPlay={handlePlay}
            onEdit={setEditor}
          />
        )}
        {Boolean(selectionCount || (choosing && selectableCount)) && (
          <div className="k-wrap media-selection">
            <button
              type="button"
              className="k-icon"
              onClick={unselect}
              aria-label={t('common.actions.close')}
            >
              <X />
            </button>
            <strong className="me-auto" role="status">
              {selectionCount === 1
                ? t('library.page.context.singleSelection')
                : t('library.page.context.multiSelection', {
                    count: selectionCount
                  })}
            </strong>
            {selectionCount < selectableCount && (
              <button
                type="button"
                className="k-button quiet"
                onClick={selectVisible}
                aria-label={t('common.actions.selectAll')}
                title={t('common.actions.selectAll')}
              >
                <CheckSquare />
                <span>{t('common.actions.selectAll')}</span>
              </button>
            )}
            {Boolean(selectionCount) && (
              <>
                <button
                  className="k-button"
                  title={t('desk.manageSelection')}
                  aria-label={t('desk.manageSelection')}
                  onClick={() => openManager()}
                >
                  <FilePenLine />
                  <span>{t('common.actions.manage')}</span>
                </button>
                <button
                  className="k-icon"
                  title={t('desk.sendPhone')}
                  aria-label={t('desk.sendPhone')}
                  onClick={() => openNearby({ ids: selectedIds })}
                >
                  <Smartphone />
                </button>
                <button
                  type="button"
                  className="k-icon"
                  title={t('conversion.batch.title')}
                  aria-label={t('conversion.batch.title')}
                  onClick={convertSelection}
                >
                  <ArrowLeftRight />
                </button>
                <button
                  type="button"
                  className="k-button"
                  onClick={handleOpenPlaylistDialogForSelection}
                  aria-label={t('library.actions.associatePlaylist')}
                  title={t('library.actions.associatePlaylist')}
                >
                  <ListMusic />
                  <span>{t('library.page.labels.playlist')}</span>
                </button>
                <button
                  type="button"
                  className="k-button"
                  disabled={!onlyCopies}
                  onClick={handleOpenFolderDialogForSelection}
                  aria-label={t('library.actions.associateFolder')}
                  title={t('library.actions.associateFolder')}
                >
                  <FolderPlus />
                  <span>{t('manager.moveFile')}</span>
                </button>
                <button
                  type="button"
                  className="k-button danger"
                  onClick={() =>
                    setConfirmRemoval(
                      selectedIds.map((id) => entriesById[id]).filter(Boolean)
                    )
                  }
                  aria-label={t('library.actions.delete')}
                  title={t('library.actions.delete')}
                >
                  <Trash2 />
                  <span>{t('workspace.trash')}</span>
                </button>
              </>
            )}
          </div>
        )}
        {error && (
          <div role="alert" className="k-info text-coral">
            {t('library.page.errors.loadFailed')}
          </div>
        )}
        <div ref={viewportRef} className="library-viewport">
          {visibleItems.length ? (
            <LibraryList
              key={layout.mode}
              anchor={layout.anchor}
              artistIndex={order === 'artist' && !onlyStarted}
              grid={isGrid}
              compact={layout.mode === 'compact'}
              positions={watched}
              favorites={favorites}
              onFavorite={toggleFavorite}
              items={visibleItems}
              selectedIds={selectedIds}
              selectableCount={selectableCount}
              primarySelectedId={primarySelectedId}
              isPlaying={isPlaying}
              activeId={activeId}
              reveal={
                section === 'media' &&
                collectionPlaylist &&
                deferredSearch === search
                  ? reveal
                  : undefined
              }
              onRevealed={revealTrack}
              inPlaylist={!!collectionPlaylist}
              onItemClick={handleSelect}
              onItemContextMenu={handleContextMenu}
              onPlay={handlePlay}
              onPause={handlePause}
              choosing={choosing}
              header={tableHeader}
              onSelectAll={
                selectionCount === selectableCount ? unselect : selectVisible
              }
            />
          ) : loading ? (
            <div className="k-empty" role="status">
              <Loader2 className="animate-spin" />
              {t('common.states.loading')}
            </div>
          ) : location === 'phone' && !locatedItems.length ? (
            <div className="k-empty">
              <Smartphone />
              <strong className="k-subtitle">{t('link.phoneEmpty')}</strong>
              <p>
                {t(phoneItems.length ? 'link.onPc' : 'link.streamingFromPhone')}
              </p>
            </div>
          ) : (
            <div className="k-empty">
              {onlyFavorites ? <Heart /> : <Library />}
              <strong className="k-subtitle">
                {t(
                  location === 'pc' && !locatedItems.length
                    ? 'link.noLocal'
                    : !items.length && !locatedItems.length
                      ? 'workspace.empty'
                      : onlyFavorites && !search
                        ? 'workspace.emptyFavorites'
                        : currentCollection && !search
                          ? 'workspace.emptyCollection'
                          : 'manager.noResult'
                )}
              </strong>
              {(items.length > 0 ||
                locatedItems.length > 0 ||
                location !== 'all') &&
              filtered ? (
                <button
                  type="button"
                  className="k-button"
                  onClick={resetFilters}
                >
                  <X />
                  {t('manager.clear')}
                </button>
              ) : (
                <p>{t('library.list.empty.subtitle')}</p>
              )}
              {((!items.length && !locatedItems.length && location === 'all') ||
                currentCollection) && (
                <button
                  type="button"
                  className="k-button primary"
                  onClick={onDownloads}
                >
                  <Download />
                  {t('appShell.nav.downloads.label')}
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {(creator === 'playlist' || editor?.kind === 'playlist') && (
        <PlaylistManagerDialog
          editor={editor?.kind === 'playlist' ? editor : undefined}
          selection={selectedIds}
          onEdit={editPlaylist}
          onClose={closeEditor}
        />
      )}
      {(creator === 'folder' || editor?.kind === 'folder') && (
        <FolderManagerDialog
          editor={editor?.kind === 'folder' ? editor : undefined}
          onClose={closeEditor}
          defaultPaths={defaultPaths}
          onCreate={handleCreateFolder}
          onUpdate={handleUpdateFolder}
          onDelete={handleDeleteFolder}
        />
      )}
      {confirmRemoval.length > 0 && (
        <RemoveMediaDialog
          entries={confirmRemoval}
          onClose={() => setConfirmRemoval([])}
          onRemoved={(removing) => {
            setSelectedIds((prev) => prev.filter((id) => !removing.has(id)));
            if (primarySelectedId && removing.has(primarySelectedId))
              setPrimarySelectedId(null);
          }}
        />
      )}

      <PlaylistAssociationDialog
        open={Boolean(
          playlistDialogSelection && playlistDialogEntries.length > 0
        )}
        onOpenChange={(value) => {
          if (!value) {
            setPlaylistDialogSelection(null);
          }
        }}
        playlists={playlists}
        mediaIds={playlistDialogSelection ?? []}
        currentPlaylistId={playlistDialogCommonId}
        itemTitle={playlistDialogItemTitle}
        itemCount={playlistDialogEntries.length}
        onConfirm={handlePlaylistAssociation}
        onCreate={handleQuickCreatePlaylist}
      />

      <FolderAssociationDialog
        open={Boolean(folderDialogSelection && folderDialogEntries.length > 0)}
        onOpenChange={(value) => {
          if (!value) {
            setFolderDialogSelection(null);
          }
        }}
        folders={folders}
        currentFolderId={folderDialogCommonId}
        itemTitle={folderDialogItemTitle}
        itemCount={folderDialogEntries.length}
        itemKind={folderDialogKind}
        files={folderDialogEntries}
        defaultPaths={defaultPaths}
        onConfirm={handleFolderAssociation}
        onCreate={handleCreateFolder}
      />
      {manage && (
        <ManageTitles
          ids={manage.ids}
          initial={manage.initial}
          close={() => setManage(undefined)}
        />
      )}
      {contextMenuNode}
    </div>
  );
}
