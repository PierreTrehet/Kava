import { PanelContent } from '@/components/dialogs/PanelContent';
import * as Dialog from '@radix-ui/react-dialog';
import { Trash2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useLibraryStore, type LibraryEntry } from '@/store/libraryStore';
import { useVideoStore } from '@/store/videoStore';
import { usePlayerStore } from '@/store/playerStore';
import { usePlaylistStore } from '@/store/playlistStore';
import { useFavoriteStore } from '@/store/favoriteStore';
import { reconcileLibraryIds } from '@/store/organizerStore';
import { releaseAudio } from '@/lib/audioPlayback';
import { removeLibraryItems } from './ipc';
import { toast } from 'sonner';
import { SelectionFiles } from '@/components/associations/SelectionFiles';

export function RemoveMediaDialog({
  entries,
  onClose,
  onRemoved
}: {
  entries: LibraryEntry[];
  onClose: () => void;
  onRemoved?: (ids: Set<string>) => void;
}) {
  const { t } = useTranslation();
  const confirm = async () => {
    onClose();
    if (!entries.length) return;
    const ids = entries.map((e) => e.id);
    const removing = new Set(ids);
    try {
      const video = useVideoStore.getState();
      if (video.current && removing.has(video.current.id)) video.close();
      await releaseAudio(removing);
      await removeLibraryItems(
        entries.map(({ id, path }) => ({ id, path })),
        true
      );
      usePlayerStore.getState().discard(removing);
      useLibraryStore.getState().removeMany(ids);
      usePlaylistStore.getState().removeItems(ids);
      reconcileLibraryIds(removing);
      useFavoriteStore.getState().forget(ids);
      onRemoved?.(removing);
    } catch {
      toast.error(t('library.page.toasts.deleteFailed'));
      void useLibraryStore.getState().rescanInBackground({ force: true });
    }
  };
  const files = entries.filter((e) => e.path && !e.missing).length;
  const links = entries.length - files;
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="k-shade" />
        <PanelContent
          className="k-panel modal review-modal"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            document.getElementById('trash-cancel')?.focus();
          }}
        >
          <header>
            <div>
              <Dialog.Title className="k-subtitle k-wrap">
                <Trash2 />
                {files ? t('manager.trashTitle') : t('desk.removePrompt')}
              </Dialog.Title>
              <Dialog.Description className="k-muted mt-2">
                {files ? t('manager.trashInfo') : t('desk.removeDetails')}
              </Dialog.Description>
            </div>
            <Dialog.Close
              className="k-icon"
              aria-label={t('common.actions.close')}
            >
              <X />
            </Dialog.Close>
          </header>
          <SelectionFiles items={entries} />
          <div className="k-info failed">
            <Trash2 />
            <strong>
              {files ? t('organize.trash') : null}{' '}
              {links > 0 && t('desk.noFile') + ' ' + links}
            </strong>
          </div>
          <footer>
            <Dialog.Close id="trash-cancel" className="k-button">
              {t('common.actions.cancel')}
            </Dialog.Close>
            <button
              type="button"
              onClick={() => void confirm()}
              className="k-button recycle"
            >
              <Trash2 />
              {files
                ? t('manager.trashConfirm')
                : t('desk.removeEntries')} · {entries.length}
            </button>
          </footer>
        </PanelContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
