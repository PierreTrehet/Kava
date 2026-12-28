import { useTranslation } from 'react-i18next';
import { useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { BookmarkPlus, FileDown, Repeat2 } from 'lucide-react';
import { usePlayerStore } from '@/store/playerStore';
import { useListening } from '@/store/listeningStore';
import { isDiscreet } from '@/store/deskStore';
import type { LibraryEntry } from '@/store/libraryStore';
import { clockLabel, clipRange } from '@/lib/playbackTools';
import { canPlay } from '@/lib/hybrid';
import { estimateExcerpt } from '@/lib/spokenMedia';
import { formatBytes } from '@/lib/mediaFormat';
import { ToolBody } from '@/pages/Library/LibraryTools';
import {
  jump,
  playSpan,
  stopLoop,
  markHere,
  currentTime
} from './listeningControl';
import { usePassage } from './usePassage';

export function ClipPanel({ entry }: { entry: LibraryEntry }) {
  const { t, i18n } = useTranslation();
  const active = useListening((s) => s.loop?.id === entry.id);
  const anchor = useListening.getState().anchor;
  const duration = usePlayerStore(
    (s) => (s.currentId === entry.id && s.durationSec) || entry.durationSec || 0
  );
  const now = currentTime(entry);
  const start = anchor?.id === entry.id ? anchor.start : now;
  const end =
    anchor?.id === entry.id && anchor.end
      ? anchor.end
      : Math.min(start + 15, duration || start + 15);
  const [a, first] = useState(clockLabel(start));
  const [b, last] = useState(clockLabel(end));
  const [name, rename] = useState('');
  const [mode, select] = useState<'fast' | 'exact'>('exact');
  const [saved, record] = useState<{
    start: number;
    end: number;
    name: string;
  }>();
  const { work, busy, error, progress, result, stop, run } = usePassage();
  const span = clipRange(a, b, duration);
  const ready =
    span &&
    saved &&
    span.start === saved.start &&
    span.end === saved.end &&
    name === saved.name;
  const canSave = !entry.preview && !isDiscreet(entry.id);
  const target = span && estimateExcerpt(entry, span, mode === 'exact');
  const save = () =>
    void run(() => {
      if (!span) return;
      markHere(
        entry,
        name || t('listening.excerpt') + ' · ' + a + ' – ' + b,
        span.start,
        span.end
      );
      record({ ...span, name });
    }, t('listening.spanAdded'));
  const exportClip = () => {
    if (!span || !ready || !target) return;
    void work<string | null>(
      {
        type: 'clip',
        id: entry.id,
        ...span,
        exact: mode === 'exact',
        name: target.name
      },
      (output) =>
        output
          ? t('listening.clipSaved') + ' · ' + output
          : t('listening.clipCancelled')
    );
  };
  return (
    <>
      <ToolBody busy={busy} error={error}>
        <h3 className="k-minor">{t('listening.abLoop')}</h3>
        <p className="k-muted">{t('listening.loopHint')}</p>
        <div className="tools-twos">
          <label>
            {t('listening.startA')}
            <input
              dir="ltr"
              value={a}
              onChange={(e) => first(e.target.value)}
            />
          </label>
          <label>
            {t('listening.endB')}
            <input dir="ltr" value={b} onChange={(e) => last(e.target.value)} />
          </label>
          <button
            className="k-button"
            onClick={() => first(clockLabel(currentTime(entry)))}
          >
            {t('listening.useA')}
          </button>
          <button
            className="k-button"
            onClick={() => last(clockLabel(currentTime(entry)))}
          >
            {t('listening.useB')}
          </button>
        </div>
        {span ? (
          <div className="k-wrap">
            <button
              className="k-button"
              disabled={!canPlay(entry)}
              onClick={() => jump(entry, span.start, true)}
            >
              {t('listening.playFromA')}
            </button>
            <button
              className="k-button"
              disabled={!canPlay(entry)}
              onClick={() =>
                jump(entry, Math.max(span.start, span.end - 2), true)
              }
            >
              {t('listening.checkEnd')}
            </button>
            <button
              className="k-button primary"
              disabled={!canPlay(entry)}
              onClick={() => playSpan(entry, span)}
            >
              <Repeat2 />
              {t('listening.repeat')} {clockLabel(span.end - span.start)}
            </button>
          </div>
        ) : (
          <p role="alert" className="tools-error">
            {t('listening.invalidSpan')}
          </p>
        )}
        {active && (
          <button className="k-button self-start" onClick={stopLoop}>
            {t('listening.exitLoop')}
          </button>
        )}
        {canSave && (
          <section className="tools-box">
            <label>
              {t('listening.spanName')}
              <input
                dir="auto"
                value={name}
                maxLength={500}
                placeholder={t('listening.reviewSpan')}
                onChange={(e) => rename(e.target.value)}
              />
            </label>
            <button
              className="k-button self-start"
              disabled={!span || !!ready}
              onClick={save}
            >
              <BookmarkPlus />
              {ready ? t('listening.markerSaved') : t('listening.saveSpan')}
            </button>
          </section>
        )}
        {canSave && (
          <section className="tools-box">
            <strong>{t('listening.newFile')}</strong>
            <p className="k-muted">{t('listening.clipHint')}</p>
            {!entry.path || entry.missing ? (
              <p>{t('listening.offlineFirst')}</p>
            ) : (
              <>
                <label>
                  <input
                    type="radio"
                    checked={mode === 'exact'}
                    onChange={() => select('exact')}
                  />
                  {t('listening.exact', {
                    format:
                      entry.kind === 'video'
                        ? t('listening.clipVideo')
                        : t('listening.clipAudio')
                  })}
                </label>
                <label>
                  <input
                    type="radio"
                    checked={mode === 'fast'}
                    onChange={() => select('fast')}
                  />
                  {t('listening.fastCopy')}
                </label>
                {mode === 'fast' && (
                  <p className="k-muted">
                    {t('listening.fastHint')}
                    {target?.size
                      ? ' ' +
                        t('listening.estimatedSize', {
                          size: formatBytes(target.size, i18n.language)
                        })
                      : ''}
                  </p>
                )}
                <p>{target?.name}</p>
                {!ready && (
                  <p className="k-muted">{t('listening.bookmarkFirst')}</p>
                )}
                <button
                  className="k-button primary self-start"
                  disabled={!ready || !target || !isTauri()}
                  onClick={exportClip}
                >
                  <FileDown />
                  {t('listening.exportClip')}
                </button>
              </>
            )}
          </section>
        )}
        {result && <p role="status">{result}</p>}
      </ToolBody>
      {busy && (
        <div className="k-wrap">
          <span role="status">
            {progress?.label ?? t('listening.choosing')}
          </span>
          <button className="k-button" onClick={stop}>
            {t('listening.cancelExport')}
          </button>
        </div>
      )}
    </>
  );
}
