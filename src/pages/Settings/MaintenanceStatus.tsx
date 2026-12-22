import { useTranslation } from 'react-i18next';
import { LoaderCircle, X } from 'lucide-react';
import { cancelUpdate, type PackageKey } from '@/lib/ipc';
import { useRuntimeHealthStore } from '@/store/runtimeHealthStore';
import { toast } from 'sonner';

const labels: Record<PackageKey, string> = {
  ytDlp: 'yt-dlp',
  ffmpeg: 'FFmpeg + FFprobe',
  mpv: 'mpv',
  kava: 'Kava'
};

export default function MaintenanceStatus({
  enabled,
  resolveError
}: {
  enabled: boolean;
  resolveError: (message: string) => string;
}) {
  const { t, i18n } = useTranslation();
  const event = useRuntimeHealthStore((s) => s.event);
  const report = useRuntimeHealthStore((s) => s.maintenance);
  const running = useRuntimeHealthStore((s) => s.running);
  const failure = useRuntimeHealthStore((s) => s.failure);
  const busy = running && running !== 'status';
  const next =
    enabled && report?.nextCheckAt
      ? new Date(report.nextCheckAt * 1000).toLocaleString(i18n.language, {
          dateStyle: 'medium',
          timeStyle: 'short'
        })
      : null;
  const transfer = event?.progress;
  const percent = transfer?.total
    ? Math.min(100, Math.floor((100 * transfer.bytes) / transfer.total))
    : undefined;
  const failures = report
    ? (Object.keys(report.packages) as PackageKey[]).filter(
        (key) => report.packages[key]?.error
      )
    : [];
  const stop = async () => {
    try {
      await cancelUpdate();
    } catch {
      toast.error(t('settings.system.errors.updateFailed'));
    }
  };
  return (
    <div className="maintenance k-text">
      <p className="k-muted">
        {t(enabled ? 'maintenance.summary' : 'maintenance.off')}
        {next && !busy && <> · {t('maintenance.next', { date: next })}</>}
      </p>
      {busy && (
        <div className="maintenance-task" role="status">
          <LoaderCircle aria-hidden className="animate-spin" />
          <div className="min-w-0 flex-1">
            <strong>
              {event && labels[event.group] + ' · '}
              {t(
                event?.phase === 'verifying'
                  ? 'manager.verifying'
                  : event?.phase === 'downloading'
                    ? 'maintenance.downloading'
                    : 'settings.system.checkingNow'
              )}
            </strong>
            {percent !== undefined && <> {percent} %</>}
            <progress
              aria-label={t('maintenance.downloading')}
              max={100}
              value={percent}
            />
          </div>
          <button
            type="button"
            className="k-button"
            onClick={() => void stop()}
          >
            <X />
            {t('common.actions.cancel')}
          </button>
        </div>
      )}
      {!busy && failure && (
        <p className="pref-warning" role="status">
          {resolveError(failure)}
        </p>
      )}
      {!busy &&
        !failure &&
        failures.map((key) => (
          <p key={key} className="pref-warning" role="status">
            <b>{labels[key]}</b> ·{' '}
            {resolveError(report?.packages[key]?.error ?? '')}
          </p>
        ))}
      {!busy && !failure && !failures.length && !!report?.updated.length && (
        <p className="maintenance-done" role="status">
          {t('maintenance.done', {
            names: report.updated.map((key) => labels[key]).join(', ')
          })}
        </p>
      )}
    </div>
  );
}
