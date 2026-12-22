import { PanelContent } from '@/components/dialogs/PanelContent';
import * as Dialog from '@radix-ui/react-dialog';
import { Trash2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { LibraryEntry } from '@/store/libraryStore';
import { SelectionFiles } from '@/components/associations/SelectionFiles';

export function RemoveMediaDialog({
  entries,
  onClose,
  onConfirm
}: {
  entries: LibraryEntry[];
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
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
                {t('manager.trashTitle')}
              </Dialog.Title>
              <Dialog.Description className="k-muted mt-2">
                {t('manager.trashInfo')}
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
            <strong>{t('organize.trash')}</strong>
          </div>
          <footer>
            <Dialog.Close id="trash-cancel" className="k-button">
              {t('common.actions.cancel')}
            </Dialog.Close>
            <button
              type="button"
              onClick={onConfirm}
              className="k-button recycle"
            >
              <Trash2 />
              {t('manager.trashConfirm')} · {entries.length}
            </button>
          </footer>
        </PanelContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
