import type { PlaylistEdit, PlaylistReceipt } from '@/lib/playlistChanges';
import { invokeCommand } from '@/lib/invokeCommand';

export type LibraryItemDTO = {
  id: string;
  videoId?: string | null;
  source: string;
  sourceLabel?: string | null;
  kind: 'audio' | 'video';
  title: string;
  uploader: string;
  licenseLabel?: string | null;
  path: string;
  part?: number | null;
  savedLink?: boolean;
  streamPage?: boolean;
  missing?: boolean;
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
  folderKind?: 'audio' | 'video' | 'mixed' | null;
};

export type LibraryPlaylistDTO = {
  id: string;
  name: string;
  itemIds: string[];
  createdAt: string;
  updatedAt: string;
};

type LibrarySnapshot = {
  revision: string;
  // Omitted means unchanged. An empty array explicitly clears the library.
  items?: LibraryItemDTO[];
};

export async function syncLibrary(scan: boolean, knownRevision?: string) {
  return invokeCommand<LibrarySnapshot>(
    'library_sync',
    { scan, knownRevision },
    (mocks) => ({
      revision: 'browser',
      items: mocks.getBrowserLibraryItems()
    })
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
    'library_remove_items',
    { payload: { ids, paths, deleteFiles } },
    (mocks) => mocks.removeBrowserItems(ids)
  );
}

export async function fetchLibraryPlaylists(): Promise<LibraryPlaylistDTO[]> {
  return invokeCommand<LibraryPlaylistDTO[]>(
    'library_get_playlists',
    undefined,
    (mocks) => mocks.getBrowserLibraryPlaylists()
  );
}

export function editLibraryPlaylist(payload: PlaylistEdit) {
  return invokeCommand<PlaylistReceipt>(
    'library_edit_playlist',
    { payload },
    (mocks) => mocks.editBrowserPlaylist(payload)
  );
}

export const fetchFavorites = () =>
  invokeCommand<string[]>('library_get_favorites', undefined, (mocks) => [
    ...mocks.browserFavorites
  ]);

export const setFavorite = (id: string, favorite: boolean) =>
  invokeCommand<void>('library_set_favorite', { id, favorite }, (mocks) => {
    if (favorite) mocks.browserFavorites.add(id);
    else mocks.browserFavorites.delete(id);
  });
