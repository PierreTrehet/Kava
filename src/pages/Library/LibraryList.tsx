import type { MouseEvent as ReactMouseEvent } from "react";
import { convertFileSrc } from "@tauri-apps/api/tauri";
import type { LibraryEntry } from "@/store/libraryStore";
import type { Playlist } from "@/store/playlistStore";
import { LibraryItemCard } from "./LibraryItemCard";

type LibraryListProps = {
  items: LibraryEntry[];
  playlists: Playlist[];
  hasAnyItems: boolean;
  selectedIds: string[];
  primarySelectedId?: string | null;
  activeId?: string | null;
  isPlaying: boolean;
  onItemClick: (entry: LibraryEntry, event: ReactMouseEvent<HTMLDivElement>) => void;
  onItemContextMenu: (entry: LibraryEntry, event: ReactMouseEvent<HTMLDivElement>) => void;
  onPlay: (entry: LibraryEntry) => void | Promise<void>;
  onPause: () => void | Promise<void>;
  onAddToPlaylist: (entry: LibraryEntry, playlistId: string) => void;
  onRequestManagePlaylists: (entry?: LibraryEntry) => void;
  onDeleteEntry: (entry: LibraryEntry) => void | Promise<void>;
};

const resolveFileUrl = (path?: string) => {
  if (!path) {
    return null;
  }
  if (/^(https?:)?\/\//i.test(path) || path.startsWith("data:")) {
    return path;
  }
  try {
    return convertFileSrc(path);
  } catch (error) {
    console.warn("Unable to convert file path, falling back to raw path", error);
    return path;
  }
};

export function LibraryList({
  items,
  playlists,
  hasAnyItems,
  selectedIds,
  primarySelectedId,
  activeId,
  isPlaying,
  onItemClick,
  onItemContextMenu,
  onPlay,
  onPause,
  onAddToPlaylist,
  onRequestManagePlaylists,
  onDeleteEntry
}: LibraryListProps) {
  if (items.length === 0) {
    return (
      <div className="w-full rounded-2xl border border-dashed border-emerald/20 bg-mint/20 px-6 py-12 text-center text-sm text-emerald/70">
        <p>Aucun média ne correspond à votre recherche.</p>
        {!hasAnyItems ? (
          <p className="mt-2 text-xs text-emerald/50">
            Téléchargez du contenu pour alimenter votre bibliothèque.
          </p>
        ) : null}
      </div>
    );
  }

  const selectionSet = new Set(selectedIds);

  return (
    <div className="w-full space-y-3">
      {items.map((entry) => {
        const artworkUrl = resolveFileUrl(entry.artworkPath);
        const isSelected = selectionSet.has(entry.id);
        const isActive = entry.id === activeId;

        return (
          <LibraryItemCard
            key={entry.id}
            entry={entry}
            artworkUrl={artworkUrl ?? undefined}
            selected={isSelected}
            primary={primarySelectedId === entry.id}
            active={isActive}
            playing={isActive && isPlaying}
            playlists={playlists}
            onClick={(event) => onItemClick(entry, event)}
            onContextMenu={(event) => onItemContextMenu(entry, event)}
            onPlay={() => onPlay(entry)}
            onPause={onPause}
            onAddToPlaylist={(playlistId) => onAddToPlaylist(entry, playlistId)}
            onRequestCreatePlaylist={() => onRequestManagePlaylists(entry)}
            onDelete={() => onDeleteEntry(entry)}
          />
        );
      })}
    </div>
  );
}
