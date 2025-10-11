import { useCallback, useEffect, useMemo, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { PlatformSupportModal } from "@/components/library/PlatformSupportModal";
import { PlaylistFilterButton } from "@/components/library/PlaylistFilterButton";
import { LibraryList } from "./LibraryList";
import { LibraryPlayerPane } from "./LibraryPlayerPane";
import { PlaylistManagerDialog } from "./PlaylistManagerDialog";
import { fetchLibraryItems, removeLibraryItems, type LibraryItemDTO } from "./ipc";
import { playerLoad, playerPause, playerPlay } from "./player-ipc";
import { useLibraryStore, type LibraryEntry } from "@/store/libraryStore";
import { usePlayerStore } from "@/store/playerStore";
import { usePlaylistStore } from "@/store/playlistStore";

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
    create: createPlaylist,
    rename: renamePlaylist,
    remove: deletePlaylist,
    addItem: addPlaylistItem,
    removeItems: removeItemsFromPlaylists
  } = usePlaylistStore((state) => ({
    playlists: state.playlists,
    create: state.create,
    rename: state.rename,
    remove: state.remove,
    addItem: state.addItem,
    removeItems: state.removeItems
  }));

  const {
    currentId,
    status,
    load,
    setQueue,
    play,
    pause,
    applySnapshot
  } = usePlayerStore((state) => ({
    currentId: state.currentId,
    status: state.status,
    load: state.load,
    setQueue: state.setQueue,
    play: state.play,
    pause: state.pause,
    applySnapshot: state.applySnapshot
  }));

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [activePlaylistId, setActivePlaylistId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [primarySelectedId, setPrimarySelectedId] = useState<string | null>(null);
  const [showSupportModal, setShowSupportModal] = useState(false);
  const [showPlaylistDialog, setShowPlaylistDialog] = useState(false);

  const isPlaying = status === "playing";

  useEffect(() => {
    setLoading(true);
    fetchLibraryItems()
      .then((records) => {
        setItems(records.map(mapDtoToEntry));
        setError(null);
      })
      .catch((err) => {
        console.error("library: failed to load", err);
        setError("Impossible de charger la bibliothèque.");
      })
      .finally(() => setLoading(false));
  }, [setItems]);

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

  const visibleItems = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) {
      return filteredByPlaylist;
    }
    return filteredByPlaylist.filter((entry) => {
      const haystack = `${entry.title} ${entry.uploader}`.toLowerCase();
      return haystack.includes(term);
    });
  }, [filteredByPlaylist, search]);

  const queueIds = useMemo(() => visibleItems.map((entry) => entry.id), [visibleItems]);

  const handleSelect = useCallback((entry: LibraryEntry) => {
    setPrimarySelectedId(entry.id);
    setSelectedIds([entry.id]);
  }, []);

const handleContextMenu = useCallback((entry: LibraryEntry, event: ReactMouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    setPrimarySelectedId(entry.id);
    setSelectedIds([entry.id]);
  }, []);

  const handlePlay = useCallback(
    async (entry: LibraryEntry) => {
      try {
        if (!entry.path) {
          toast.error("Fichier introuvable", {
            description: "Le fichier n'est plus disponible sur votre disque."
          });
          return;
        }
        setQueue(queueIds);
        load(entry.id, queueIds);
        const snapshot = await playerLoad(entry.path, entry.kind);
        applySnapshot(snapshot);
        const playingSnapshot = await playerPlay();
        applySnapshot(playingSnapshot);
        play();
        setPrimarySelectedId(entry.id);
        setSelectedIds([entry.id]);
      } catch (err) {
        console.error("library: play failed", err);
        pause();
        toast.error("Lecture impossible", {
          description: "libVLC n'a pas pu lire ce fichier. Vérifiez votre installation VLC."
        });
      }
    },
    [applySnapshot, load, pause, play, queueIds, setQueue]
  );

  const handlePause = useCallback(async () => {
    try {
      const snapshot = await playerPause();
      applySnapshot(snapshot);
      pause();
    } catch (err) {
      console.error("library: pause failed", err);
    }
  }, [applySnapshot, pause]);

  const handleDelete = useCallback(
    async (ids: string[]) => {
      if (ids.length === 0) {
        return;
      }
      try {
        await removeLibraryItems(ids, true);
        removeMany(ids);
        removeItemsFromPlaylists(ids);
        setSelectedIds((prev) => prev.filter((id) => !ids.includes(id)));
        if (primarySelectedId && ids.includes(primarySelectedId)) {
          setPrimarySelectedId(null);
        }
      } catch (err) {
        console.error("library: delete failed", err);
        toast.error("Impossible de supprimer le média");
      }
    },
    [primarySelectedId, removeItemsFromPlaylists, removeMany]
  );

  const handleAddToPlaylist = useCallback(
    (entry: LibraryEntry, playlistId: string) => {
      addPlaylistItem(playlistId, entry.id);
      toast.success("Ajouté à la playlist", { description: entry.title });
    },
    [addPlaylistItem]
  );

  const handleCreatePlaylist = useCallback(
    (name: string) => {
      const id = createPlaylist(name);
      if (primarySelectedId) {
        addPlaylistItem(id, primarySelectedId);
      }
    },
    [addPlaylistItem, createPlaylist, primarySelectedId]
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
    <div className="flex h-full flex-col gap-6">
      <header className="flex flex-col gap-4 rounded-3xl bg-white/80 p-6 shadow-soft">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-3xl font-semibold text-ink">Bibliothèque</h2>
            <p className="text-sm text-ink/60">Retrouvez vos téléchargements précédents.</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => setShowSupportModal(true)}
              className="rounded-full border border-emerald/20 px-3 py-2 text-xs font-semibold text-emerald transition hover:border-emerald/40 hover:bg-mint/20"
            >
              Plateformes prises en charge
            </button>
            <PlaylistFilterButton
              playlists={playlists}
              activePlaylistId={activePlaylistId}
              onChange={setActivePlaylistId}
            />
          </div>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            type="search"
            placeholder="Rechercher un titre ou un artiste"
            className="w-full rounded-2xl border border-emerald/20 bg-white px-4 py-3 text-sm text-ink outline-none transition focus:border-emerald/40 focus:ring-2 focus:ring-emerald/20"
          />
          <span className="text-xs text-emerald/60">
            {loading ? "Chargement..." : `${visibleItems.length} éléments`}
          </span>
        </div>
      </header>

      {error ? (
        <div className="rounded-2xl border border-coral/40 bg-coral/10 px-4 py-3 text-sm text-coral">{error}</div>
      ) : null}

      <div className="flex flex-1 flex-col gap-4 overflow-hidden">
        <LibraryList
          items={visibleItems}
          playlists={playlists}
          hasAnyItems={hasAnyItems}
          selectedIds={selectedIds}
          primarySelectedId={primarySelectedId}
          activeId={activeId}
          isPlaying={isPlaying}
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

      <PlatformSupportModal open={showSupportModal} onOpenChange={setShowSupportModal} />
      <PlaylistManagerDialog
        open={showPlaylistDialog}
        onOpenChange={setShowPlaylistDialog}
        playlists={playlists}
        entriesById={entriesById}
        onCreate={handleCreatePlaylist}
        onRename={renamePlaylist}
        onDelete={deletePlaylist}
      />
    </div>
  );
}
