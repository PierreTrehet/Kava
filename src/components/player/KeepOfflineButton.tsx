import { useTranslation } from 'react-i18next';
import { Download, LoaderCircle } from 'lucide-react';
import { useState } from 'react';
import { useNetworkTracks } from '@/lib/networkPlayback';
import { toast } from 'sonner';
import { keepOffline, messageOf } from '@/lib/onlineMedia';
import { useLibraryStore, type LibraryEntry } from '@/store/libraryStore';
import { useQueueStore } from '@/store/queueStore';

export function KeepOfflineButton({
  entry,
  compact
}: {
  entry: LibraryEntry;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const network = useNetworkTracks(entry.id);
  const hasCopy = useLibraryStore((s) =>
    s.items.some((item) => item.id === entry.id && item.path && !item.missing)
  );
  const transferring = useQueueStore((s) =>
    s.jobs.some((job) => job.id === entry.id && job.state !== 'error')
  );
  if (entry.phoneStream || network?.live || hasCopy || transferring)
    return null;
  const label = t('listening.keepOffline');
  return (
    <button
      type="button"
      className={compact ? 'k-playback-action' : 'video-external'}
      disabled={busy}
      aria-label={label}
      title={label}
      onClick={async () => {
        setBusy(true);
        try {
          await keepOffline(entry);
          toast.success(t('listening.addedTransfer'));
        } catch (error) {
          toast.error(messageOf(error));
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? (
        <LoaderCircle className="animate-spin" size={17} />
      ) : (
        <Download size={17} />
      )}
      {!compact && <span>{label}</span>}
    </button>
  );
}
