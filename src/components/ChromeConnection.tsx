import { invoke } from '@tauri-apps/api/core';
import {
  CircleCheck,
  FolderOpen,
  Link2,
  Unlink,
  RefreshCw
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isTauriApp } from '@/lib/tauri';

type Connection = {
  status:
    'host' | 'other' | 'absent' | 'legacy' | 'ready' | 'offline' | 'engine';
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
  const [report, setReport] = useState<Connection>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [confirm, setConfirm] = useState(false);
  if (!isTauriApp()) return null;

  async function act(operation?: 'link' | 'folder' | 'unlink') {
    if (busy) return;
    setBusy(true);
    setError(false);
    setConfirm(false);
    try {
      const result = operation
        ? await invoke<Connection>('chrome_connect', { operation })
        : await invoke<Connection>('chrome_test');
      setReport(result);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  const managed =
    report && report.status !== 'host' && report.status !== 'other';
  return (
    <section aria-label="Chrome" className="flex min-w-0 flex-col gap-2">
      <h2 className="k-subtitle">Chrome</h2>
      <p className="k-text k-muted">{t('chrome.help')}</p>
      <div className="k-wrap">
        <button
          type="button"
          className="k-button"
          disabled={busy}
          onClick={() => void act('link')}
        >
          <Link2 aria-hidden />
          {t('chrome.link')}
        </button>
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
      <div className="k-text" role="status" aria-live="polite">
        {busy
          ? t('chrome.busy')
          : error
            ? t('chrome.error')
            : report && (
                <span className="k-wrap">
                  {report.status === 'ready' && (
                    <CircleCheck className="size-4" aria-hidden />
                  )}
                  <span>{t('chrome.' + report.status)}</span>
                </span>
              )}
      </div>
      {report && (
        <>
          <p className="k-text k-muted" dir="ltr">
            Kava {report.app} · Chrome {report.extension ?? '—'} ·{' '}
            {t('chrome.package')} {report.supported}
            <br />
            yt-dlp {report.ytDlp ?? '—'} · FFmpeg {report.ffmpeg ?? '—'} ·
            FFprobe {report.ffprobe ?? '—'}
          </p>
          <code className="k-text select-text break-all" dir="ltr">
            {report.path}
          </code>
          {managed && <p className="k-text">{t('chrome.install')}</p>}
          <p className="k-text k-muted">{t('chrome.update')}</p>
        </>
      )}
    </section>
  );
}
