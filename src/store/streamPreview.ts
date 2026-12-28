import { create } from 'zustand';
import type { LibraryEntry } from './libraryStore.ts';
import { replaceQueueId } from './playerRelink.ts';
import { usePlayerStore } from './playerStore.ts';

// Direct playback starts its own queue. Its one ephemeral page remains
// available to Previous and Repeat until that queue no longer refers to it.
// It never enters the library or any serializer through this store.
type StreamState = {
  current: LibraryEntry | null;
  binding?: { opened: LibraryEntry; card: LibraryEntry };
};
export const usePreviewStore = create<StreamState>(() => ({
  current: null
}));

export const decoderKey = ({ binding }: StreamState, id: string | null) =>
  binding && binding.card.id === id ? binding.opened.id : id;

export function rememberStream(entry: LibraryEntry) {
  if (entry.preview && !entry.path && entry.savedLink && entry.webpageUrl)
    usePreviewStore.setState({ current: entry });
}

export function withPreview(
  items: LibraryEntry[],
  preview: LibraryEntry | null
) {
  return preview ? [...items, preview] : items;
}

export function watchStreamQueue() {
  return usePlayerStore.subscribe((player, previous) => {
    if (
      player.queue === previous.queue &&
      player.currentId === previous.currentId
    )
      return;
    const { current: preview, binding } = usePreviewStore.getState();
    if (
      preview &&
      player.currentId !== preview.id &&
      !player.queue.includes(preview.id)
    )
      usePreviewStore.setState({ current: null });
    if (binding && player.currentId !== binding.card.id)
      usePreviewStore.setState({ binding: undefined });
  });
}

// Keep decoder identity separate from the newly saved library identity.
// Later opens of the saved card use a fresh stream or the completed file.
export function activeCard(opened: LibraryEntry) {
  const { binding } = usePreviewStore.getState();
  return binding?.opened === opened ? binding.card : opened;
}

export function decoderEntry(card: LibraryEntry) {
  const { binding } = usePreviewStore.getState();
  return binding?.card === card ? binding.opened : card;
}

export function bindPreview(preview: LibraryEntry, card: LibraryEntry) {
  const player = usePlayerStore.getState();
  if (
    !preview.preview ||
    preview.path ||
    !card.savedLink ||
    card.preview ||
    card.kind !== preview.kind ||
    preview.id === card.id ||
    usePreviewStore.getState().current?.id !== preview.id
  )
    return;
  let active: LibraryEntry | undefined;
  if (player.currentId === preview.id) {
    // A library entry can live for the whole app session. Use a private
    // snapshot so its next playback cannot inherit the old decoder.
    active = { ...card, path: '' };
    usePreviewStore.setState({ binding: { opened: preview, card: active } });
  }
  replaceQueueId(preview.id, card.id);
  return active;
}
