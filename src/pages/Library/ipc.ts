import { invoke } from "@tauri-apps/api/tauri";
import {
  getBrowserCommandStatus,
  getBrowserLibraryItems,
  getBrowserLibraryPlaylists,
  saveBrowserLibraryPlaylists
} from "@/lib/browserMocks";
import { isTauriApp } from "@/lib/tauri";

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

export type LibraryRescanEventPayload = {
  status: "started" | "completed" | "error";
  items?: LibraryItemDTO[];
  error?: string | null;
};

const invokeCommand = async <T>(
  command: string,
  args?: Record<string, unknown>,
  browserFallback?: () => T | Promise<T>
) => {
  if (isTauriApp()) {
    return invoke<T>(command, args);
  }
  if (browserFallback) {
    return browserFallback();
  }
  throw new Error(`TAURI_UNAVAILABLE:${command}`);
};

export async function fetchLibraryItems(): Promise<LibraryItemDTO[]> {
  return invokeCommand<LibraryItemDTO[]>("library_get_items", undefined, () =>
    getBrowserLibraryItems()
  );
}

export async function rescanLibraryItems(): Promise<LibraryItemDTO[]> {
  return invokeCommand<LibraryItemDTO[]>("library_rescan_items", undefined, () =>
    getBrowserLibraryItems()
  );
}

export async function requestLibraryRescan(): Promise<{ ok: boolean }> {
  return invokeCommand<{ ok: boolean }>("library_request_rescan", undefined, () =>
    getBrowserCommandStatus()
  );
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
  await invokeCommand(
    "library_remove_items",
    { payload: { ids, paths, deleteFiles } },
    () => getBrowserCommandStatus()
  );
}

export async function fetchLibraryPlaylists(): Promise<LibraryPlaylistDTO[]> {
  return invokeCommand<LibraryPlaylistDTO[]>(
    "library_get_playlists",
    undefined,
    () => getBrowserLibraryPlaylists()
  );
}

export async function saveLibraryPlaylists(playlists: LibraryPlaylistDTO[]): Promise<void> {
  await invokeCommand("library_save_playlists", { payload: { playlists } }, () => {
    saveBrowserLibraryPlaylists(playlists);
    return getBrowserCommandStatus();
  });
}
