import { create } from 'zustand';

type Section = 'media' | 'playlists' | 'folders' | 'conversions' | 'listening';
// Kept in memory only. A query may contain private library data.
export type SearchCursor = {
  query: string;
  expanded: string;
  offset: number;
  target: string;
  scroll: number;
};
export type Destination =
  | { type: 'playlist'; id: string; reveal?: string; results?: SearchCursor }
  | { type: 'folder'; id: string; results?: SearchCursor }
  | { type: Section | 'favorites' | 'newPlaylist' | 'newFolder' | 'back' };

type Scope = {
  activePlaylistId: string | null;
  activeFolderId: string;
  onlyFavorites: boolean;
};
type Navigation = Scope & {
  section: Section;
  creator: 'playlist' | 'folder' | null;
  revision: number;
  results?: SearchCursor;
  reveal?: { id: string };
  revealTrack: (id?: string) => void;
  go: (target: Destination) => void;
  filter: (scope: Partial<Scope>) => void;
  closeCreator: () => void;
};

const all: Scope = {
  activeFolderId: 'all',
  activePlaylistId: null,
  onlyFavorites: false
};

// Changing a section should not erase a search, selection, scroll anchor or playback.
// Only an explicit switch of the library's collection resets the other filters.
export const useLibraryNavigation = create<Navigation>((set) => ({
  ...all,
  section: 'media',
  creator: null,
  revision: 0,
  revealTrack: (id) => set({ reveal: id ? { id } : undefined }),
  filter: (scope) => set({ ...scope, reveal: undefined, results: undefined }),
  closeCreator: () => set({ creator: null }),
  go: (target) =>
    set((state) => {
      switch (target.type) {
        case 'newPlaylist':
        case 'newFolder':
          return {
            creator: target.type === 'newPlaylist' ? 'playlist' : 'folder'
          };
        case 'playlists':
        case 'folders':
        case 'conversions':
        case 'listening':
          return { section: target.type, creator: null, results: undefined };
        case 'back':
          return { section: 'media', creator: null };
        default: {
          const scope: Scope = { ...all };
          if (target.type === 'favorites') scope.onlyFavorites = true;
          if (target.type === 'playlist') scope.activePlaylistId = target.id;
          if (target.type === 'folder') scope.activeFolderId = target.id;
          const same =
            state.onlyFavorites === scope.onlyFavorites &&
            state.activeFolderId === scope.activeFolderId &&
            state.activePlaylistId === scope.activePlaylistId;
          const reveal =
            target.type === 'playlist' && target.reveal
              ? { id: target.reveal }
              : undefined;
          return {
            ...scope,
            reveal,
            results: 'results' in target ? target.results : undefined,
            section: 'media',
            creator: null,
            revision: state.revision + Number(!same || !!reveal)
          };
        }
      }
    })
}));
