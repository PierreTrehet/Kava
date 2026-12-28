import {
  Film,
  Headphones,
  Music2,
  SlidersHorizontal,
  Download,
  Settings2
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { formatDuration } from '@/lib/mediaFormat';
import { PlatformSignal } from '@/components/library/PlatformSignal';
import { sourceText } from '@/components/icons/SourceLabel';
import { resolveSourceLabel } from '@/lib/sourceLabels';
import { MediaArtwork } from '@/components/media/MediaArtwork';
import {
  formatResolution,
  humanizeBitrate
} from '@/features/analysis/format-utils';
import DownloadDialog from './DownloadDialog';
import type { AnalyzeMeta, StandardChoice } from './types';

function extension({ plan, kind }: StandardChoice) {
  return (
    plan.audioOutputFormat ||
    plan.format.displayExt ||
    plan.format.containerExt ||
    kind
  ).toUpperCase();
}

type Props = {
  scope?: React.ReactNode;
  options?: React.ReactNode;
  blocked?: boolean;
  meta: AnalyzeMeta;
  choices: StandardChoice[];
  current: StandardChoice | null;
  busy: boolean;
  onSelect: (choice: string) => void;
  onDownload: () => void;
  onClose: () => void;
  onExpert: () => void;
  onSettings: () => void;
};
export default function StandardDialog({
  scope,
  options,
  blocked,
  meta,
  choices,
  current,
  busy,
  onSelect,
  onDownload,
  onClose,
  onExpert,
  onSettings
}: Props) {
  const { t } = useTranslation();
  const source = resolveSourceLabel(meta.source, meta.url);
  const license =
    meta.license === 'Unknown'
      ? null
      : t('downloads.card.license', { license: meta.license });
  return (
    <DownloadDialog
      compact
      busy={busy}
      title={t('downloads.detail.ready.title')}
      icon={Download}
      description={[sourceText(source, t), license]
        .filter(Boolean)
        .join('  ·  ')}
      onClose={onClose}
    >
      {scope}
      <div className="k-separator standard-preview">
        <span>
          <MediaArtwork
            large
            title={meta.title}
            source={meta.thumbUrl}
            kind="video"
          />
        </span>
        <div>
          <h3 className="k-minor break-words" dir="auto">
            {meta.title}
          </h3>
          <p className="k-muted mt-2" dir="auto">
            {[meta.uploader, formatDuration(meta.duration)]
              .filter(Boolean)
              .join('  ·  ')}
          </p>
          <PlatformSignal url={meta.url} brief />
        </div>
      </div>
      <div className="k-line">
        <h3 className="k-minor">{t('transfer.choose')}</h3>
        <button className="k-button quiet" disabled={busy} onClick={onExpert}>
          <SlidersHorizontal />
          {t('downloads.page.mode.expert')}
        </button>
      </div>
      <div
        className="standard-options"
        role="group"
        aria-label={t('downloads.queue.columns.format')}
      >
        {choices.map((choice) => {
          const { kind, plan, id } = choice;
          const Icon =
            kind === 'video'
              ? Film
              : plan.audioOutputFormat === 'mp3'
                ? Headphones
                : Music2;
          const format = extension(choice);
          const original = kind === 'audio' && format !== 'MP3';
          const detail = [
            plan.videoOnly
              ? t('downloads.formats.audio.videoOnly')
              : scope && kind === 'video'
                ? t('instagram.withSound')
                : original
                  ? format
                  : t('common.labels.' + kind),
            kind === 'video'
              ? formatResolution(plan.format)
              : humanizeBitrate(plan.format.abr ?? plan.format.tbr)
          ]
            .filter(Boolean)
            .join(' · ');
          return (
            <button
              type="button"
              disabled={busy}
              key={id}
              title={choice.label}
              aria-pressed={id === current?.id}
              onClick={() => onSelect(id)}
            >
              <strong>
                <Icon aria-hidden />
                {original ? t('manager.original') : format}
              </strong>
              <span className="k-text k-muted">{detail}</span>
            </button>
          );
        })}
      </div>
      {!choices.length && (
        <p role="alert">{t('downloads.pasteBar.noCompatible')}</p>
      )}
      {current && (
        <p role="status" className="k-text k-muted">
          {current.plan.isConversion
            ? t('downloads.formats.audio.mp3Hint')
            : current.label}
        </p>
      )}
      {options}
      <footer>
        <button
          type="button"
          className="k-button me-auto"
          onClick={onSettings}
          disabled={busy}
        >
          <Settings2 />
          {t('appShell.nav.settings.label')}
        </button>
        <button
          type="button"
          className="k-button primary"
          disabled={busy || !current || blocked}
          onClick={onDownload}
        >
          <Download />
          {busy
            ? t('common.states.processing')
            : current
              ? t('transfer.downloadAs', { format: extension(current) })
              : t('common.actions.download')}
        </button>
      </footer>
    </DownloadDialog>
  );
}
