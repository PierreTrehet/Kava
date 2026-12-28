import { useTranslation } from 'react-i18next';
import { useEffect } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { AudioLines, Square } from 'lucide-react';
import type { GainMode } from '@/lib/playbackTools';
import { useDesk } from '@/store/deskStore';
import { levelFor, useLevels } from '@/store/levelStore';
import type { LibraryEntry } from '@/store/libraryStore';
import { useListening } from '@/store/listeningStore';
import { useOrganizer } from '@/store/organizerStore';

export function LevelOptions({ entry }: { entry: LibraryEntry }) {
  const { t, i18n } = useTranslation();
  const decibels = new Intl.NumberFormat(i18n.language, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
    signDisplay: 'exceptZero'
  });
  const { prefs, select, analyzing, analyze, cancel } = useLevels();
  const privateMode = useDesk((s) => s.discreet || s.privateId === entry.id);
  const tags = useListening((s) => s.metadata[entry.id]?.gain);
  const original = useOrganizer((s) => s.originals[entry.id]);
  useOrganizer((s) => s.details[entry.id]);
  const local = !!entry.path && !entry.missing && !entry.preview;
  const canAnalyze = local && !privateMode && isTauri();
  useEffect(() => {
    if (canAnalyze && !original)
      void useOrganizer
        .getState()
        .loadTags([entry.id])
        .catch(() => undefined);
  }, [canAnalyze, entry.id, original]);
  const { db, source, measured, grouped, tracks } = levelFor(entry, tags);
  const active = prefs.mode !== 'off';
  const status = !source
    ? t('listening.noLevel')
    : [
        source === 'measurement' ? t('listening.measurement') : source,
        grouped ? t('listening.album') : t('listening.track'),
        active ? decibels.format(db) + ' dB' : '',
        grouped && source === 'measurement'
          ? t('listening.measuredCount', { total: tracks })
          : ''
      ]
        .filter(Boolean)
        .join(' · ');

  return (
    <>
      <div className="tools-twos">
        <label>
          {t('listening.balance')}
          <select
            value={prefs.mode}
            onChange={(e) => select({ mode: e.target.value as GainMode })}
          >
            <option value="off">{t('listening.disabled')}</option>
            <option value="track">{t('listening.trackMode')}</option>
            <option value="album">{t('listening.albumMode')}</option>
          </select>
        </label>
        <label>
          {t('listening.fade')}
          <select
            disabled={!prefs.enabled}
            value={prefs.fade}
            onChange={(e) => select({ fade: Number(e.target.value) })}
          >
            {Array.from({ length: 13 }, (_, value) => (
              <option key={value} value={value}>
                {value
                  ? t('listening.seconds', { value })
                  : t('listening.noFade')}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="k-wrap">
        {analyzing === entry.id ? (
          <button
            type="button"
            className="k-button"
            onClick={() => void cancel()}
          >
            <Square size={16} />
            {t('listening.stopAnalysis')}
          </button>
        ) : (
          canAnalyze && (
            <button
              type="button"
              className="k-button"
              disabled={!!analyzing}
              onClick={() => void analyze(entry)}
            >
              <AudioLines size={16} />
              {measured
                ? t('listening.measureAgain')
                : t('listening.analyzeVolume')}
            </button>
          )
        )}
        <span className="k-muted" role="status">
          {analyzing === entry.id ? t('listening.measuring') : status}
        </span>
      </div>
      <p className="k-muted">
        {active && t('listening.limiter') + ' '}
        {prefs.mode === 'album' && t('listening.albumFallback') + ' '}
        {canAnalyze
          ? t('listening.sessionOnly')
          : !local
            ? t('listening.needsLocal')
            : ''}
      </p>
      <label>
        <input
          type="checkbox"
          checked={prefs.enabled}
          onChange={(e) => select({ enabled: e.target.checked })}
        />
        {t('listening.continuous')}
      </label>
      <p className="k-muted">{t('listening.fadeHint')}</p>
    </>
  );
}
