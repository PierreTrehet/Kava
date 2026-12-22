import { create } from 'zustand';
import { toast } from 'sonner';
import { i18n } from '@/lib/i18n';
import { fetchFavorites, setFavorite } from '@/pages/Library/ipc';

type State = {
  ids: Set<string>;
  hydrate: () => Promise<void>;
  toggle: (id: string, favorite: boolean) => Promise<void>;
  forget: (ids: string[]) => void;
};

// A single source of truth for the library, player, queue and favorites tab.
export const useFavoriteStore = create<State>((set, get) => {
  const saving = new Set<string>();
  let load: Promise<void> | undefined;
  const hydrate = () => {
    load ??= fetchFavorites()
      .then((ids) => set({ ids: new Set(ids) }))
      .catch((error) => {
        load = undefined;
        throw error;
      });
    return load;
  };
  const apply = (id: string, next: boolean) =>
    set((state) => {
      const ids = new Set(state.ids);
      if (next) ids.add(id);
      else ids.delete(id);
      return { ids };
    });
  return {
    ids: new Set(),
    hydrate,
    toggle: async (id, next) => {
      if (saving.has(id)) return;
      saving.add(id);
      try {
        await hydrate();
        if (get().ids.has(id) === next) return;
        apply(id, next);
        try {
          await setFavorite(id, next);
        } catch (error) {
          apply(id, !next);
          throw error;
        }
      } catch {
        toast.error(i18n.t('manager.saveFailed'));
      } finally {
        saving.delete(id);
      }
    },
    forget: (removed) =>
      set((state) => {
        const ids = new Set(state.ids);
        for (const id of removed) ids.delete(id);
        return { ids };
      })
  };
});
