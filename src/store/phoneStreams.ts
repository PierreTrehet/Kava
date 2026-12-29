import { useEffect } from 'react';
import { create } from 'zustand';
import { toast } from 'sonner';
import { i18n } from '@/lib/i18n';
import { invokeCommand } from '@/lib/invokeCommand';
import {
  phoneEntries,
  withdrawPhoneItems,
  type PhoneCatalog
} from '@/components/nearby/model';
import type { LibraryEntry } from './libraryStore';
import { usePlayerStore } from './playerStore';
import { useVideoStore } from './videoStore';

type Catalog = { revision: string; phones: PhoneCatalog[] | null };
type State = { connected: boolean; items: LibraryEntry[] };

// These are playback references. Never pass them to a library mutation,
// rescan, device grant or backup, even when the local library is empty.
export const usePhoneStreams = create<State>(() => ({
  connected: false,
  items: []
}));

function accept(phones: PhoneCatalog[]) {
  const previous = usePhoneStreams.getState();
  if (!phones.length && !previous.connected) return;
  const items = phoneEntries(phones);
  const removed = new Set(previous.items.map((item) => item.id));
  for (const item of items) removed.delete(item.id);
  if (removed.size) {
    const player = usePlayerStore.getState();
    const video = useVideoStore.getState();
    if (video.current && removed.has(video.current.id)) video.close();
    withdrawPhoneItems(player, removed);
    if (
      player.currentId &&
      removed.has(player.currentId) &&
      player.status !== 'idle'
    )
      toast.info(i18n.t('link.streamEnded'), { id: 'phone-stream-ended' });
  }
  usePhoneStreams.setState({ connected: phones.length > 0, items });
}

// NearbyHost lives outside the dialog. Poll one revision at a time only
// while the local listener is active, including during minimized playback.
export function usePhoneCatalog(endpoint?: string) {
  useEffect(() => {
    if (!endpoint) return;
    let active = true;
    let since: string | null = null;
    let timer: number;
    const refresh = async () => {
      try {
        const next = await invokeCommand<Catalog>('nearby_phone_catalog', {
          since
        });
        if (!active) return;
        if (next.phones) accept(next.phones);
        since = next.revision;
      } catch {
        if (!active) return;
        since = null;
        accept([]);
      }
      if (active) timer = window.setTimeout(refresh, 1500);
    };
    void refresh();
    return () => {
      active = false;
      window.clearTimeout(timer);
      accept([]);
    };
  }, [endpoint]);
}
