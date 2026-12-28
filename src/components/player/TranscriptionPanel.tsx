import { useTranslation } from 'react-i18next';
import { useEffect, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { Captions, Download, Trash2 } from 'lucide-react';
import type { LibraryEntry } from '@/store/libraryStore';
import {
  chooseTrack,
  refreshTracks,
  useListening
} from '@/store/listeningStore';
import { formatBytes } from '@/lib/mediaFormat';
import { clockLabel } from '@/lib/playbackTools';
import {
  speechBudget,
  speechLanguages,
  speechLanguage
} from '@/lib/spokenMedia';
import { captionLibrary } from '@/lib/captionLibrary';
import { parseCaptions } from '@/lib/captions';
import { ToolBody, ConfirmChoice } from '@/pages/Library/LibraryTools';
import { usePassage } from './usePassage';

type Installed = { ready: boolean; free?: number; occupied: number };
type SpeechResult = { vtt: string; elapsed: number };
const inspect = () => invoke<Installed>('passage_status');

export function TranscriptionPanel({
  entry,
  edit
}: {
  entry: LibraryEntry;
  edit: () => void;
}) {
  const { t, i18n } = useTranslation();
  const names = new Intl.DisplayNames([i18n.language], { type: 'language' });
  const bytes = (v: number) => formatBytes(v, i18n.language);
  const info = useListening((s) => s.metadata[entry.id]);
  const [status, show] = useState<Installed>();
  const [lang, choose] = useState(() =>
    speechLanguage(
      info?.streams.find((s) => s.kind === 'audio')?.language ?? 'auto'
    )
  );
  const [index, include] = useState(false);
  const [ask, confirm] = useState(false);
  const [failure, failed] = useState(false);
  const [done, finish] = useState(false);
  const [draft, preview] = useState('');
  const { work, busy, progress, error, result, stop } = usePassage();
  const duration = info?.durationSec ?? entry.durationSec ?? 0;
  const budget = speechBudget(duration, !!status?.ready);
  const low = status?.free !== undefined && status.free < budget.total;
  useEffect(() => {
    if (!isTauri()) return;
    let live = true;
    void inspect()
      .then((s) => {
        if (live) show(s);
      })
      .catch(() => {
        if (live) failed(true);
      });
    return () => {
      live = false;
    };
  }, []);
  const change = (type: 'install' | 'uninstall') => {
    confirm(false);
    finish(false);
    void work<Installed>({ type }, (s) => {
      show(s);
      return s.ready
        ? t('listening.toolsVerified')
        : t('listening.toolsRemoved');
    });
  };
  const start = () => {
    finish(false);
    preview('');
    void work<SpeechResult>(
      { type: 'transcribe', id: entry.id, language: lang },
      async ({ vtt, elapsed }) => {
        const cues = parseCaptions(vtt);
        const key = 'voice.' + crypto.randomUUID();
        const label =
          t('listening.transcription') +
          ' · ' +
          new Date().toLocaleString(i18n.language);
        await captionLibrary.save({
          mediaId: entry.id,
          key,
          label,
          language: lang === 'auto' ? undefined : lang,
          indexed: index,
          cues
        });
        if (index) useListening.getState().set({ useTextIndex: true });
        if (entry.kind === 'video') chooseTrack(entry.id, { source: key });
        refreshTracks();
        finish(true);
        preview(
          cues
            .slice(0, 4)
            .map((c) => c.text)
            .join(' ')
        );
        return t('listening.transcribed', {
          total: cues.length,
          time: clockLabel(elapsed / 1000)
        });
      }
    );
  };
  return (
    <>
      <ToolBody
        busy={busy}
        error={error || (failure ? t('listening.cannotCheckTools') : '')}
      >
        <h3 className="k-minor">{t('listening.transcribeHere')}</h3>
        <p className="k-muted">{t('listening.speechHint')}</p>
        {(!entry.path || entry.missing) && (
          <p className="tools-error">{t('listening.speechLocal')}</p>
        )}
        <section className="tools-box">
          <label>
            {t('listening.spoken')}
            <select value={lang} onChange={(e) => choose(e.target.value)}>
              <option value="auto">{t('listening.detect')}</option>
              {speechLanguages.map((code) => (
                <option key={code} value={code}>
                  {names.of(code)}
                </option>
              ))}
            </select>
          </label>
          <dl className="tools-record">
            <dt>{t('listening.duration')}</dt>
            <dd>{duration ? clockLabel(duration) : t('listening.unknown')}</dd>
            <dt>{t('listening.estimated')}</dt>
            <dd>
              {budget.undetermined ? t('listening.perHour') + ' · ' : ''}
              {t('listening.cpuEstimate', {
                fast: clockLabel(budget.fast),
                slow: clockLabel(budget.slow)
              })}
            </dd>
            <dt>{t('listening.required')}</dt>
            <dd>
              {budget.undetermined
                ? t('listening.hourSize', { size: bytes(budget.total) })
                : bytes(budget.total)}
              {budget.download
                ? ' · ' +
                  t('listening.includesDownload', {
                    size: bytes(budget.download)
                  })
                : ''}
            </dd>
            <dt>{t('listening.available')}</dt>
            <dd>
              {status?.free !== undefined
                ? bytes(status.free)
                : t('listening.unknown')}
            </dd>
          </dl>
          {low && <p className="tools-error">{t('listening.freeSpace')}</p>}
          <label>
            <input
              type="checkbox"
              checked={index}
              onChange={(e) => include(e.target.checked)}
            />
            {t('listening.includeTranscript')}
          </label>
          <button
            className="k-button primary self-start"
            onClick={start}
            disabled={low || !status?.ready || !entry.path || entry.missing}
          >
            <Captions />
            {t('listening.transcribe')}
          </button>
        </section>
        {result && <p role="status">{result}</p>}
        {done && (
          <section className="tools-box">
            <p>{draft}</p>
            <p className="k-muted">{t('listening.transcriptDone')}</p>
            <button className="k-button self-start" onClick={edit}>
              {t('listening.editTranscript')}
            </button>
          </section>
        )}
        <section className="tools-box">
          <strong>{t('listening.baseModel')}</strong>
          {!isTauri() ? (
            <p>{t('listening.windowsOnly')}</p>
          ) : !status ? (
            <p>{t('listening.checkingEngine')}</p>
          ) : (
            <>
              {status.ready ? (
                <p>
                  {t('listening.verifiedEngine')} · {bytes(status.occupied)}
                </p>
              ) : (
                <>
                  <p>{t('listening.installHint')}</p>
                  <button
                    className="k-button self-start"
                    disabled={low}
                    onClick={() => change('install')}
                  >
                    <Download />
                    {t('listening.install')} · {bytes(budget.download)}
                  </button>
                </>
              )}
              {status.occupied > 0 && (
                <button
                  className="panel-text-action self-start"
                  onClick={() => confirm(true)}
                >
                  <Trash2 size={14} />
                  {t('listening.uninstallSpeech')}
                </button>
              )}
              {ask && (
                <ConfirmChoice
                  question={t('listening.confirmUninstall')}
                  action={t('listening.removeTools')}
                  accept={() => change('uninstall')}
                  cancel={() => confirm(false)}
                />
              )}
            </>
          )}
        </section>
      </ToolBody>
      {busy && (
        <div className="tools-box">
          <span role="status">
            {progress?.label || t('listening.preparing')}
          </span>
          {!!progress?.total && (
            <progress
              aria-label={progress.label}
              value={progress.done ?? 0}
              max={progress.total}
            />
          )}
          <div className="k-wrap">
            <button className="k-button" onClick={stop}>
              {t('listening.cancel')}
            </button>
            <span className="k-muted">{t('listening.closingStops')}</span>
          </div>
        </div>
      )}
    </>
  );
}
