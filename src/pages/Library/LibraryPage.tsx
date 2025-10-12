import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { convertFileSrc } from "@tauri-apps/api/tauri";
import { platform as detectPlatform } from "@tauri-apps/api/os";
import { toast } from "sonner";
import { PlaylistFilterButton } from "@/components/library/PlaylistFilterButton";
import { LibraryList } from "./LibraryList";
import { LibraryPlayerPane } from "./LibraryPlayerPane";
import { PlaylistManagerDialog } from "./PlaylistManagerDialog";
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
  createdAt: item.createdAt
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
    removeMany
  } = useLibraryStore((state) => ({
    items: state.items,
    setItems: state.setItems,
    removeMany: state.removeMany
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
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [primarySelectedId, setPrimarySelectedId] = useState<string | null>(null);
  const [showPlaylistDialog, setShowPlaylistDialog] = useState(false);
  const [formatFilter, setFormatFilter] = useState<string>("all");
  const [sourceFilter, setSourceFilter] = useState<string>("all");

  const [preferVlc, setPreferVlc] = useState(false);
  const [vlcForced, setVlcForced] = useState(false);

  useEffect(() => {
    detectPlatform()
      .then((value) => {
        setPreferVlc(value === "windows");
      })
      .catch(() => {
        setPreferVlc(false);
      });
  }, []);

  useEffect(() => {
    const cache = objectUrlCache.current;
    return () => {
      cache.forEach((url) => URL.revokeObjectURL(url));
      cache.clear();
    };
  }, []);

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

  useEffect(() => {
    setLoading(true);
    Promise.all([fetchLibraryItems(), fetchLibraryPlaylists()])
      .then(([records, playlistRecords]) => {
        setItems(records.map(mapDtoToEntry));
        setPlaylists(playlistRecords.map(mapPlaylistDtoToEntry));
        setError(null);
      })
      .catch((err) => {
        console.error("library: failed to load", err);
        setError("Impossible de charger la bibliothèque.");
      })
      .finally(() => setLoading(false));
  }, [setItems, setPlaylists]);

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

  const formatOptions = useMemo(() => {
    const formats = new Set<string>();
    filteredByPlaylist.forEach((entry) => formats.add(deriveFormat(entry)));
    return Array.from(formats).sort();
  }, [filteredByPlaylist, deriveFormat]);

  const sourceOptions = useMemo(() => {
    const sources = new Set<string>();
    filteredByPlaylist.forEach((entry) => sources.add(entry.source));
    return Array.from(sources).sort();
  }, [filteredByPlaylist]);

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

  const filteredByCriteria = useMemo(
    () =>
      filteredByPlaylist.filter((entry) => {
        const formatKey = deriveFormat(entry);
        const matchesFormat = formatFilter === "all" || formatKey === formatFilter;
        const matchesSource = sourceFilter === "all" || entry.source === sourceFilter;
        return matchesFormat && matchesSource;
      }),
    [filteredByPlaylist, formatFilter, sourceFilter, deriveFormat]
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
    } catch (error) {
      console.error("library: persist playlists failed", error);
      toast.error("Impossible d'enregistrer les playlists.");
    }
  }, [persistPlaylists]);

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
        const blob = new Blob([buffer], { type: mime });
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

  const handleAddToPlaylist = useCallback(
    (entry: LibraryEntry, playlistId: string) => {
      addPlaylistItem(playlistId, entry.id);
      void syncPlaylists();
      toast.success("Ajouté à la playlist", { description: entry.title });
    },
    [addPlaylistItem, syncPlaylists]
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
            <h2 className="text-3xl font-semibold text-ink">Bibliothèque</h2>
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
            </div>
            <span className="text-xs text-emerald/60">
              {loading ? "Chargement..." : `${visibleItems.length} éléments`}
            </span>
          </div>
        </div>
      </header>

      <section className="mt-4 rounded-[24px] border border-emerald/10 bg-white/70 p-4 shadow-soft md:p-6">
        <div className="w-full space-y-4">
          {error ? (
            <div className="rounded-2xl border border-coral/40 bg-coral/10 px-4 py-3 text-sm text-coral">{error}</div>
          ) : null}
          <LibraryList
            items={visibleItems}
            playlists={playlists}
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
            onAddToPlaylist={handleAddToPlaylist}
            onRequestManagePlaylists={() => setShowPlaylistDialog(true)}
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
    </div>
  );
}
