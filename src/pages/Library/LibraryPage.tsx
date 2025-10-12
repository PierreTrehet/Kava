import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { convertFileSrc } from "@tauri-apps/api/tauri";
import { platform as detectPlatform } from "@tauri-apps/api/os";
import { toast } from "sonner";
import { PlaylistFilterButton } from "@/components/library/PlaylistFilterButton";
import { LibraryList } from "./LibraryList";
import { LibraryPlayerPane } from "./LibraryPlayerPane";
import { PlaylistManagerDialog } from "./PlaylistManagerDialog";
import { PlaylistAssociationDialog } from "@/components/associations/PlaylistAssociationDialog";
import { FolderAssociationDialog } from "@/components/associations/FolderAssociationDialog";
import { FolderManagerDialog } from "@/components/associations/FolderManagerDialog";
import { ConversionDialog } from "@/components/conversion/ConversionDialog";
import {
  fetchLibraryItems,
  fetchLibraryPlaylists,
  removeLibraryItems,
  saveLibraryPlaylists,
  type LibraryItemDTO,
  type LibraryPlaylistDTO
} from "./ipc";
import { playerLoad, playerPause, playerPlay, playerPrepareHtml5 } from "./player-ipc";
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
import { readBinaryFile } from "@tauri-apps/api/fs";

const mapDtoToEntry = (item: LibraryItemDTO): LibraryEntry => ({
  id: item.id,
  videoId: item.videoId ?? item.id,
  source: (item.source?.toLowerCase() as LibraryEntry["source"]) ?? "unknown",
  kind: item.kind,
  title: item.title,
  uploader: item.uploader,
  licenseLabel: item.licenseLabel ?? undefined,
  path: item.path,
  artworkPath: item.artworkPath ?? undefined,
  durationSec: item.durationSec ?? undefined,
  sizeBytes: item.sizeBytes ?? undefined,
  createdAt: item.createdAt,
  playlistId: item.playlistId ?? undefined,
  playlistName: item.playlistName ?? undefined,
  folderId: item.folderId ?? undefined,
  folderName: item.folderName ?? undefined,
  folderPath: item.folderPath ?? undefined,
  folderKind: item.folderKind ?? undefined
});

const mapPlaylistDtoToEntry = (playlist: LibraryPlaylistDTO): Playlist => ({
  id: playlist.id,
  name: playlist.name,
  itemIds: playlist.itemIds,
  createdAt: playlist.createdAt,
  updatedAt: playlist.updatedAt
});

type LibraryPageProps = {
  onRightPaneChange?: (node: ReactNode | null) => void;
};

