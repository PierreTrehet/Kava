import { invoke } from "@tauri-apps/api/tauri";

export type LibraryItemDTO = {
  id: string;
  videoId?: string | null;
  source: string;
  kind: "audio" | "video";
  title: string;
  uploader: string;
  licenseLabel?: string | null;
  path: string;
  artworkPath?: string | null;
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

export async function removeLibraryItems(ids: string[], deleteFiles = true): Promise<void> {
  if (ids.length === 0) {
    return;
  }
  await invoke("library_remove_items", { payload: { ids, deleteFiles } });
}

export async function fetchLibraryPlaylists(): Promise<LibraryPlaylistDTO[]> {
  return invoke<LibraryPlaylistDTO[]>("library_get_playlists");
}

export async function saveLibraryPlaylists(playlists: LibraryPlaylistDTO[]): Promise<void> {
  await invoke("library_save_playlists", { payload: { playlists } });
}
