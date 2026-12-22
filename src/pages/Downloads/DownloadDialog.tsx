import { PanelContent } from '@/components/dialogs/PanelContent';
import * as Dialog from '@radix-ui/react-dialog';
import { X, type LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ReactNode } from 'react';

export default function DownloadDialog({
  title,
  description,
  onClose,
  children,
  compact = false,
  busy = false,
  icon: Icon
}: {
  title: string;
  description: ReactNode;
  onClose: () => void;
  children: ReactNode;
  compact?: boolean;
  busy?: boolean;
  icon?: LucideIcon;
}) {
  const { t } = useTranslation();
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="k-shade" />
        <PanelContent
          aria-busy={busy}
          className={
            'k-panel modal transfer-dialog' + (compact ? ' narrow' : '')
          }
        >
          <header>
            <div className="min-w-0">
              <Dialog.Title className="k-subtitle k-wrap">
                {Icon && <Icon aria-hidden />}
                {title}
              </Dialog.Title>
              <Dialog.Description className="k-muted mt-2 break-words">
                {description}
              </Dialog.Description>
            </div>
            <Dialog.Close
              disabled={busy}
              className="k-icon"
              aria-label={t('common.actions.close')}
            >
              <X />
            </Dialog.Close>
          </header>
          {children}
        </PanelContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
