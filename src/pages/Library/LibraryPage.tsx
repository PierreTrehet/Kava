import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { PlaylistFilterButton } from "@/components/library/PlaylistFilterButton";
import { FolderFilterButton } from "@/components/library/FolderFilterButton";
import { NowPlayingPanel } from "@/components/player/NowPlayingPanel";
import { LibraryList } from "./LibraryList";
import { PlaylistManagerDialog } from "./PlaylistManagerDialog";
import { PlaylistAssociationDialog } from "@/components/associations/PlaylistAssociationDialog";
import { FolderAssociationDialog } from "@/components/associations/FolderAssociationDialog";
import { FolderManagerDialog } from "@/components/associations/FolderManagerDialog";
import { ConversionDialog } from "@/components/conversion/ConversionDialog";
import { ConversionProgressDialog } from "@/components/conversion/ConversionProgressDialog";
import {
  fetchLibraryItems,
  fetchLibraryPlaylists,
  removeLibraryItems,
  saveLibraryPlaylists,
  type LibraryItemDTO,
  type LibraryPlaylistDTO
} from "./ipc";
import { useLibraryStore, type LibraryEntry } from "@/store/libraryStore";
import { usePlayerStore } from "@/store/playerStore";
import { usePlaylistStore, type Playlist } from "@/store/playlistStore";
import { useFolderStore } from "@/store/folderStore";
import { useConversionStore } from "@/store/conversionStore";
import {
  createLibraryFolder,
  deleteLibraryFolder,
  fetchLibraryFolders,
  getDefaultDownloadPaths,
  openPath,
  setDownloadFolder,
  setDownloadPlaylist,
  updateLibraryFolder,
  type DefaultDownloadPaths,
  type LibraryFolder
} from "@/lib/ipc";
import type { DownloadJob } from "@/lib/ipc";
import { playerLoad, playerPlay, playerPause } from "./player-ipc";
import { FolderPlus, ListMusic, Loader2, Search, Trash2 } from "lucide-react";
import { resolveSourceLabel as resolveSourceDisplay } from "@/lib/sourceLabels";
import { useQueueStore } from "@/store/queueStore";

const SUPPORTED_SOURCES = new Set<LibraryEntry["source"]>([
  "youtube",
  "soundcloud",
  "tiktok",
  "twitch",
  "instagram",
  "twitter",
  "rss",
  "unknown"
]);

const normalizeSource = (value?: string | null): LibraryEntry["source"] => {
  if (!value) {
    return "unknown";
  }
  const normalized = value.toLowerCase().trim();
  if (SUPPORTED_SOURCES.has(normalized as LibraryEntry["source"])) {
    return normalized as LibraryEntry["source"];
  }
  return "unknown";
};

const resolveRecordWithQueue = (
  item: LibraryItemDTO
): {
  normalized: LibraryEntry;
  queueJob?: DownloadJob;
} => {
  const { jobs } = useQueueStore.getState();
  const queueJob = jobs.find((job) => job.id === item.id);

  const source = (() => {
    const fromItem = normalizeSource(item.source);
    if (fromItem !== "unknown") {
      return fromItem;
    }
    return normalizeSource(queueJob?.source);
  })();

  const webpageUrl = item.webpageUrl ?? queueJob?.webpage_url ?? queueJob?.url ?? null;
  const licenseLabel = item.licenseLabel ?? queueJob?.license_label ?? undefined;
  const durationSec = item.durationSec ?? queueJob?.duration_sec ?? undefined;
  const sizeBytes = item.sizeBytes ?? queueJob?.size_bytes ?? undefined;
  const artworkPath = item.artworkPath ?? queueJob?.thumb_url ?? undefined;
  const sourceLabel = item.sourceLabel ?? resolveSourceDisplay(source, webpageUrl);

  return {
    normalized: {
      id: item.id,
      videoId: item.videoId ?? item.id,
      source,
      sourceLabel,
      kind: item.kind,
      title: item.title,
      uploader: item.uploader,
      licenseLabel,
      path: item.path,
      artworkPath,
      webpageUrl: webpageUrl ?? undefined,
      durationSec,
      sizeBytes,
      createdAt: item.createdAt,
      playlistId: item.playlistId ?? undefined,
      playlistName: item.playlistName ?? undefined,
      folderId: item.folderId ?? undefined,
      folderName: item.folderName ?? undefined,
      folderPath: item.folderPath ?? undefined,
      folderKind: item.folderKind ?? undefined
    },
    queueJob
  };
};

