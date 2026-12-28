import { invoke } from '@tauri-apps/api/core';
import {
  CircleAlert,
  CircleCheck,
  FolderOpen,
  Link2,
  Unlink,
  RefreshCw
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isTauriApp } from '@/lib/tauri';

type Registration = {
  status: 'host' | 'copy' | 'other' | 'linked';
  path: string;
};

type Diagnostic = {
  status:
    | Exclude<Registration['status'], 'linked'>
    | 'absent'
    | 'legacy'
    | 'ready'
    | 'offline'
    | 'engine';
  app: string;
  extension?: string | null;
  supported: string;
  path: string;
  ytDlp?: string | null;
  ffmpeg?: string | null;
  ffprobe?: string | null;
};

export function ChromeConnection() {
  const { t } = useTranslation();
  const [report, setReport] = useState<Registration | Diagnostic>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<'error' | 'offline'>();
  const [confirm, setConfirm] = useState(false);
  const [relinked, setRelinked] = useState(false);
  useEffect(() => {
    if (!isTauriApp()) return;
    let mounted = true;
    // Read the registration only. Testing the engines is an explicit action.
    void invoke<Registration>('chrome_status')
      .then((value) => {
        if (mounted) setReport(value);
      })
      .catch(() => {
        if (mounted) setError('error');
      })
      .finally(() => {
        if (mounted) setBusy(false);
      });
    return () => {
      mounted = false;
    };
  }, []);
  if (!isTauriApp()) return null;

  const anotherCopy = report?.status === 'copy';
  const foreign = report?.status === 'other';
  const managed =
    report && report.status !== 'host' && !anotherCopy && !foreign;

  async function act(operation?: 'link' | 'folder' | 'unlink') {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    setConfirm(false);
    setRelinked(false);
    try {
      const result = operation
        ? await invoke<Diagnostic>('chrome_connect', { operation })
        : await invoke<Diagnostic>('chrome_test');
      setReport(result);
      setRelinked(
        operation === 'link' && anotherCopy && result.status === 'absent'
      );
    } catch (reason) {
      // The old process can still hold the pipe after the registration moved.
      // Keep the explicit retry available without replacing the saved setting.
      if (reason === 'offline' && operation === 'link') setError('offline');
      else {
        setReport(undefined);
        setError('error');
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Chrome" className="flex min-w-0 flex-col gap-2">
      <h2 className="k-subtitle">Chrome</h2>
      {!foreign && !anotherCopy && (
        <p className="k-text k-muted">{t('chrome.help')}</p>
      )}
      <div className="k-text" role="status" aria-live="polite">
        {busy ? (
          t('chrome.busy')
        ) : error ? (
          <span>{t('chrome.' + error)}</span>
        ) : (
          report && (
            <span className="flex items-start gap-2">
              {report.status === 'ready' && (
                <CircleCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
              )}
              {(anotherCopy || foreign) && (
                <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              )}
              <span>
                {t(relinked ? 'chrome.retry' : 'chrome.' + report.status)}
              </span>
            </span>
          )
        )}
      </div>
      {anotherCopy && (
        <div className="k-wrap k-text">
          <span className="k-muted">{t('chrome.current')}</span>
          <code className="select-text break-all" dir="ltr">
            {report.path}
          </code>
        </div>
      )}
      <div className="k-wrap">
        {report && !foreign && (
          <button
            type="button"
            className={anotherCopy ? 'k-button primary' : 'k-button'}
            disabled={busy}
            onClick={() => void act('link')}
          >
            <Link2 aria-hidden />
            {t(anotherCopy ? 'chrome.relink' : 'chrome.link')}
          </button>
        )}
        <button
          type="button"
          className="k-button quiet"
          disabled={busy}
          onClick={() => void act()}
        >
          <RefreshCw aria-hidden />
          {t('chrome.test')}
        </button>
        {managed && (
          <>
            <button
              type="button"
              className="k-button quiet"
              disabled={busy}
              onClick={() => void act('folder')}
            >
              <FolderOpen aria-hidden />
              {t('chrome.folder')}
            </button>
            <button
              type="button"
              className="k-button quiet"
              disabled={busy}
              onClick={() => setConfirm(true)}
            >
              <Unlink aria-hidden />
              {t('chrome.unlink')}
            </button>
          </>
        )}
      </div>
      {confirm && (
        <div className="k-wrap">
          <span className="k-text">{t('chrome.confirm')}</span>
          <button
            type="button"
            className="k-button"
            onClick={() => void act('unlink')}
          >
            {t('chrome.unlink')}
          </button>
          <button
            type="button"
            className="k-button quiet"
            onClick={() => setConfirm(false)}
          >
            {t('chrome.cancel')}
          </button>
        </div>
      )}
      {report && 'app' in report && (
        <>
          <p className="k-text k-muted" dir="ltr">
            Kava {report.app} · Chrome {report.extension ?? '—'} ·{' '}
            {t('chrome.package')} {report.supported}
            <br />
            yt-dlp {report.ytDlp ?? '—'} · FFmpeg {report.ffmpeg ?? '—'} ·
            FFprobe {report.ffprobe ?? '—'}
          </p>
          {!anotherCopy && (
            <code className="k-text select-text break-all" dir="ltr">
              {report.path}
            </code>
          )}
          {managed && !relinked && (
            <p className="k-text">{t('chrome.install')}</p>
          )}
          {!foreign && !anotherCopy && !relinked && (
            <p className="k-text k-muted">{t('chrome.update')}</p>
          )}
        </>
      )}
    </section>
  );
}
