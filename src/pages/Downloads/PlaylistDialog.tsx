import { Select } from '@/components/ui/Select';
import { blockedEntry, protectedTracks } from '@/lib/collections';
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
  scope?: React.ReactNode;
  options?: React.ReactNode;
  blocked?: boolean;
  name: string;
  url: string;
  entries: Array<{ entry: PlaylistEntrySummary; key: string }>;
  target: 'audio' | 'video';
  quality: DownloadQuality;
  onTarget: (target: 'audio' | 'video') => void;
  onQuality: (quality: DownloadQuality) => void;
  selected: Record<string, boolean>;
  count: number;
  available: number;
  onToggle: (id: string, checked: boolean) => void;
  onSelectAll: () => void;
  onClear: () => void;
  onClose: () => void;
  onDownload: () => void;
  busy: boolean;
};
export default function PlaylistDialog({
  scope,
  options,
  blocked,
  name,
  url,
  entries,
  target,
  quality,
  onTarget,
  onQuality,
  selected,
  count,
  available,
  onToggle,
  onSelectAll,
  onClear,
  onClose,
  onDownload,
  busy
}: Props) {
  const { t } = useTranslation();
  const audioIssues = entries.filter(({ entry }) => entry.audioIssue).length;
  const protectedCount = entries.length - available - audioIssues;
  function row({ entry, key }: Props['entries'][number]) {
    return (
      <label className="remote-track" key={key}>
        <input
          type="checkbox"
          aria-label={
            entry.title ||
            t('intake.item', {
              n:
                entry.index ?? entries.findIndex((item) => item.key === key) + 1
            })
          }
          disabled={busy || blockedEntry(entry)}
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
            {[
              entry.audioIssue &&
                t(
                  entry.audioIssue === 'music'
                    ? 'instagram.music'
                    : 'instagram.missingAudio'
                ),
              !entry.audioIssue &&
                protectedTracks(entry) &&
                t('intake.lockedTrack'),
              entry.uploader
            ]
              .filter(Boolean)
              .join(' · ')}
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
      {scope}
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
            <option value="audio" disabled={!available}>
              {t('common.labels.audio')} MP3
            </option>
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
      {audioIssues > 0 && (
        <p className="k-text k-muted" role="status">
          {t('instagram.silent', { count: audioIssues })}
        </p>
      )}
      {protectedCount > 0 && (
        <p className="k-text k-muted" role="status">
          {t('intake.lockedSources', { n: protectedCount })}
        </p>
      )}
      <div className="k-line flex-wrap">
        <strong role="status" aria-atomic="true">
          {t('downloads.playlist.modal.selectionCount', {
            selected: count,
            total: entries.length
          })}
        </strong>
        <button
          className="k-button soft"
          disabled={busy || !available}
          onClick={count === available ? onClear : onSelectAll}
        >
          <Check />
          {t(
            count === available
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
      {options}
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
          disabled={busy || !count || blocked}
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