const mergeEntryWithJob = (entry: LibraryEntry, job: DownloadJob): LibraryEntry => {
  const mergedSource = entry.source !== "unknown" ? entry.source : normalizeSource(job.source);
  const mergedWebpage = entry.webpageUrl ?? job.webpage_url ?? job.url ?? undefined;
  const mergedLicense = entry.licenseLabel ?? job.license_label ?? undefined;
  const mergedDuration = entry.durationSec ?? job.duration_sec ?? undefined;
  const mergedSize = entry.sizeBytes ?? job.size_bytes ?? undefined;
  const mergedArtwork = entry.artworkPath ?? job.thumb_url ?? undefined;
  const mergedSourceLabel = resolveSourceDisplay(mergedSource, mergedWebpage ?? null);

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

const mapDtoToEntry = (item: LibraryItemDTO): LibraryEntry => resolveRecordWithQueue(item).normalized;

const mapPlaylistDtoToEntry = (playlist: LibraryPlaylistDTO): Playlist => ({
  id: playlist.id,
  name: playlist.name,
  itemIds: playlist.itemIds,
  createdAt: playlist.createdAt,
  updatedAt: playlist.updatedAt
});

type LibraryPageProps = {
  onRightPaneChange?: (node: ReactNode | null) => void;
  onPrimarySelectionChange?: (id: string | null) => void;
};

type CompactFilterSelectProps = {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  allLabel: string;
  options: Array<{ value: string; label: string }>;
};

function CompactFilterSelect({
  value,
  onChange,
  placeholder,
  allLabel,
  options
}: CompactFilterSelectProps) {
  return (
    <div className="relative">
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={cn(
          "h-10 min-w-[118px] rounded-full border border-emerald/15 bg-white/85 px-4 pr-9 text-sm text-ink outline-none transition focus:border-emerald/35 focus:ring-2 focus:ring-emerald/15",
          value === "all" && "text-transparent [text-shadow:0_0_0_transparent]"
        )}
      >
        <option
          value="all"
          style={{ color: "rgb(33 61 54)", backgroundColor: "#ffffff" }}
        >
          {allLabel}
        </option>
        {options.map((option) => (
          <option
            key={option.value}
            value={option.value}
            style={{ color: "rgb(33 61 54)", backgroundColor: "#ffffff" }}
          >
            {option.label}
          </option>
        ))}
      </select>
      {value === "all" ? (
        <span className="pointer-events-none absolute inset-y-0 left-4 flex items-center text-sm text-ink/58">
          {placeholder}
        </span>
      ) : null}
    </div>
  );
}

export function LibraryPage({
  onRightPaneChange,
  onPrimarySelectionChange
}: LibraryPageProps) {
  const { t } = useTranslation();
  const {
    items,
    setItems,
    removeMany,
    upsert: upsertEntry,
    clearFolder: clearFolderAssociations
  } = useLibraryStore((state) => ({
    items: state.items,
    setItems: state.setItems,
    removeMany: state.removeMany,
    upsert: state.upsert,
    clearFolder: state.clearFolder
  }));

  const {
    playlists,
    setAll: setPlaylists,
    create: createPlaylist,
    rename: renamePlaylist,
    remove: deletePlaylist,
    addItem: addPlaylistItem,
    removeItems: removeItemsFromPlaylists
  } = usePlaylistStore((state) => ({
    playlists: state.playlists,
    setAll: state.setAll,
    create: state.create,
    rename: state.rename,
    remove: state.remove,
    addItem: state.addItem,
    removeItems: state.removeItems
  }));

  const { folders, setAll: setFolders, upsert: upsertFolder, remove: removeFolder } = useFolderStore((state) => ({
    folders: state.folders,
    setAll: state.setAll,
    upsert: state.upsert,
    remove: state.remove
  }));

  const conversionJobs = useConversionStore((state) => state.jobs);
  const refreshConversions = useConversionStore((state) => state.refresh);
  const cancelConversion = useConversionStore((state) => state.cancel);
  const queueJobs = useQueueStore((state) => state.jobs);
  const refreshQueue = useQueueStore((state) => state.refresh);

  const { currentId, status, engine, load, setQueue, play, pause, applySnapshot } = usePlayerStore((state) => ({
    currentId: state.currentId,
    status: state.status,
    engine: state.engine,
    load: state.load,
    setQueue: state.setQueue,
    play: state.play,
    pause: state.pause,
    applySnapshot: state.applySnapshot
  }));

  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [activePlaylistId, setActivePlaylistId] = useState<string | null>(null);
  const [activeFolderId, setActiveFolderId] = useState<string>("all");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [primarySelectedId, setPrimarySelectedId] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);
  const [showPlaylistDialog, setShowPlaylistDialog] = useState(false);
  const [showFolderDialog, setShowFolderDialog] = useState(false);
  const [formatFilter, setFormatFilter] = useState<string>("all");
  const [sourceFilter, setSourceFilter] = useState<string>("all");
  const [kindFilter, setKindFilter] = useState<"all" | "audio" | "video">("all");

  const [playlistDialogSelection, setPlaylistDialogSelection] = useState<string[] | null>(null);
  const [folderDialogSelection, setFolderDialogSelection] = useState<string[] | null>(null);
  const [convertDialogEntry, setConvertDialogEntry] = useState<LibraryEntry | null>(null);
  const [defaultPaths, setDefaultPaths] = useState<DefaultDownloadPaths | null>(null);
  const [showConversionProgress, setShowConversionProgress] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getDefaultDownloadPaths()
      .then((paths) => {
        if (!cancelled) {
          setDefaultPaths(paths);
        }
      })
      .catch((err) => {
        console.error("library: unable to determine default paths", err);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!playlistDialogSelection) {
      return;
    }
    const existingIds = new Set(items.map((entry) => entry.id));
    const filtered = playlistDialogSelection.filter((id) => existingIds.has(id));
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

  const isPlaying = status === "playing";

  const deriveFormat = useCallback((entry: LibraryEntry) => {
    if (!entry.path) {
      return entry.kind === "video" ? "mp4" : "mp3";
    }
    const extension = entry.path.split(".").pop();
    if (extension && extension.trim().length > 0) {
      return extension.toLowerCase();
    }
    return entry.kind === "video" ? "mp4" : "mp3";
  }, []);

  const refreshLibraryData = useCallback(async () => {
    try {
      const [records, playlistRecords, folderRecords] = await Promise.all([
        fetchLibraryItems(),
        fetchLibraryPlaylists(),
        fetchLibraryFolders()
      ]);
      setItems(records.map(mapDtoToEntry));
      setPlaylists(playlistRecords.map(mapPlaylistDtoToEntry));
      setFolders(folderRecords);
      setError(null);
    } catch (err) {
      console.error("library: failed to refresh", err);
      setError(t("library.page.errors.loadFailed"));
    }
  }, [setError, setFolders, setItems, setPlaylists, t]);

  useEffect(() => {
    void refreshLibraryData();
  }, [refreshLibraryData]);

  useEffect(() => {
    refreshQueue().catch((err) => {
      console.error("library: unable to refresh queue snapshot", err);
    });
  }, [refreshQueue]);

  useEffect(() => {
    if (items.length === 0 || queueJobs.length === 0) {
      return;
    }
    const queueLookup = new Map(queueJobs.map((job) => [job.id, job]));
    items.forEach((entry) => {
      const job = queueLookup.get(entry.id);
      if (!job) {
        return;
      }
      const merged = mergeEntryWithJob(entry, job);
      if (merged !== entry) {
        upsertEntry(merged);
      }
    });
  }, [items, queueJobs, upsertEntry]);

  const modalRefreshReady = useRef(false);
  useEffect(() => {
    if (!modalRefreshReady.current) {
      modalRefreshReady.current = true;
      return;
    }
    void refreshLibraryData();
  }, [
    showPlaylistDialog,
    showFolderDialog,
    playlistDialogSelection,
    folderDialogSelection,
    convertDialogEntry,
    refreshLibraryData
  ]);

  const filteredByPlaylist = useMemo(() => {
    if (!activePlaylistId) {
      return items;
    }
    return items.filter((entry) => entry.playlistId === activePlaylistId);
  }, [items, activePlaylistId]);

  const filteredByFolder = useMemo(() => {
    if (activeFolderId === "all") {
      return filteredByPlaylist;
    }
    if (activeFolderId === "__none") {
      return filteredByPlaylist.filter((entry) => !entry.folderId);
    }
    return filteredByPlaylist.filter((entry) => entry.folderId === activeFolderId);
  }, [filteredByPlaylist, activeFolderId]);

  const formatOptions = useMemo(() => {
    const formats = new Set<string>();
    filteredByFolder.forEach((entry) => formats.add(deriveFormat(entry)));
    return Array.from(formats).sort();
  }, [filteredByFolder, deriveFormat]);

  const sourceOptions = useMemo(() => {
    const sources = new Set<string>();
    filteredByFolder.forEach((entry) => sources.add(entry.source));
    return Array.from(sources).sort();
  }, [filteredByFolder]);

  useEffect(() => {
    if (formatFilter !== "all" && !formatOptions.includes(formatFilter)) {
      setFormatFilter("all");
    }
  }, [formatFilter, formatOptions]);

  useEffect(() => {
    if (sourceFilter !== "all" && !sourceOptions.includes(sourceFilter)) {
      setSourceFilter("all");
    }
  }, [sourceFilter, sourceOptions]);

  useEffect(() => {
    if (activeFolderId !== "all" && activeFolderId !== "__none") {
      const exists = folders.some((folder) => folder.id === activeFolderId);
      if (!exists) {
        setActiveFolderId("all");
      }
    }
  }, [activeFolderId, folders]);

  useEffect(() => {
    refreshConversions().catch((err) => {
      console.error("library: unable to refresh conversions", err);
    });
  }, [refreshConversions]);

  const filteredByCriteria = useMemo(
    () =>
      filteredByFolder.filter((entry) => {
        const formatKey = deriveFormat(entry);
        const matchesFormat = formatFilter === "all" || formatKey === formatFilter;
        const matchesSource = sourceFilter === "all" || entry.source === sourceFilter;
        return matchesFormat && matchesSource;
      }),
    [filteredByFolder, formatFilter, sourceFilter, deriveFormat]
  );

  const filteredByKind = useMemo(() => {
    if (kindFilter === "all") {
      return filteredByCriteria;
    }
    return filteredByCriteria.filter((entry) => entry.kind === kindFilter);
  }, [filteredByCriteria, kindFilter]);

  const visibleItems = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) {
      return filteredByKind;
    }
    return filteredByKind.filter((entry) => {
      const haystack = `${entry.title} ${entry.uploader}`.toLowerCase();
      return haystack.includes(term);
    });
  }, [filteredByKind, search]);

  const audioQueueIds = useMemo(
    () => visibleItems.filter((entry) => entry.kind === "audio").map((entry) => entry.id),
    [visibleItems]
  );

  const activeConversions = useMemo(
    () => conversionJobs.filter((job) => job.status === "queued" || job.status === "running"),
    [conversionJobs]
  );

  useEffect(() => {
    if (showConversionProgress) {
      refreshConversions().catch((err) => {
        console.error("library: unable to refresh conversions", err);
      });
    }
  }, [showConversionProgress, refreshConversions]);

  useEffect(() => {
    if (showConversionProgress && activeConversions.length === 0) {
      setShowConversionProgress(false);
    }
  }, [showConversionProgress, activeConversions.length]);

  useEffect(() => {
    if (!contextMenu) {
      return;
    }

    const handlePointer = () => setContextMenu(null);
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setContextMenu(null);
      }
    };

    document.addEventListener("click", handlePointer);
    document.addEventListener("keydown", handleEscape);

    return () => {
      document.removeEventListener("click", handlePointer);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [contextMenu]);

  const persistPlaylists = useCallback(async () => {
    const snapshot = usePlaylistStore.getState().playlists;
    const payload: LibraryPlaylistDTO[] = snapshot.map((playlist) => ({
      id: playlist.id,
      name: playlist.name,
      itemIds: playlist.itemIds,
      createdAt: playlist.createdAt,
      updatedAt: playlist.updatedAt
    }));
    await saveLibraryPlaylists(payload);
  }, []);

  const syncPlaylists = useCallback(async () => {
    try {
      await persistPlaylists();
      await refreshLibraryData();
    } catch (error) {
      console.error("library: persist playlists failed", error);
      toast.error(t("library.page.toasts.playlistSaveFailed"));
    }
  }, [persistPlaylists, refreshLibraryData, t]);


  const handleSelect = useCallback(
    (entry: LibraryEntry, event: ReactMouseEvent<HTMLDivElement>) => {
      if (event.button !== 0) {
        return;
      }
      const isCtrlPressed = event.metaKey || event.ctrlKey;
      const isShiftPressed = event.shiftKey;

      let nextSelected: string[] = [];
      if (isShiftPressed && primarySelectedId) {
        const anchorIndex = visibleItems.findIndex((item) => item.id === primarySelectedId);
        const currentIndex = visibleItems.findIndex((item) => item.id === entry.id);
        if (anchorIndex !== -1 && currentIndex !== -1) {
          const [start, end] = anchorIndex <= currentIndex ? [anchorIndex, currentIndex] : [currentIndex, anchorIndex];
          nextSelected = visibleItems.slice(start, end + 1).map((item) => item.id);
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
          } else if (primarySelectedId === entry.id && !nextSelected.includes(entry.id)) {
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
    (entry: LibraryEntry, event: ReactMouseEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.stopPropagation();
      if ("nativeEvent" in event && typeof event.nativeEvent.stopImmediatePropagation === "function") {
        event.nativeEvent.stopImmediatePropagation();
      }
      const alreadySelected = selectedIds.includes(entry.id);
      if (!alreadySelected) {
        setSelectedIds([entry.id]);
        setPrimarySelectedId(entry.id);
      }
      setContextMenu({
        x: event.clientX,
        y: event.clientY
      });
    },
    [selectedIds]
  );

  const markSelection = useCallback(
    (entry: LibraryEntry) => {
      setPrimarySelectedId(entry.id);
      setSelectedIds([entry.id]);
    },
    []
  );

  const handlePlay = useCallback(
    (entry: LibraryEntry) => {
      if (!entry.path) {
        toast.error(t("library.page.toasts.fileMissing"), {
          description: t("library.page.toasts.fileMissingDescription")
        });
        return;
      }

      if (entry.kind === "video") {
        void openPath(entry.path)
          .then((result) => {
            if (!result.ok) {
              throw new Error("OPEN_FAILED");
            }
            markSelection(entry);
          })
          .catch((error) => {
            console.error("library: external video playback failed", error);
            toast.error(t("library.player.errors.openExternal"));
          });
        return;
      }

      const baseQueue = audioQueueIds.includes(entry.id) ? [...audioQueueIds] : [...audioQueueIds, entry.id];
      const queue = baseQueue.length > 0 ? baseQueue : [entry.id];
      const fallbackToHtml = () => {
        load(entry.id, queue, "mediaElement");
        play();
        toast.error(t("library.page.toasts.playbackFailed"), {
          description: t("library.page.toasts.playbackFailedHtml5")
        });
      };

      setQueue(queue);
      load(entry.id, queue, "mpv");
      markSelection(entry);

      void playerLoad(entry.path, entry.kind)
        .then(async (snapshot) => {
          applySnapshot(snapshot);
          try {
            const playSnapshot = await playerPlay();
            applySnapshot(playSnapshot);
          } catch (error) {
            console.error("library: player play failed", error);
            fallbackToHtml();
          }
        })
        .catch((error) => {
          console.error("library: player load failed", error);
          fallbackToHtml();
        });
    },
    [applySnapshot, audioQueueIds, load, markSelection, play, setQueue, t]
  );

  const handlePause = useCallback(() => {
    if (engine === "mediaElement") {
      pause();
      return;
    }
    void playerPause()
      .then(applySnapshot)
      .catch((error) => {
        console.error("library: player pause failed", error);
        toast.error(t("library.player.errors.playFailedTitle"));
      });
  }, [applySnapshot, engine, pause, t]);

  const entriesById = useMemo(() => {
    return items.reduce<Record<string, LibraryEntry>>((acc, entry) => {
      acc[entry.id] = entry;
      return acc;
    }, {});
  }, [items]);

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
    if (playlistDialogEntries.every((entry) => (entry.playlistId ?? null) === candidate)) {
      return candidate;
    }
    return null;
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
    if (folderDialogEntries.every((entry) => (entry.folderId ?? null) === candidate)) {
      return candidate;
    }
    return null;
  }, [folderDialogEntries]);

  const folderDialogKind = useMemo<"audio" | "video" | "mixed">(() => {
    if (folderDialogEntries.length === 0) {
      return "audio";
    }
    const firstKind = folderDialogEntries[0].kind;
    const uniform = folderDialogEntries.every((entry) => entry.kind === firstKind);
    if (uniform) {
      return firstKind;
    }
    return "mixed";
  }, [folderDialogEntries]);

  const folderDialogItemTitle = useMemo(() => {
    if (folderDialogEntries.length !== 1) {
      return undefined;
    }
    const [entry] = folderDialogEntries;
    return entry.title || entry.uploader;
  }, [folderDialogEntries]);

  const handleDelete = useCallback(
    async (ids: string[]) => {
      if (ids.length === 0) {
        return;
      }
      try {
        const payload = ids.map((id) => ({
          id,
          path: entriesById[id]?.path ?? null
        }));
        await removeLibraryItems(payload, true);
        removeMany(ids);
        removeItemsFromPlaylists(ids);
        await syncPlaylists();
        setSelectedIds((prev) => prev.filter((id) => !ids.includes(id)));
        if (primarySelectedId && ids.includes(primarySelectedId)) {
          setPrimarySelectedId(null);
        }
      } catch (err) {
        console.error("library: delete failed", err);
        toast.error(t("library.page.toasts.deleteFailed"));
      }
    },
    [entriesById, primarySelectedId, removeItemsFromPlaylists, removeMany, syncPlaylists, t]
  );

  const handleQuickCreatePlaylist = useCallback(
    async (name: string) => {
      const trimmed = name.trim();
      if (!trimmed) {
        throw new Error(t("library.page.errors.playlistNameRequired"));
      }
      const id = createPlaylist(trimmed);
      try {
        await syncPlaylists();
        toast.success(t("library.page.toasts.playlistCreated", { name: trimmed }));
        return { id, name: trimmed };
      } catch (err) {
        deletePlaylist(id);
        const message = err instanceof Error ? err.message : t("library.page.toasts.playlistCreateFailedMessage");
        toast.error(t("library.page.toasts.playlistCreateFailedTitle"), { description: message });
        throw err instanceof Error ? err : new Error(message);
      }
    },
    [createPlaylist, deletePlaylist, syncPlaylists, t]
  );

  const handlePlaylistAssociation = useCallback(
    async (playlistId: string | null) => {
      if (playlistDialogEntries.length === 0) {
        throw new Error(t("library.page.errors.noSelection"));
      }
      try {
        for (const entry of playlistDialogEntries) {
          const response = await setDownloadPlaylist({ id: entry.id, playlistId: playlistId ?? null });
          upsertEntry({
            ...entry,
            playlistId: response.playlistId ?? undefined,
            playlistName: response.playlistName ?? undefined
          });
        }
        const label = playlistId
          ? playlists.find((playlist) => playlist.id === playlistId)?.name ??
            playlistDialogEntries[0]?.playlistName ??
            t("library.page.labels.playlist", { defaultValue: "Playlist" })
          : null;
        toast.success(
          playlistId
            ? t("library.page.toasts.playlistAssociationSuccess", { name: label ?? t("library.page.labels.playlist") })
            : t("library.page.toasts.playlistDissociated")
        );
        const latest = await fetchLibraryPlaylists();
        setPlaylists(latest.map(mapPlaylistDtoToEntry));
      } catch (err) {
        const message = err instanceof Error ? err.message : t("library.page.toasts.playlistAssociationFailedMessage");
        toast.error(t("library.page.toasts.genericAssociationError"), { description: message });
        throw err instanceof Error ? err : new Error(message);
      }
    },
    [playlistDialogEntries, playlists, setPlaylists, t, upsertEntry]
  );

  const handleCreateFolder = useCallback(
    async ({ name, kind, path }: { name: string; kind: "audio" | "video" | "mixed"; path: string }) => {
      try {
        const record = await createLibraryFolder({ name, kind, path });
        upsertFolder(record);
        toast.success(t("library.page.toasts.folderCreated", { name: record.name }));
        return record;
      } catch (err) {
        const message = err instanceof Error ? err.message : t("library.page.toasts.folderCreateFailedMessage");
        toast.error(t("library.page.toasts.folderCreateFailedTitle"), { description: message });
        throw err instanceof Error ? err : new Error(message);
      }
    },
    [t, upsertFolder]
  );

  const handleUpdateFolder = useCallback(
    async ({ id, name, kind, path }: { id: string; name: string; kind: "audio" | "video" | "mixed"; path: string }) => {
      try {
        const record = await updateLibraryFolder({ id, name, kind, path });
        upsertFolder(record);
        toast.success(t("library.page.toasts.folderUpdated", { name: record.name }));
        return record;
      } catch (err) {
        const message = err instanceof Error ? err.message : t("library.page.toasts.folderUpdateFailedMessage");
        toast.error(t("library.page.toasts.folderUpdateFailedTitle"), { description: message });
        throw err instanceof Error ? err : new Error(message);
      }
    },
    [t, upsertFolder]
  );

  const handleDeleteFolder = useCallback(
    async (id: string) => {
      try {
        await deleteLibraryFolder({ id });
        removeFolder(id);
        clearFolderAssociations(id);
        if (activeFolderId === id) {
          setActiveFolderId("all");
        }
        toast.success(t("library.page.toasts.folderDeleted"));
      } catch (err) {
        const message = err instanceof Error ? err.message : t("library.page.toasts.folderDeleteFailedMessage");
        toast.error(t("library.page.toasts.folderDeleteFailedTitle"), { description: message });
        throw err instanceof Error ? err : new Error(message);
      }
    },
    [activeFolderId, clearFolderAssociations, removeFolder, t]
  );

  const handleFolderAssociation = useCallback(
    async (folderId: string | null) => {
      if (folderDialogEntries.length === 0) {
        throw new Error(t("library.page.errors.noSelection"));
      }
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
            const rawKind = response.folderKind ?? "mixed";
            const resolvedKind: LibraryFolder["kind"] =
              rawKind === "audio" || rawKind === "video" || rawKind === "mixed" ? rawKind : "mixed";
            const timestamp = new Date().toISOString();
            upsertFolder({
              id: response.folderId,
              name: response.folderName,
              path: response.folderPath ?? "",
              kind: resolvedKind,
              createdAt: response.folderCreatedAt ?? timestamp,
              updatedAt: response.folderUpdatedAt ?? timestamp
            });
            upsertEntry({
              ...entry,
              path: response.resolvedPath ?? entry.path,
              folderId: response.folderId ?? undefined,
              folderName: response.folderName ?? undefined,
              folderPath: response.folderPath ?? undefined,
              folderKind: resolvedKind
            });
            lastSuccessName = response.folderName ?? null;
          } else {
            upsertEntry({
              ...entry,
              path: response.resolvedPath ?? entry.path,
              folderId: undefined,
              folderName: undefined,
              folderPath: undefined,
              folderKind: undefined
            });
          }
        }

        toast.success(
          folderId
            ? t("library.page.toasts.folderAssociationSuccess", {
                name: lastSuccessName ?? t("library.page.labels.folder", { defaultValue: "Folder" })
              })
            : t("library.page.toasts.folderDetached")
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : t("library.page.toasts.folderAssociationFailedMessage");
        toast.error(t("library.page.toasts.folderAssociationFailedTitle"), { description: message });
        throw err instanceof Error ? err : new Error(message);
      }
    },
    [folderDialogEntries, t, upsertEntry, upsertFolder]
  );

  const handleOpenPlaylistDialog = useCallback(
    (entry: LibraryEntry) => {
      setSelectedIds((prev) => (prev.includes(entry.id) ? prev : [entry.id]));
      setPrimarySelectedId((prev) => prev ?? entry.id);
      setPlaylistDialogSelection([entry.id]);
    },
    []
  );

  const handleOpenPlaylistDialogForSelection = useCallback(() => {
    if (selectedIds.length === 0) {
      return;
    }
    setPlaylistDialogSelection(Array.from(new Set(selectedIds)));
    setPrimarySelectedId((prev) => prev ?? selectedIds[0]);
    setContextMenu(null);
  }, [selectedIds]);

  const handleOpenFolderDialog = useCallback(
    (entry: LibraryEntry) => {
      setSelectedIds((prev) => (prev.includes(entry.id) ? prev : [entry.id]));
      setPrimarySelectedId((prev) => prev ?? entry.id);
      setFolderDialogSelection([entry.id]);
    },
    []
  );

  const handleOpenFolderDialogForSelection = useCallback(() => {
    if (selectedIds.length === 0) {
      return;
    }
    setFolderDialogSelection(Array.from(new Set(selectedIds)));
    setPrimarySelectedId((prev) => prev ?? selectedIds[0]);
    setContextMenu(null);
  }, [selectedIds]);

  const handleOpenConvertDialog = useCallback((entry: LibraryEntry) => {
    setConvertDialogEntry(entry);
  }, []);

  const handleCancelConversion = useCallback(
    async (id: string) => {
      try {
        await cancelConversion(id);
      } catch (err) {
        const message = err instanceof Error ? err.message : t("library.page.toasts.cancelFailedMessage");
        toast.error(t("library.page.toasts.cancelFailed"), { description: message });
        throw err instanceof Error ? err : new Error(message);
      }
    },
    [cancelConversion, t]
  );

  const handleCreatePlaylist = useCallback(
    (name: string) => {
      const id = createPlaylist(name);
      if (primarySelectedId) {
        addPlaylistItem(id, primarySelectedId);
      }
      void syncPlaylists();
    },
    [addPlaylistItem, createPlaylist, primarySelectedId, syncPlaylists]
  );

  const handleRenamePlaylist = useCallback(
    (id: string, name: string) => {
      renamePlaylist(id, name);
      void syncPlaylists();
    },
    [renamePlaylist, syncPlaylists]
  );

  const handleDeletePlaylist = useCallback(
    (id: string) => {
      deletePlaylist(id);
      void syncPlaylists();
    },
    [deletePlaylist, syncPlaylists]
  );

  const hasAnyItems = items.length > 0;
  const activeId = currentId ?? null;

  useEffect(() => {
    if (!onRightPaneChange) {
      return;
    }
    const pane = (
      <NowPlayingPanel
        items={items}
        selectedId={primarySelectedId}
        onRequestPlay={handlePlay}
        onPause={handlePause}
      />
    );
    onRightPaneChange(pane);
    return () => onRightPaneChange(null);
  }, [handlePause, handlePlay, items, onRightPaneChange, primarySelectedId]);

  useEffect(() => {
    onPrimarySelectionChange?.(primarySelectedId);
  }, [onPrimarySelectionChange, primarySelectedId]);

  const selectionCount = selectedIds.length;
  const contextMenuNode =
    contextMenu && typeof document !== "undefined"
      ? (() => {
          const estimatedWidth = 224;
          const estimatedHeight = 160;
          const padding = 12;
          let posX = contextMenu.x;
          let posY = contextMenu.y;
          if (typeof window !== "undefined") {
            const viewportWidth = window.innerWidth;
            const viewportHeight = window.innerHeight;
            if (posX + estimatedWidth > viewportWidth - padding) {
              posX = Math.max(padding, viewportWidth - estimatedWidth - padding);
            }
            if (posY + estimatedHeight > viewportHeight - padding) {
              posY = Math.max(padding, viewportHeight - estimatedHeight - padding);
            }
          }
          const selectionLabel =
            selectionCount === 1
              ? t("library.page.context.singleSelection", {
                  defaultValue: "1 item selected"
                })
              : t("library.page.context.multiSelection", {
                  count: selectionCount,
                  defaultValue: "{{count}} items selected"
                });
          return createPortal(
            <div
              className="fixed inset-0 z-50"
              onContextMenu={(event) => event.preventDefault()}
              onClick={() => setContextMenu(null)}
            >
              <div
                role="menu"
                className="absolute min-w-[220px] rounded-2xl border border-emerald/20 bg-white/95 p-2 text-sm text-ink shadow-2xl backdrop-blur"
                style={{ top: posY, left: posX }}
                onClick={(event) => event.stopPropagation()}
              >
                <p className="px-3 py-2 text-xs font-semibold uppercase tracking-wide text-emerald/60">
                  {selectionLabel}
                </p>
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    handleOpenPlaylistDialogForSelection();
                  }}
                  className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-sm text-ink transition hover:bg-mint/30"
                >
                  <ListMusic className="h-4 w-4 text-emerald/80" strokeWidth={2.2} />
                  {t("library.actions.associatePlaylist")}
                </button>
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    handleOpenFolderDialogForSelection();
                  }}
                  className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-sm text-ink transition hover:bg-mint/30"
                >
                  <FolderPlus className="h-4 w-4 text-emerald/80" strokeWidth={2.2} />
                  {t("library.actions.associateFolder")}
                </button>
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    void handleDelete(selectedIds);
                    setContextMenu(null);
                  }}
                  className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-sm text-coral transition hover:bg-coral/10"
                >
                  <Trash2 className="h-4 w-4" strokeWidth={2.2} />
                  {t("library.actions.delete")}
                </button>
              </div>
            </div>,
            document.body
          );
        })()
      : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-1 min-h-0 flex-col pb-0">
        <header className="sticky top-0 z-10 shrink-0 space-y-3 rounded-[26px] border border-white/40 bg-[linear-gradient(180deg,rgba(255,255,255,0.88),rgba(248,243,231,0.75))] p-4 shadow-card backdrop-blur-xl">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              {([
                ["all", t("library.filters.kind.all", { defaultValue: "Tous" })],
                ["audio", t("library.filters.kind.audio", { defaultValue: "Musiques" })],
                ["video", t("library.filters.kind.video", { defaultValue: "Vidéos" })]
              ] as Array<[typeof kindFilter, string]>).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setKindFilter(value)}
                  className={cn(
                    "rounded-full border px-4 py-2 text-sm font-semibold transition",
                    kindFilter === value
                      ? "border-emerald bg-emerald text-white"
                      : "border-emerald/15 bg-white/85 text-emerald hover:border-emerald/30 hover:bg-mint/25"
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="flex min-w-[240px] flex-1 items-center gap-3 rounded-[22px] border border-emerald/15 bg-white/85 px-4 py-2.5 sm:max-w-[360px]">
              <Search className="h-4 w-4 shrink-0 text-emerald/55" strokeWidth={2.2} />
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                type="search"
                placeholder={t("library.list.search.placeholder")}
                className="w-full bg-transparent text-sm text-ink outline-none placeholder:text-ink/35"
                aria-label={t("library.list.search.ariaLabel")}
              />
            </div>

            {activeConversions.length > 0 ? (
              <button
                type="button"
                onClick={() => setShowConversionProgress(true)}
                className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-full border border-emerald/30 bg-mint/40 px-4 text-xs font-semibold uppercase tracking-[0.16em] text-emerald transition hover:border-emerald/50 hover:bg-mint/55"
              >
                <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2.4} />
                {t("library.page.actions.activeConversions")}
                <span className="rounded-full bg-emerald px-1.5 py-0.5 text-[10px] font-semibold text-white">
                  {activeConversions.length}
                </span>
              </button>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <PlaylistFilterButton
              playlists={playlists}
              activePlaylistId={activePlaylistId}
              onChange={setActivePlaylistId}
            />
            <FolderFilterButton
              folders={folders}
              activeFolderId={activeFolderId}
              onChange={setActiveFolderId}
            />
            <CompactFilterSelect
              value={formatFilter}
              onChange={setFormatFilter}
              placeholder={t("library.filters.formatPlaceholder", {
                defaultValue: "Format"
              })}
              allLabel={t("library.list.filters.formatAll")}
              options={formatOptions.map((option) => ({
                value: option,
                label: option.toUpperCase()
              }))}
            />
            <CompactFilterSelect
              value={sourceFilter}
              onChange={setSourceFilter}
              placeholder={t("library.filters.sourcePlaceholder", {
                defaultValue: "Sources"
              })}
              allLabel={t("library.list.filters.sourceAll")}
              options={sourceOptions.map((option) => ({
                value: option,
                label: resolveSourceDisplay(option as LibraryEntry["source"], null)
              }))}
            />
            <button
              type="button"
              onClick={() => setShowPlaylistDialog(true)}
              className="inline-flex h-10 shrink-0 items-center justify-center rounded-full border border-emerald/20 bg-white/85 px-4 text-sm font-semibold text-emerald transition hover:border-emerald/35 hover:bg-mint/25"
            >
              {t("library.page.actions.managePlaylists")}
            </button>
            <button
              type="button"
              onClick={() => setShowFolderDialog(true)}
              className="inline-flex h-10 shrink-0 items-center justify-center rounded-full border border-emerald/20 bg-white/85 px-4 text-sm font-semibold text-emerald transition hover:border-emerald/35 hover:bg-mint/25"
            >
              {t("library.page.actions.manageFolders")}
            </button>
          </div>
        </header>

        <div className="mt-4 flex flex-1 min-h-0 flex-col space-y-4">
          {error ? (
            <div className="shrink-0 rounded-[24px] border border-coral/30 bg-coral/10 px-4 py-3 text-sm text-coral">
              {error}
            </div>
          ) : null}
          <div className="flex-1 min-h-0 overflow-hidden">
            <LibraryList
              items={visibleItems}
              hasAnyItems={hasAnyItems}
              selectedIds={selectedIds}
              primarySelectedId={primarySelectedId}
              activeId={activeId}
              isPlaying={isPlaying}
              onItemClick={(entry, event) => {
                event.preventDefault();
                handleSelect(entry, event);
              }}
              onItemContextMenu={handleContextMenu}
              onPlay={handlePlay}
              onPause={handlePause}
              onRequestPlaylist={handleOpenPlaylistDialog}
              onRequestFolder={handleOpenFolderDialog}
              onRequestConvert={handleOpenConvertDialog}
              onDeleteEntry={(entry) => handleDelete([entry.id])}
            />
          </div>
        </div>
      </div>

      <PlaylistManagerDialog
        open={showPlaylistDialog}
        onOpenChange={setShowPlaylistDialog}
        playlists={playlists}
        entriesById={entriesById}
        onCreate={handleCreatePlaylist}
        onRename={handleRenamePlaylist}
        onDelete={handleDeletePlaylist}
      />

      <FolderManagerDialog
        open={showFolderDialog}
        onOpenChange={setShowFolderDialog}
        folders={folders}
        defaultPaths={defaultPaths}
        onCreate={handleCreateFolder}
        onUpdate={handleUpdateFolder}
        onDelete={handleDeleteFolder}
      />

      <ConversionDialog
        open={convertDialogEntry !== null}
        entry={convertDialogEntry}
        defaultPaths={defaultPaths ?? undefined}
        onOpenChange={(value) => {
          if (!value) {
            setConvertDialogEntry(null);
          }
        }}
        onSuccess={() => {
          refreshConversions().catch((err) => console.error("library: conversion refresh failed", err));
          void refreshLibraryData();
        }}
      />

      <ConversionProgressDialog
        open={showConversionProgress}
        onOpenChange={setShowConversionProgress}
        jobs={conversionJobs}
        onCancel={handleCancelConversion}
      />

      <PlaylistAssociationDialog
        open={Boolean(playlistDialogSelection && playlistDialogEntries.length > 0)}
        onOpenChange={(value) => {
          if (!value) {
            setPlaylistDialogSelection(null);
          }
        }}
        playlists={playlists}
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
        defaultPaths={defaultPaths}
        onConfirm={handleFolderAssociation}
        onCreate={handleCreateFolder}
      />
      {contextMenuNode}
    </div>
  );
}
