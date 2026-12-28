import { PickFile } from './ConversionPicker';
import { openBatch } from './batch';
import { resultFor } from '@/lib/conversionBatch';
import type { PickerContext } from '@/lib/conversionPicker';
import { useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  Film,
  FolderOpen,
  History,
  Layers,
  Music,
  Play,
  Plus,
  AudioLines,
  Trash2,
  X
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { openPath, type ConversionJob } from '@/lib/ipc';
import { conversionPathKey } from '@/lib/conversion';
import { useConversionStore } from '@/store/conversionStore';
import { formatBytes, formatTime } from '@/lib/mediaFormat';
import type { LibraryEntry } from '@/store/libraryStore';
import { MediaArtwork } from '@/components/media/MediaArtwork';
import './conversions.css';

const isActive = (job: ConversionJob) =>
  job.status === 'queued' ||
  job.status === 'running' ||
  job.status === 'paused';
type Props = {
  items: LibraryEntry[];
  onConvert: (entry: LibraryEntry, context?: PickerContext) => void;
  onPlay: (entry: LibraryEntry) => void;
};

function JobRow({
  job,
  entry,
  result,
  onPlay,
  onConvert
}: {
  job: ConversionJob;
  entry?: LibraryEntry;
  result?: LibraryEntry;
  onPlay: Props['onPlay'];
  onConvert: Props['onConvert'];
}) {
  const { t, i18n } = useTranslation();
  const remove = useConversionStore((s) => s.remove);
  const cancel = useConversionStore((s) => s.cancel);
  const label = job.output_path || job.desired_path;
  const folder = label.replace(/[^/\\]+$/, '');
  const title = entry?.title || job.source_path.split(/[/\\]/).pop() || label;
  const percent = Math.min(99, Math.max(0, Math.round(job.progress ?? 0)));
  const active = isActive(job);
  const { batch, exceeded } = useMemo(() => resultFor(job), [job]);
  const copying = useMemo(() => {
    try {
      return JSON.parse(job.params_json || '{}').options?.remux === true;
    } catch {
      return false;
    }
  }, [job.params_json]);
  const run = (action: Promise<unknown>) =>
    void action.catch(() => toast.error(t('manager.actionFailed')));
  const msg = job.error_message;
  const reason =
    msg === 'RECOVERED'
      ? t('manager.conversionInterrupted')
      : t(
          'downloads.issues.' +
            (msg && /^[A-Z_]+$/.test(msg) ? msg : 'POSTPROCESSING_FAILED'),
          { defaultValue: t('downloads.issues.POSTPROCESSING_FAILED') }
        );
  const source = job.source_path.split('.').pop()?.toUpperCase();
  return (
    <article className="k-job">
      <span className="convert-cover">
        <MediaArtwork
          source={entry?.artworkPath}
          mediaPath={entry?.path}
          revision={entry?.sizeBytes}
          title={title}
          kind={entry?.kind}
        />
      </span>
      <div className="min-w-0">
        <h3 className="k-minor truncate" title={label}>
          {title}
        </h3>
        <p className="k-muted k-text truncate">
          {source} → {job.target_container.toUpperCase()}
          {copying
            ? ' · ' + t('conversion.tools.copy')
            : active &&
              job.stage === 'encode' &&
              ' · ' + t('conversion.progress.stage.encode')}
        </p>
        {label && (
          <p className="convert-path k-muted truncate" title={label} dir="auto">
            {label.split(/[\\/]/).pop()}
          </p>
        )}
        {job.status === 'error' && (
          <p className="k-text text-coral">{reason}</p>
        )}
        {job.status === 'error' && batch && !entry && (
          <p className="k-text">{t('conversion.batch.expired')}</p>
        )}
        {batch && (
          <p className="convert-path k-muted">
            {batch.profile.name ||
              t(
                batch.profile.format === 'phone'
                  ? 'conversion.batch.phone'
                  : batch.profile.format === 'mp3'
                    ? 'conversion.batch.audio'
                    : 'conversion.batch.custom'
              )}
            {batch.profile.maxBytes &&
              ' · ≤ ' + formatBytes(batch.profile.maxBytes, i18n.language)}
          </p>
        )}
        {exceeded && (
          <p role="alert" className="k-text text-coral">
            {t('conversion.batch.exceeded')}
          </p>
        )}
      </div>
      <div className="k-job-status">
        <strong
          className={job.status === 'error' ? 'text-coral' : 'text-emerald'}
        >
          {t('conversion.progress.status.' + job.status)}{' '}
          {active && percent + ' %'}
        </strong>
        {active ? (
          <>
            <progress max={100} value={percent} aria-label={title} />
            <small>
              {[
                job.rate_bps && formatBytes(job.rate_bps, i18n.language) + '/s',
                job.eta_sec && '≈ ' + formatTime(job.eta_sec)
              ]
                .filter(Boolean)
                .join(' · ')}
            </small>
          </>
        ) : (
          <small>
            {job.size_bytes
              ? formatBytes(job.size_bytes, i18n.language) + ' · '
              : ''}
            <time dateTime={job.updated_at}>
              {new Date(job.updated_at).toLocaleDateString(i18n.language)}
            </time>
          </small>
        )}
      </div>
      <div className="k-wrap justify-end">
        {active ? (
          <button className="k-button" onClick={() => run(cancel(job.id))}>
            <X />
            {t('common.actions.cancel')}
          </button>
        ) : (
          <>
            {job.status === 'done' && result && (
              <button
                className="k-button soft"
                title={t('conversion.tools.play')}
                aria-label={t('conversion.tools.play')}
                onClick={() => onPlay(result)}
              >
                <Play />
                <span className="wide-label">{t('library.actions.play')}</span>
              </button>
            )}
            {job.status === 'done' && folder && (
              <button
                className="k-button"
                title={t('manager.openFolder')}
                aria-label={t('manager.openFolder')}
                onClick={() => run(openPath(folder))}
              >
                <FolderOpen />
                <span className="wide-label">{t('manager.openFolder')}</span>
              </button>
            )}
            {job.status === 'error' && batch && entry && (
              <button
                className="k-button"
                onClick={() => openBatch([entry], { profile: batch.profile })}
              >
                {t('common.actions.retry')}
              </button>
            )}
            {job.status === 'error' && entry && !batch && (
              <button className="k-button" onClick={() => onConvert(entry)}>
                {t('common.actions.retry')}
              </button>
            )}
            <button
              className="k-icon danger"
              title={t('manager.removeHistory')}
              aria-label={t('manager.removeHistory')}
              onClick={() => run(remove(job.id))}
            >
              <Trash2 />
            </button>
          </>
        )}
      </div>
    </article>
  );
}

export function ConversionsPage({ items, onConvert, onPlay }: Props) {
  const { t } = useTranslation();
  const jobs = useConversionStore((s) => s.jobs);
  const [limit, setLimit] = useState(20);
  const [picker, setPicker] = useState<PickerContext>();
  const [multiple, setMultiple] = useState(false);
  const index = useMemo(
    () => new Map(items.map((entry) => [conversionPathKey(entry.path), entry])),
    [items]
  );
  const active = jobs.filter(isActive);
  const finished = jobs
    .filter((job) => !isActive(job))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  const row = (job: ConversionJob) => (
    <JobRow
      key={job.id}
      job={job}
      entry={index.get(conversionPathKey(job.source_path))}
      result={
        job.output_path
          ? index.get(conversionPathKey(job.output_path))
          : undefined
      }
      onPlay={onPlay}
      onConvert={onConvert}
    />
  );
  return (
    <section className="k-page conversion-page">
      <header className="k-separator">
        <div className="k-line">
          <h1 className="k-heading">{t('manager.conversions')}</h1>
          <button
            className="k-button"
            disabled={!items.length}
            onClick={() => {
              setMultiple(true);
              setPicker({ kind: 'all' });
            }}
          >
            <Layers />
            {t('conversion.batch.convert')}
          </button>
          <button
            className="k-button primary"
            disabled={!items.length}
            onClick={() => setPicker({ kind: 'all' })}
          >
            <Plus />
            {t('workspace.newConversion')}
          </button>
        </div>
        <p className="k-muted mt-3">{t('conversion.progress.description')}</p>
      </header>
      <div className="k-scroll">
        {Boolean(active.length) && (
          <section>
            <h2 className="k-subtitle">{t('manager.active')}</h2>
            <div className="k-row-list">{active.map(row)}</div>
          </section>
        )}
        {Boolean(finished.length) && (
          <section>
            <h2 className="k-subtitle">{t('workspace.history')}</h2>
            <div className="k-row-list">
              {finished.slice(0, limit).map(row)}
            </div>
            {finished.length > limit && (
              <button
                className="k-button"
                onClick={() => setLimit((n) => n + 20)}
              >
                {t('manager.showMore')}
              </button>
            )}
          </section>
        )}
        {!jobs.length && (
          <div className="k-empty">
            {items.length ? <History /> : <ArrowLeftRight />}
            <strong className="k-minor">
              {t('conversion.progress.empty.title')}
            </strong>
            <p>
              {t(
                items.length
                  ? 'conversion.progress.empty.subtitle'
                  : 'library.list.empty.subtitle'
              )}
            </p>
          </div>
        )}
      </div>
      <footer className="k-wrap">
        {(['audio', 'video'] as const).map((kind) => (
          <button
            className="k-button"
            key={kind}
            disabled={!items.some((item) => item.kind === kind)}
            onClick={() => setPicker({ kind })}
          >
            {kind === 'audio' ? <Music /> : <Film />}
            {t('workspace.convert.' + kind)}
          </button>
        ))}
        <button
          className="k-button"
          disabled={!items.some((item) => item.kind === 'video')}
          onClick={() => setPicker({ kind: 'video', extract: true })}
        >
          <AudioLines />
          {t('conversion.tools.extract')}
        </button>
      </footer>
      {picker && (
        <PickFile
          context={picker}
          items={items}
          onClose={() => {
            setPicker(undefined);
            setMultiple(false);
          }}
          onConvert={onConvert}
          onMultiple={multiple ? (entries) => openBatch(entries) : undefined}
        />
      )}
    </section>
  );
}