export function LibraryPage({ onRightPaneChange }: LibraryPageProps) {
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
  const removeConversion = useConversionStore((state) => state.remove);

  const {
    currentId,
    status,
    engine,
    load,
    setQueue,
    play,
    pause,
    applySnapshot,
    setProgress,
    setDuration,
    setStatus,
    htmlElement,
    volume
  } = usePlayerStore((state) => ({
    currentId: state.currentId,
    status: state.status,
    engine: state.engine,
    load: state.load,
    setQueue: state.setQueue,
    play: state.play,
    pause: state.pause,
    applySnapshot: state.applySnapshot,
    setProgress: state.setProgress,
    setDuration: state.setDuration,
    setStatus: state.setStatus,
    htmlElement: state.htmlElement,
    volume: state.volume
  }));

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [activePlaylistId, setActivePlaylistId] = useState<string | null>(null);
  const [activeFolderId, setActiveFolderId] = useState<string>("all");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [primarySelectedId, setPrimarySelectedId] = useState<string | null>(null);
  const [showPlaylistDialog, setShowPlaylistDialog] = useState(false);
  const [showFolderDialog, setShowFolderDialog] = useState(false);
  const [formatFilter, setFormatFilter] = useState<string>("all");
  const [sourceFilter, setSourceFilter] = useState<string>("all");

  const [preferVlc, setPreferVlc] = useState(false);
  const [vlcForced, setVlcForced] = useState(false);
  const [playlistDialogEntry, setPlaylistDialogEntry] = useState<LibraryEntry | null>(null);
  const [folderDialogEntry, setFolderDialogEntry] = useState<LibraryEntry | null>(null);
  const [convertDialogEntry, setConvertDialogEntry] = useState<LibraryEntry | null>(null);
  const [defaultPaths, setDefaultPaths] = useState<DefaultDownloadPaths | null>(null);

  useEffect(() => {
    detectPlatform()
      .then((value) => {
        setPreferVlc(value.toLowerCase().includes("win"));
      })
      .catch(() => {
        setPreferVlc(false);
      });
  }, []);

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
    const cache = objectUrlCache.current;
    return () => {
      cache.forEach((url) => URL.revokeObjectURL(url));
      cache.clear();
    };
  }, []);

  useEffect(() => {
    if (playlistDialogEntry) {
      const exists = items.some((entry) => entry.id === playlistDialogEntry.id);
      if (!exists) {
        setPlaylistDialogEntry(null);
      }
    }
  }, [items, playlistDialogEntry]);

  useEffect(() => {
    if (folderDialogEntry) {
      const exists = items.some((entry) => entry.id === folderDialogEntry.id);
      if (!exists) {
        setFolderDialogEntry(null);
      }
    }
  }, [items, folderDialogEntry]);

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

  const refreshLibraryData = useCallback(
    async (withSpinner = false) => {
      if (withSpinner) {
        setLoading(true);
      }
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
        setError("Impossible de charger la bibliothèque.");
      } finally {
        if (withSpinner) {
          setLoading(false);
        }
      }
    },
    [setError, setFolders, setItems, setPlaylists]
  );

  useEffect(() => {
    void refreshLibraryData(true);
  }, [refreshLibraryData]);

  const modalRefreshReady = useRef(false);
  useEffect(() => {
    if (!modalRefreshReady.current) {
      modalRefreshReady.current = true;
      return;
    }
    void refreshLibraryData(false);
  }, [
    showPlaylistDialog,
    showFolderDialog,
    playlistDialogEntry,
    folderDialogEntry,
    convertDialogEntry,
    refreshLibraryData
  ]);

  const filteredByPlaylist = useMemo(() => {
    if (!activePlaylistId) {
      return items;
    }
    const playlist = playlists.find((entry) => entry.id === activePlaylistId);
    if (!playlist) {
      return items;
    }
    const allowed = new Set(playlist.itemIds);
    return items.filter((entry) => allowed.has(entry.id));
  }, [items, playlists, activePlaylistId]);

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

  const visibleItems = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) {
      return filteredByCriteria;
    }
    return filteredByCriteria.filter((entry) => {
      const haystack = `${entry.title} ${entry.uploader}`.toLowerCase();
      return haystack.includes(term);
    });
  }, [filteredByCriteria, search]);

  const queueIds = useMemo(() => visibleItems.map((entry) => entry.id), [visibleItems]);

  const activeConversions = useMemo(
    () => conversionJobs.filter((job) => job.status === "queued" || job.status === "running"),
    [conversionJobs]
  );

  const completedConversions = useMemo(
    () => conversionJobs.filter((job) => job.status === "done" || job.status === "error"),
    [conversionJobs]
  );
  const conversionTasks = useRef<Map<string, Promise<string>>>(new Map());
  const conversionCache = useRef<Map<string, string>>(new Map());
  const objectUrlCache = useRef<Map<string, string>>(new Map());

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
      await refreshLibraryData(false);
    } catch (error) {
      console.error("library: persist playlists failed", error);
      toast.error("Impossible d'enregistrer les playlists.");
    }
  }, [persistPlaylists, refreshLibraryData]);

  const guessMime = useCallback((path: string, kind: LibraryEntry["kind"]): string => {
    const ext = path.split(".").pop()?.toLowerCase();
    if (ext) {
      switch (ext) {
        case "mp3":
          return "audio/mpeg";
        case "wav":
          return "audio/wav";
        case "flac":
          return "audio/flac";
        case "ogg":
        case "oga":
          return "audio/ogg";
        case "webm":
          return "video/webm";
        case "mp4":
        case "m4a":
          return kind === "audio" ? "audio/mp4" : "video/mp4";
        case "mkv":
          return "video/x-matroska";
        default:
          break;
      }
    }
    return kind === "video" ? "video/mp4" : "audio/mpeg";
  }, []);

  const resolveMediaUrl = useCallback(
    async (path: string, kind: LibraryEntry["kind"]) => {
      const cached = objectUrlCache.current.get(path);
      if (cached) {
        return cached;
      }

      try {
        const data = await readBinaryFile(path);
        const buffer = data instanceof Uint8Array ? data : new Uint8Array(data);
        const mime = guessMime(path, kind);
        const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
        const blob = new Blob([arrayBuffer], { type: mime });
        const url = URL.createObjectURL(blob);
        objectUrlCache.current.set(path, url);
        return url;
      } catch (error) {
        console.warn("library: unable to read media file", error);
        try {
          const fallback = convertFileSrc(path);
          return fallback;
        } catch (convertError) {
          console.warn("library: unable to convert media path", convertError);
        }
        return path;
      }
    },
    [guessMime]
  );

  const convertForHtml5 = useCallback(
    async (entry: LibraryEntry) => {
      if (!entry.path) {
        throw new Error("Chemin de fichier manquant");
      }

      const cached = conversionCache.current.get(entry.id);
      if (cached) {
        return cached;
      }

      if (conversionTasks.current.has(entry.id)) {
        return conversionTasks.current.get(entry.id)!;
      }

      const task = (async () => {
        const toastId = `convert-${entry.id}`;
        toast.loading("Préparation de la vidéo…", { id: toastId, description: entry.title });
        try {
          const response = await playerPrepareHtml5(entry.path, entry.id);
          if (response.fresh) {
            toast.success("Vidéo prête pour la lecture", { id: toastId, description: entry.title });
          } else {
            toast.dismiss(toastId);
          }
          conversionCache.current.set(entry.id, response.path);
          return response.path;
        } catch (error) {
          toast.error("Conversion impossible", {
            id: toastId,
            description:
              error instanceof Error ? error.message : "ffmpeg n'a pas pu préparer la vidéo pour le lecteur intégré."
          });
          conversionCache.current.delete(entry.id);
          throw error;
        }
      })();

      conversionTasks.current.set(entry.id, task);
      try {
        return await task;
      } finally {
        conversionTasks.current.delete(entry.id);
      }
    },
    []
  );

  const fallbackToHtml5 = useCallback(
    async (entry: LibraryEntry) => {
      if (!entry.path) {
        return false;
      }
      if (!htmlElement) {
        toast.error("Lecteur intégré indisponible", {
          description: "Impossible de préparer la lecture HTML5."
        });
        return false;
      }

      const source = await resolveMediaUrl(entry.path, entry.kind);
      try {
        htmlElement.pause();
      } catch (error) {
        console.warn("library: pause before fallback failed", error);
      }

      htmlElement.src = source;
      // reset state before loading new media
      try {
        htmlElement.load();
      } catch (error) {
        console.warn("library: html5 load reset failed", error);
      }

      htmlElement.currentTime = 0;
      htmlElement.volume = Math.min(Math.max(volume, 0), 1);

      setQueue(queueIds);
      load(entry.id, queueIds, "html5");
      setProgress(0);
      setDuration(entry.durationSec ?? 0);

      try {
        await htmlElement.play();
        play();
        toast.info("Lecture via le lecteur intégré");
        return true;
      } catch (error) {
        console.warn("library: native html5 playback failed", error);

        try {
          const convertedPath = await convertForHtml5(entry);
          const convertedSource = await resolveMediaUrl(convertedPath, "video");
          htmlElement.src = convertedSource;
          htmlElement.currentTime = 0;
          htmlElement.volume = Math.min(Math.max(volume, 0), 1);
          try {
            htmlElement.load();
          } catch (loadError) {
            console.warn("library: html5 load reset failed after conversion", loadError);
          }
          await htmlElement.play();
          play();
          toast.success("Lecture via conversion automatique");
          return true;
        } catch (conversionError) {
          console.error("library: html5 fallback conversion failed", conversionError);
          if (preferVlc) {
            setVlcForced(true);
          }
        }

        toast.error("Lecture HTML5 impossible", {
          description:
            "Installez les codecs système (GStreamer plugins good/bad/libav) ou utilisez l'ouverture externe pour lire cette vidéo."
        });
        return false;
      }
    },
    [convertForHtml5, htmlElement, load, play, preferVlc, queueIds, resolveMediaUrl, setDuration, setProgress, setQueue, volume]
  );

  const handleSelect = useCallback((entry: LibraryEntry) => {
    setPrimarySelectedId(entry.id);
    setSelectedIds([entry.id]);
  }, []);

