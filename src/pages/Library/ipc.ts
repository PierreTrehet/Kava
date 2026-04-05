import { invoke } from "@tauri-apps/api/tauri";

export type LibraryItemDTO = {
  id: string;
  videoId?: string | null;
  source: string;
  sourceLabel?: string | null;
  kind: "audio" | "video";
  title: string;
  uploader: string;
  licenseLabel?: string | null;
  path: string;
  artworkPath?: string | null;
  webpageUrl?: string | null;
  durationSec?: number | null;
  sizeBytes?: number | null;
  createdAt: string;
  playlistId?: string | null;
  playlistName?: string | null;
  folderId?: string | null;
  folderName?: string | null;
  folderPath?: string | null;
  folderKind?: "audio" | "video" | "mixed" | null;
};

export type LibraryPlaylistDTO = {
  id: string;
  name: string;
  itemIds: string[];
  createdAt: string;
  updatedAt: string;
};

export async function fetchLibraryItems(): Promise<LibraryItemDTO[]> {
  return invoke<LibraryItemDTO[]>("library_get_items");
}

export async function removeLibraryItems(
  entries: { id: string; path?: string | null }[],
  deleteFiles = true
): Promise<void> {
  if (entries.length === 0) {
    return;
  }
  const ids = entries.map((entry) => entry.id);
  const paths: Record<string, string> = {};
  for (const entry of entries) {
    if (entry.path) {
      paths[entry.id] = entry.path;
    }
  }
  await invoke("library_remove_items", { payload: { ids, paths, deleteFiles } });
}

export async function fetchLibraryPlaylists(): Promise<LibraryPlaylistDTO[]> {
  return invoke<LibraryPlaylistDTO[]>("library_get_playlists");
}

export async function saveLibraryPlaylists(playlists: LibraryPlaylistDTO[]): Promise<void> {
  await invoke("library_save_playlists", { payload: { playlists } });
}
