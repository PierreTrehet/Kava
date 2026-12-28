import { useEffect } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { invokeCommand } from '@/lib/invokeCommand';
import {
  shouldRefreshIndex,
  type DirectoryStatus
} from '@/pages/Library/directoryIndex';
import { useLibraryStore } from '@/store/libraryStore';

export const indexStatus = () =>
  invokeCommand<DirectoryStatus[]>('library_index_status', {}, () => []);

export function useIndexRefresh() {
  useEffect(() => {
    if (!isTauri()) return;
    let active = true,
      checking = false;
    const idle = () => {
      const { hydrated, needsRescan, backgroundRefreshing } =
        useLibraryStore.getState();
      return (
        active &&
        hydrated &&
        !needsRescan &&
        !backgroundRefreshing &&
        document.visibilityState === 'visible' &&
        document.hasFocus()
      );
    };
    const check = async () => {
      if (checking || !idle()) return;
      checking = true;
      try {
        // The backend reads its in-memory notification flags, never the files.
        if (shouldRefreshIndex(await indexStatus()) && idle()) {
          useLibraryStore.getState().markRescanNeeded();
        }
      } catch {
        // A failed poll must not block playback. Manual status and retry show
        // errors in Mes fichiers and the next focus checks again.
      } finally {
        checking = false;
      }
    };
    const timer = window.setInterval(check, 30_000);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);
}