const handleContextMenu = useCallback((entry: LibraryEntry, event: ReactMouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    setPrimarySelectedId(entry.id);
    setSelectedIds([entry.id]);
  }, []);

  const markSelection = useCallback(
    (entry: LibraryEntry) => {
      setPrimarySelectedId(entry.id);
      setSelectedIds([entry.id]);
    },
    []
  );

  const playViaVlc = useCallback(
    async (entry: LibraryEntry) => {
      try {
        setQueue(queueIds);
        load(entry.id, queueIds);
        const snapshot = await playerLoad(entry.path, entry.kind);
        applySnapshot(snapshot);
        const playingSnapshot = await playerPlay();
        applySnapshot(playingSnapshot);
        play();
        return true;
      } catch (err) {
        console.error("library: libVLC play failed", err);
        setStatus("idle");
        return false;
      }
    },
    [applySnapshot, load, play, queueIds, setQueue, setStatus]
  );

  const handlePlay = useCallback(
    async (entry: LibraryEntry) => {
      let attemptedVlc = false;
      try {
        if (!entry.path) {
          toast.error("Fichier introuvable", {
            description: "Le fichier n'est plus disponible sur votre disque."
          });
          return;
        }
        const shouldUseVlc = vlcForced || preferVlc || entry.kind !== "video";
        if (!shouldUseVlc && entry.kind === "video") {
          const htmlOk = await fallbackToHtml5(entry);
          if (htmlOk) {
            markSelection(entry);
            return;
          }
        }

        let vlcOk = false;
        if (vlcForced || preferVlc) {
          attemptedVlc = true;
          vlcOk = await playViaVlc(entry);
          if (vlcOk) {
            markSelection(entry);
            return;
          }
        }

        toast.error("Lecture impossible", {
          description: attemptedVlc
            ? "libVLC n'a pas pu lire ce fichier. Vérifiez votre installation VLC."
            : "Le lecteur intégré n'a pas les codecs requis. Installez GStreamer (gst-libav, gst-plugins-bad)."
        });
      } catch (err) {
        console.error("library: play failed", err);
        pause();
        toast.error("Lecture impossible", {
          description: attemptedVlc || vlcForced || preferVlc || entry.kind !== "video"
            ? "libVLC n'a pas pu lire ce fichier. Vérifiez votre installation VLC."
            : "Le lecteur intégré n'a pas les codecs requis. Installez GStreamer (gst-libav, gst-plugins-bad)."
        });
      }
    },
    [fallbackToHtml5, markSelection, pause, playViaVlc, preferVlc, vlcForced]
  );

  const handlePause = useCallback(async () => {
    try {
      if (engine === "html5") {
        const element = htmlElement;
        if (element) {
          element.pause();
        }
        pause();
        return;
      }
      const snapshot = await playerPause();
      applySnapshot(snapshot);
      pause();
    } catch (err) {
      console.error("library: pause failed", err);
    }
  }, [applySnapshot, engine, htmlElement, pause]);

  const handleDelete = useCallback(
    async (ids: string[]) => {
      if (ids.length === 0) {
        return;
      }
      try {
        await removeLibraryItems(ids, true);
        removeMany(ids);
        removeItemsFromPlaylists(ids);
        await syncPlaylists();
        setSelectedIds((prev) => prev.filter((id) => !ids.includes(id)));
        if (primarySelectedId && ids.includes(primarySelectedId)) {
          setPrimarySelectedId(null);
        }
      } catch (err) {
        console.error("library: delete failed", err);
        toast.error("Impossible de supprimer le média");
      }
    },
    [primarySelectedId, removeItemsFromPlaylists, removeMany, syncPlaylists]
  );

  const handleQuickCreatePlaylist = useCallback(
    async (name: string) => {
      const trimmed = name.trim();
      if (!trimmed) {
        throw new Error("Nom de playlist requis.");
      }
      const id = createPlaylist(trimmed);
      try {
        await syncPlaylists();
        toast.success(`Playlist ${trimmed} créée`);
        return { id, name: trimmed };
      } catch (err) {
        deletePlaylist(id);
        const message = err instanceof Error ? err.message : "Création de la playlist impossible.";
        toast.error("Impossible de créer la playlist", { description: message });
        throw err instanceof Error ? err : new Error(message);
      }
    },
    [createPlaylist, deletePlaylist, syncPlaylists]
  );

  const handlePlaylistAssociation = useCallback(
    async (playlistId: string | null) => {
      const entry = playlistDialogEntry;
      if (!entry) {
        throw new Error("Aucun média sélectionné.");
      }
      try {
        const response = await setDownloadPlaylist({ id: entry.id, playlistId: playlistId ?? null });
        const label = playlistId
          ? response.playlistName ??
            playlists.find((playlist) => playlist.id === (playlistId ?? ""))?.name ??
            "Playlist"
          : null;
        toast.success(playlistId ? `Associé à la playlist ${label}` : "Playlist dissociée");
        upsertEntry({
          ...entry,
          playlistId: response.playlistId ?? undefined,
          playlistName: response.playlistName ?? undefined
        });
        const latest = await fetchLibraryPlaylists();
        setPlaylists(latest.map(mapPlaylistDtoToEntry));
      } catch (err) {
        const message = err instanceof Error ? err.message : "Association playlist impossible.";
        toast.error("Association impossible", { description: message });
        throw err instanceof Error ? err : new Error(message);
      }
    },
    [playlistDialogEntry, playlists, setPlaylists, upsertEntry]
  );

  const handleCreateFolder = useCallback(
    async ({ name, kind, path }: { name: string; kind: "audio" | "video" | "mixed"; path: string }) => {
      try {
        const record = await createLibraryFolder({ name, kind, path });
        upsertFolder(record);
        toast.success(`Dossier ${record.name} prêt`);
        return record;
      } catch (err) {
        const message = err instanceof Error ? err.message : "Création du dossier impossible.";
        toast.error("Impossible de créer le dossier", { description: message });
        throw err instanceof Error ? err : new Error(message);
      }
    },
    [upsertFolder]
  );

  const handleUpdateFolder = useCallback(
    async ({ id, name, kind, path }: { id: string; name: string; kind: "audio" | "video" | "mixed"; path: string }) => {
      try {
        const record = await updateLibraryFolder({ id, name, kind, path });
        upsertFolder(record);
        toast.success(`Dossier ${record.name} mis à jour`);
        return record;
      } catch (err) {
        const message = err instanceof Error ? err.message : "Mise à jour du dossier impossible.";
        toast.error("Impossible de modifier le dossier", { description: message });
        throw err instanceof Error ? err : new Error(message);
      }
    },
    [upsertFolder]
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
        toast.success("Dossier supprimé");
      } catch (err) {
        const message = err instanceof Error ? err.message : "Suppression du dossier impossible.";
        toast.error("Suppression impossible", { description: message });
        throw err instanceof Error ? err : new Error(message);
      }
    },
    [activeFolderId, clearFolderAssociations, removeFolder]
  );

  const handleFolderAssociation = useCallback(
    async (folderId: string | null) => {
      const entry = folderDialogEntry;
      if (!entry) {
        throw new Error("Aucun média sélectionné.");
      }
      try {
        const response = await setDownloadFolder({ id: entry.id, folderId: folderId ?? null });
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
          toast.success(`Associé au dossier ${response.folderName}`);
        } else {
          upsertEntry({
            ...entry,
            path: response.resolvedPath ?? entry.path,
            folderId: undefined,
            folderName: undefined,
            folderPath: undefined,
            folderKind: undefined
          });
          toast.success("Dossier dissocié");
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : "Association dossier impossible.";
        toast.error("Association impossible", { description: message });
        throw err instanceof Error ? err : new Error(message);
      }
    },
    [folderDialogEntry, upsertEntry, upsertFolder]
  );

  const handleOpenPlaylistDialog = useCallback((entry: LibraryEntry) => {
    setPlaylistDialogEntry(entry);
  }, []);

  const handleOpenFolderDialog = useCallback((entry: LibraryEntry) => {
    setFolderDialogEntry(entry);
  }, []);

  const handleOpenConvertDialog = useCallback((entry: LibraryEntry) => {
    setConvertDialogEntry(entry);
  }, []);

  const handleOpenFolderPath = useCallback(async (path: string) => {
    try {
      const result = await openPath(path);
      if (!result.ok) {
        throw new Error("OPEN_FAILED");
      }
    } catch (err) {
      console.error("library: open folder path failed", err);
      toast.error("Impossible d'ouvrir le dossier");
    }
  }, []);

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

  const entriesById = useMemo(() => {
    return items.reduce<Record<string, LibraryEntry>>((acc, entry) => {
      acc[entry.id] = entry;
      return acc;
    }, {});
  }, [items]);

  const hasAnyItems = items.length > 0;
  const activeId = currentId ?? null;

  useEffect(() => {
    if (!onRightPaneChange) {
      return;
    }
    const pane = (
      <LibraryPlayerPane items={visibleItems} selectedId={primarySelectedId} onRequestPlay={handlePlay} />
    );
    onRightPaneChange(pane);
    return () => onRightPaneChange(null);
  }, [handlePlay, onRightPaneChange, primarySelectedId, visibleItems]);

  return (
    <div className="flex min-h-0 flex-col">
      <header className="sticky top-0 z-10 shrink-0 space-y-4 rounded-3xl bg-white/70 p-6 shadow-soft backdrop-blur supports-[backdrop-filter]:bg-white/60">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-3">
              <h2 className="text-3xl font-semibold text-ink">Bibliothèque</h2>
              <span className="text-sm text-emerald/60">
                {loading ? "Chargement..." : `${visibleItems.length} éléments`}
              </span>
            </div>
            <p className="text-sm text-ink/60">Retrouvez vos téléchargements précédents.</p>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-end sm:gap-4">
            <div className="flex items-center gap-3">
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                type="search"
                placeholder="Rechercher un titre ou un artiste"
                className="w-full sm:w-[360px] lg:w-[460px] rounded-2xl border border-emerald/20 bg-white px-4 py-3 text-sm text-ink outline-none transition focus:border-emerald/40 focus:ring-2 focus:ring-emerald/20"
              />
              <PlaylistFilterButton
                playlists={playlists}
                activePlaylistId={activePlaylistId}
                onChange={setActivePlaylistId}
              />
              <select
                value={activeFolderId}
                onChange={(event) => setActiveFolderId(event.target.value)}
                className="rounded-2xl border border-emerald/20 bg-white px-3 py-2 text-sm text-ink outline-none transition focus:border-emerald/40 focus:ring-2 focus:ring-emerald/20"
              >
                <option value="all">Tous les dossiers</option>
                <option value="__none">Sans dossier</option>
                {folders.map((folder) => (
                  <option key={folder.id} value={folder.id}>
                    {folder.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => setShowPlaylistDialog(true)}
                className="rounded-full border border-emerald/30 px-3 py-1.5 text-xs font-semibold text-emerald transition hover:border-emerald/50 hover:bg-mint/20"
              >
                Gérer les playlists
              </button>
              <button
                type="button"
                onClick={() => setShowFolderDialog(true)}
                className="rounded-full border border-emerald/30 px-3 py-1.5 text-xs font-semibold text-emerald transition hover:border-emerald/50 hover:bg-mint/20"
              >
                Gérer les dossiers
              </button>
            </div>
          </div>
        </div>
      </header>

      {activeConversions.length > 0 ? (
        <section className="mt-4 space-y-2">
          <h3 className="text-sm font-semibold text-ink">Conversions en cours</h3>
          <div className="space-y-2">
            {activeConversions.map((job) => {
              const label = job.output_path ?? job.desired_path;
              const progress = Math.round(job.progress ?? 0);
              return (
                <div
                  key={job.id}
                  className="flex items-center justify-between rounded-2xl border border-emerald/20 bg-mint/20 px-4 py-3 text-sm text-ink"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium" title={label}>
                      {label}
                    </p>
                    <p className="text-xs text-emerald/70">
                      {progress}% · {job.stage ?? job.status}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await cancelConversion(job.id);
                      } catch (err) {
                        const message = err instanceof Error ? err.message : String(err);
                        toast.error("Annulation impossible", { description: message });
                      }
                    }}
                    className="rounded-full border border-emerald/40 px-3 py-1 text-xs font-semibold text-emerald transition hover:border-emerald/60 hover:bg-mint/20"
                  >
                    Annuler
                  </button>
                </div>
              );
            })}
          </div>
      </section>
      ) : null}

      {completedConversions.length > 0 ? (
        <section className="mt-4 space-y-2">
          <h3 className="text-sm font-semibold text-ink">Conversions terminées</h3>
          <div className="space-y-2">
            {completedConversions.map((job) => {
              const label = job.output_path ?? job.desired_path;
              return (
                <div
                  key={job.id}
                  className="flex items-center justify-between rounded-2xl border border-emerald/20 bg-white px-4 py-3 text-sm text-ink"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium" title={label}>
                      {label}
                    </p>
                    <p className="text-xs text-emerald/60">
                      {job.status === "done" ? "Terminée" : "Erreur"}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await removeConversion(job.id);
                      } catch (err) {
                        const message = err instanceof Error ? err.message : String(err);
                        toast.error("Suppression impossible", { description: message });
                      }
                    }}
                    className="rounded-full border border-emerald/30 px-3 py-1 text-xs font-semibold text-emerald transition hover:border-emerald/50 hover:bg-mint/20"
                  >
                    Nettoyer
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      <section className="mt-4 rounded-[24px] border border-emerald/10 bg-white/70 p-4 shadow-soft md:p-6">
        <div className="w-full space-y-4">
          {error ? (
            <div className="rounded-2xl border border-coral/40 bg-coral/10 px-4 py-3 text-sm text-coral">{error}</div>
          ) : null}
          <LibraryList
            items={visibleItems}
            hasAnyItems={hasAnyItems}
            selectedIds={selectedIds}
            primarySelectedId={primarySelectedId}
            activeId={activeId}
            isPlaying={isPlaying}
            formatFilter={formatFilter}
            formatOptions={formatOptions}
            sourceFilter={sourceFilter}
            sourceOptions={sourceOptions}
            onFormatFilterChange={(value) => setFormatFilter(value)}
            onSourceFilterChange={(value) => setSourceFilter(value)}
            onItemClick={(entry, event) => {
              event.preventDefault();
              handleSelect(entry);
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
      </section>

      <div className="h-8" />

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
        onOpenFolder={handleOpenFolderPath}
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
          void refreshLibraryData(false);
        }}
      />

      <PlaylistAssociationDialog
        open={playlistDialogEntry !== null}
        onOpenChange={(value) => {
          if (!value) {
            setPlaylistDialogEntry(null);
          }
        }}
        playlists={playlists}
        currentPlaylistId={playlistDialogEntry?.playlistId ?? null}
        itemTitle={playlistDialogEntry?.title ?? playlistDialogEntry?.uploader}
        onConfirm={handlePlaylistAssociation}
        onCreate={handleQuickCreatePlaylist}
      />

      <FolderAssociationDialog
        open={folderDialogEntry !== null}
        onOpenChange={(value) => {
          if (!value) {
            setFolderDialogEntry(null);
          }
        }}
        folders={folders}
        currentFolderId={folderDialogEntry?.folderId ?? null}
        itemTitle={folderDialogEntry?.title ?? folderDialogEntry?.uploader}
        itemKind={folderDialogEntry?.kind ?? "audio"}
        defaultPaths={defaultPaths}
        onConfirm={handleFolderAssociation}
        onCreate={handleCreateFolder}
      />
    </div>
  );
}
