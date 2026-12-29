import { invoke } from '@tauri-apps/api/core';
import { useMemo } from 'react';
import { create } from 'zustand';
import type { DropReceipt } from '@/lib/conversionDrop';
import { UNKNOWN_SOURCE_LABEL } from '@/lib/sourceLabels';
import { useLibraryStore, type LibraryEntry } from '@/store/libraryStore';
import { usePhoneStreams } from '@/store/phoneStreams';
import { usePlayerStore } from '@/store/playerStore';
import { usePreviewStore, withPreview } from '@/store/streamPreview';
import { startMedia } from '@/store/videoStore';

type Session = { ticket: string; entries: LibraryEntry[] };
const useSession = create<{ session?: Session }>(() => ({}));

export function forgetDrop(ticket: string) {
  void invoke('drop_forget', { ticket }).catch(() => undefined);
}

export function playDropped(ticket: string, media: DropReceipt['media']) {
  const entries: LibraryEntry[] = media.map((item) => ({
    id: 'preview-' + item.id,
    videoId: item.id,
    kind: item.kind,
    source: 'unknown',
    sourceLabel: UNKNOWN_SOURCE_LABEL,
    preview: true,
    path: item.path,
    sizeBytes: item.bytes,
    durationSec: item.durationSec,
    createdAt: new Date().toISOString(),
    title: item.name.replace(/\.[^.]+$/, ''),
    uploader: ''
  }));
  if (!entries.length) return;
  useSession.setState({ session: { ticket, entries } });
  return startMedia(
    entries[0],
    entries.map((item) => item.id)
  );
}

// The temporary entries never enter the library, favorites or a saved queue.
export function useQueueItems() {
  const items = useLibraryStore((s) => s.items);
  const session = useSession((s) => s.session);
  const phone = usePhoneStreams((s) => s.items);
  const preview = usePreviewStore((s) => s.current);
  return useMemo(() => {
    const queue = session ? [...items, ...session.entries] : items;
    return withPreview(phone.length ? [...queue, ...phone] : queue, preview);
  }, [session, items, preview, phone]);
}

export function watchDroppedQueue() {
  return usePlayerStore.subscribe(({ queue, currentId }, previous) => {
    const session = useSession.getState().session;
    if (
      !session ||
      (previous.queue === queue && previous.currentId === currentId)
    )
      return;
    const keep = new Set(queue);
    if (
      session.entries.some((item) => item.id === currentId || keep.has(item.id))
    )
      return;
    useSession.setState({ session: undefined });
    forgetDrop(session.ticket);
  });
}
