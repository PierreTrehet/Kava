import { Select } from '@/components/ui/Select';
import { Check, Download, SlidersHorizontal } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { MediaFormat } from '@/lib/ipc';
import { PlatformSignal } from '@/components/library/PlatformSignal';
import { sourceText } from '@/components/icons/SourceLabel';
import { resolveSourceLabel } from '@/lib/sourceLabels';
import { formatBytes, formatDuration } from '@/lib/mediaFormat';
import {
  describeFormat,
  formatCodecBadge,
  formatResolution,
  humanizeBitrate
} from '@/features/analysis/format-utils';
import type { AnalyzeMeta, DownloadPlan } from './types';
import DownloadDialog from './DownloadDialog';
import { hasUnconfirmedAudio } from './videoPlan';

type Props = {
  scope?: React.ReactNode;
  options?: React.ReactNode;
  blocked?: boolean;
  meta: AnalyzeMeta;
  progressive: MediaFormat[];
  adaptive: MediaFormat[];
  audio: MediaFormat[];
  subtitles: MediaFormat[];
  conversion: DownloadPlan | null;
  plans: Record<string, DownloadPlan | null>;
  selected: Record<string, boolean>;
  busy: boolean;
  onClose: () => void;
  onToggle: (id: string, checked: boolean) => void;
  onSelectAll: () => void;
  onClear: () => void;
  onAudio: (id: string, audioId: string) => void;
  onDownload: (plan: DownloadPlan) => void;
  onDownloadAll: () => void;
};
export default function ExpertDialog({
  scope,
  options,
  blocked,
  meta,
  progressive,
  adaptive,
  audio,
  subtitles,
  conversion,
  plans,
  selected,
  busy,
  onClose,
  onToggle,
  onSelectAll,
  onClear,
  onAudio,
  onDownload,
  onDownloadAll
}: Props) {
  const { t, i18n } = useTranslation();
  const count = Object.keys(selected).length;
  const total = Object.values(plans).filter(Boolean).length;
  const noAudioMetadata =
    progressive.length > 0 && progressive.every(hasUnconfirmedAudio);
  const groups = [
    { id: 'progressive', formats: progressive },
    { id: 'adaptive', formats: adaptive },
    { id: 'audio', formats: conversion ? [...audio, conversion.format] : audio }
  ];
  return (
    <DownloadDialog
      busy={busy}
      title={t('downloads.expertModal.title')}
      icon={SlidersHorizontal}
      onClose={onClose}
      description={[
        meta.title,
        sourceText(resolveSourceLabel(meta.source, meta.url), t),
        formatDuration(meta.duration)
      ].join('  ·  ')}
    >
      {scope}
      {options}
      <PlatformSignal url={meta.url} brief />
      <div className="k-wrap">
        <strong role="status" aria-atomic="true">
          {t('downloads.playlist.modal.selectionCount', {
            selected: count,
            total
          })}
        </strong>
        {!!total && (
          <button
            className="k-button soft"
            disabled={busy}
            onClick={count === total ? onClear : onSelectAll}
          >
            <Check />
            {t(
              count === total
                ? 'common.actions.deselectAll'
                : 'common.actions.selectAll'
            )}
          </button>
        )}
        <button
          className="k-button primary ms-auto"
          disabled={
            busy ||
            blocked ||
            !count ||
            Object.keys(selected).some((id) => !plans[id])
          }
          onClick={onDownloadAll}
        >
          <Download />
          {busy
            ? t('common.states.processing')
            : t('downloads.playlist.modal.downloadSelection')}
        </button>
      </div>
      <div className="k-scroll expert-formats">
        {!total && <p role="alert">{t('downloads.formats.emptyMessage')}</p>}
        {groups.map(
          (group) =>
            group.formats.length > 0 && (
              <section
                className="expert-list"
                data-kind={group.id}
                key={group.id}
              >
                <h4
                  title={
                    group.id === 'adaptive' && !audio.length
                      ? t('downloads.formats.audio.noAudioAvailable')
                      : t('downloads.formats.' + group.id + '.description')
                  }
                >
                  {group.id === 'adaptive' && !audio.length
                    ? t('downloads.formats.audio.videoOnly')
                    : t('downloads.formats.' + group.id + '.title')}
                </h4>
                {group.id === 'adaptive' && !audio.length && (
                  <p className="k-muted k-text">
                    {t('downloads.formats.audio.noAudioAvailable')}
                  </p>
                )}
                {group.id === 'progressive' && noAudioMetadata && (
                  <p className="k-muted k-text">
                    {t('downloads.formats.progressive.unknown')}
                  </p>
                )}
                {group.formats.map((format) => {
                  const id = format.formatId;
                  const plan = plans[id];
                  const size = format.filesize || format.filesizeApprox;
                  const detail = [
                    formatResolution(format),
                    format.dynamicRange,
                    format.language,
                    format.formatNote,
                    hasUnconfirmedAudio(format) &&
                      !noAudioMetadata &&
                      t('downloads.formats.progressive.unknown')
                  ]
                    .filter(Boolean)
                    .join(' · ');
                  return (
                    <div
                      key={id}
                      className="expert-row"
                      data-selected={Boolean(selected[id])}
                    >
                      <label>
                        <input
                          type="checkbox"
                          disabled={busy || !plan}
                          checked={Boolean(selected[id])}
                          onChange={(event) =>
                            onToggle(id, event.target.checked)
                          }
                          aria-label={
                            t('downloads.playlist.modal.columns.select') +
                            ' ' +
                            (describeFormat(format) || id)
                          }
                        />
                        <strong>
                          {Array.from(new Set(formatCodecBadge(format))).join(
                            ' · '
                          ) || id}
                        </strong>
                      </label>
                      <span className="k-muted" title={detail}>
                        {detail}
                      </span>
                      <span>
                        {humanizeBitrate(
                          format.kind === 'audio'
                            ? (format.abr ?? format.tbr)
                            : format.tbr
                        ) || '—'}
                      </span>
                      <span>
                        {size
                          ? (format.filesize && !plan?.isConversion
                              ? ''
                              : '≈ ') + formatBytes(size, i18n.language)
                          : '—'}
                      </span>
                      <button
                        type="button"
                        className="k-button"
                        disabled={busy || !plan || blocked}
                        onClick={() => {
                          if (plan && !blocked) onDownload(plan);
                        }}
                      >
                        <Download />
                        {t(
                          plan?.isConversion
                            ? 'downloads.formats.audio.downloadMp3'
                            : 'common.actions.download'
                        )}
                      </button>
                      {group.id === 'adaptive' && audio.length > 0 && (
                        <label className="expert-pair">
                          {t('downloads.formats.audio.associatedLabel')}
                          <Select
                            className="k-field"
                            value={plan?.audioId ?? ''}
                            disabled={busy}
                            onChange={(event) =>
                              onAudio(id, event.target.value)
                            }
                          >
                            {audio.map((track) => (
                              <option
                                key={track.formatId}
                                value={track.formatId}
                              >
                                {describeFormat(track) || track.formatId}
                              </option>
                            ))}
                          </Select>
                        </label>
                      )}
                    </div>
                  );
                })}
              </section>
            )
        )}
        {conversion && (
          <p className="k-muted k-text">
            {t('downloads.formats.audio.mp3Hint')}
          </p>
        )}
        {!!subtitles.length && (
          <details>
            <summary className="cursor-pointer font-bold">
              {t('downloads.formats.subtitles.title')} · {subtitles.length}
            </summary>
            <p className="k-text">{t('downloads.formats.subtitles.notice')}</p>
            <ul className="k-muted k-text">
              {subtitles.map((format) => (
                <li key={format.formatId}>
                  {format.language?.toUpperCase() ??
                    t('downloads.formats.subtitles.unknownLanguage')}{' '}
                  ·{' '}
                  {(
                    format.displayExt ??
                    format.containerExt ??
                    'SUB'
                  ).toUpperCase()}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </DownloadDialog>
  );
}
