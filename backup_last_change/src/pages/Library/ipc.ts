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
};

export async function fetchLibraryItems(): Promise<LibraryItemDTO[]> {
  return invoke<LibraryItemDTO[]>("library_get_items");
}

export async function removeLibraryItems(ids: string[], deleteFiles = true): Promise<void> {
  if (ids.length === 0) {
    return;
  }
  await invoke("library_remove_items", { ids, deleteFiles });
}
