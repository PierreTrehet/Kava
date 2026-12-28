import { useDesk } from '@/store/deskStore';
import { useEffect } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { toast } from 'sonner';
import type { AppView } from '@/types/app';
import { refreshLibrary, messageOf } from '@/lib/onlineMedia';
import { canPlay } from '@/lib/hybrid';
import { useLibraryStore } from '@/store/libraryStore';
import { useQueueStore } from '@/store/queueStore';
import { useFavoriteStore } from '@/store/favoriteStore';
import { fetchFavorites } from '@/pages/Library/ipc';
import { startMedia } from '@/store/videoStore';
import { useLibraryNavigation } from '@/store/libraryNavigation';
import { useIndexRefresh } from './useIndexRefresh';

export function useLibraryEvents(navigate: (v: AppView) => void) {
  useIndexRefresh();
  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    const unlisten: UnlistenFn[] = [];
    let pending: number | undefined;
    async function bind<T>(
      name: string,
      onMessage: (payload: T) => void | Promise<void>
    ) {
      const stop = await listen<T>(name, ({ payload }) => {
        if (alive)
          void Promise.resolve(onMessage(payload)).catch((error) =>
            toast.error(messageOf(error))
          );
      });
      if (alive) unlisten.push(stop);
      else stop();
    }
    async function refresh() {
      await refreshLibrary();
      const favorites = await fetchFavorites();
      if (alive) useFavoriteStore.setState({ ids: new Set(favorites) });
    }
    async function start() {
      await Promise.all([
        bind('kava-library-changed', () => {
          clearTimeout(pending);
          pending = window.setTimeout(() => {
            void refresh()
              .then(() =>
                window.dispatchEvent(new Event('kava:library-updated'))
              )
              .catch((error) => toast.error(messageOf(error)));
          }, 180);
        }),
        bind<string>('kava-open-media', async (id) => {
          await refreshLibrary();
          if (!alive) return;
          const entry = useLibraryStore
            .getState()
            .items.find((t) => t.id === id);
          if (!entry || !canPlay(entry))
            throw new Error(
              'Ce titre n’est plus disponible. Actualisez la bibliothèque.'
            );
          useLibraryNavigation.getState().go({ type: 'media' });
          useLibraryNavigation.getState().revealTrack(entry.id);
          useDesk.getState().show();
          navigate('library');
          await startMedia(entry, [entry.id]);
        }),
        bind<{ id: string; jobIds: string[] }>(
          'kava-open-transfers',
          async (lot) => {
            useDesk.getState().show();
            navigate('downloads');
            await useQueueStore.getState().refresh();
            if (alive)
              window.dispatchEvent(
                new CustomEvent('kava:receipt', { detail: lot })
              );
          }
        )
      ]);
      if (alive) await invoke('chrome_ready').catch(() => undefined);
    }
    void start().catch(() => {});
    return () => {
      alive = false;
      clearTimeout(pending);
      for (const stop of unlisten) stop();
    };
  }, [navigate]);
}
