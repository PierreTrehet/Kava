import { Select } from '@/components/ui/Select';
import { Download, ListMusic, Check } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Virtuoso } from 'react-virtuoso';
import { MediaArtwork } from '@/components/media/MediaArtwork';
import { formatDuration } from '@/lib/mediaFormat';
import type { DownloadQuality } from '@/store/preferencesStore';
import type { PlaylistEntrySummary } from './types';
import { PlatformSignal } from '@/components/library/PlatformSignal';
import DownloadDialog from './DownloadDialog';

type Props = {
  name: string;
  url: string;
  entries: Array<{ entry: PlaylistEntrySummary; key: string }>;
  target: 'audio' | 'video';
  quality: DownloadQuality;
  onTarget: (target: 'audio' | 'video') => void;
  onQuality: (quality: DownloadQuality) => void;
  selected: Record<string, boolean>;
  count: number;
  onToggle: (id: string, checked: boolean) => void;
  onSelectAll: () => void;
  onClear: () => void;
  onClose: () => void;
  onDownload: () => void;
  busy: boolean;
};
export default function PlaylistDialog({
  name,
  url,
  entries,
  target,
  quality,
  onTarget,
  onQuality,
  selected,
  count,
  onToggle,
  onSelectAll,
  onClear,
  onClose,
  onDownload,
  busy
}: Props) {
  const { t } = useTranslation();
  function row({ entry, key }: Props['entries'][number]) {
    return (
      <label className="remote-track" key={key}>
        <input
          type="checkbox"
          aria-label={entry.title}
          disabled={busy}
          checked={selected[key] ?? false}
          onChange={(event) => onToggle(key, event.target.checked)}
        />
        <span className="transfer-cover">
          <MediaArtwork
            title={entry.title}
            source={entry.thumbUrl}
            kind={target}
          />
        </span>
        <span className="min-w-0 flex-1">
          <strong dir="auto" className="block truncate">
            {entry.title || t('common.labels.untitled')}
          </strong>
          <span className="k-text k-muted block truncate">
            {entry.uploader}
          </span>
        </span>
        <span>{formatDuration(entry.duration)}</span>
      </label>
    );
  }
  return (
    <DownloadDialog
      title={t('downloads.playlist.modal.title')}
      icon={ListMusic}
      busy={busy}
      description={name + '  ·  ' + t('downloads.page.mode.standard')}
      onClose={onClose}
    >
      <PlatformSignal url={url} brief />
      <div className="remote-options k-wrap">
        <label>
          {t('common.labels.format')}
          <Select
            className="k-field"
            value={target}
            disabled={busy}
            onChange={(e) => onTarget(e.target.value as Props['target'])}
          >
            <option value="audio">{t('common.labels.audio')} MP3</option>
            <option value="video">{t('common.labels.video')} MP4</option>
          </Select>
        </label>
        <label>
          {t('downloads.playlist.modal.qualityLabel')}
          <Select
            className="k-field"
            value={quality}
            disabled={busy}
            onChange={(e) => onQuality(e.target.value as DownloadQuality)}
          >
            {(['high', 'medium', 'low'] as const).map((level) => (
              <option key={level} value={level}>
                {t('common.quality.' + level)}
              </option>
            ))}
          </Select>
        </label>
      </div>
      <div className="k-line">
        <strong>
          {t('downloads.playlist.modal.selectionCount', {
            selected: count,
            total: entries.length
          })}
        </strong>
        <button
          className="k-button soft"
          disabled={busy}
          onClick={count === entries.length ? onClear : onSelectAll}
        >
          <Check />
          {t(
            count === entries.length
              ? 'common.actions.deselectAll'
              : 'common.actions.selectAll'
          )}
        </button>
      </div>
      <div className="remote-tracks">
        {entries.length <= 12 ? (
          entries.map(row)
        ) : (
          <Virtuoso
            style={{ height: 'min(42vh,430px)' }}
            data={entries}
            computeItemKey={(_, item) => item.key}
            itemContent={(_, item) => row(item)}
          />
        )}
      </div>
      <footer>
        <button
          type="button"
          className="k-button"
          onClick={onClose}
          disabled={busy}
        >
          {t('common.actions.cancel')}
        </button>
        <button
          type="button"
          className="k-button primary"
          disabled={busy || !count}
          onClick={onDownload}
        >
          <Download />
          {busy
            ? t('common.states.processing')
            : t('downloads.playlist.modal.downloadSelection')}
        </button>
      </footer>
    </DownloadDialog>
  );
}
