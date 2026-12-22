import { Select } from '@/components/ui/Select';
import { ChevronDown, SlidersHorizontal } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { ConversionProbeMeta, ConversionSuggestion } from '@/lib/ipc';
import {
  conversionTracks,
  formatRate,
  frameRates,
  hasBitrate,
  operationOf,
  outputHeights,
  qualityValues,
  videoQualities,
  type ConversionSettings
} from '@/lib/conversion';

const bitrates = [128, 160, 192, 224, 256, 320];
const presets = [
  'ultrafast',
  'superfast',
  'veryfast',
  'faster',
  'fast',
  'medium',
  'slow',
  'slower',
  'veryslow'
];

function Control({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="convert-control">
      <span>{label}</span>
      <span className="k-field">{children}</span>
    </label>
  );
}

export function Toggle({
  label,
  checked,
  onChange
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="convert-toggle">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label}
    </label>
  );
}

type Props = {
  meta: ConversionProbeMeta;
  choice: ConversionSuggestion;
  settings: ConversionSettings;
  update: (patch: Partial<ConversionSettings>) => void;
};

export function ConversionFields({ meta, choice, settings, update }: Props) {
  const { t } = useTranslation();
  const { video, audio } = conversionTracks(meta);
  const mode = operationOf(choice);
  const qualities = qualityValues(choice);
  const [custom, setCustom] = useState(false);
  const quality = custom
    ? 'custom'
    : (videoQualities.find((key) => String(qualities[key]) === settings.crf) ??
      'custom');
  const heights = outputHeights(video?.height);
  const rates = frameRates(video?.fps);
  const source = t('conversion.dialog.parameters.video.source');
  const advanced = useRef<HTMLDetailsElement>(null);
  const crf = useRef<HTMLInputElement>(null);

  return (
    <>
      <div className="convert-fields">
        {mode === 'video' && (
          <>
            <Control label={t('conversion.tools.quality')}>
              <Select
                value={quality}
                onChange={(e) => {
                  const key = videoQualities.find((k) => k === e.target.value);
                  setCustom(!key);
                  if (key) update({ crf: String(qualities[key]) });
                  else if (advanced.current) {
                    advanced.current.open = true;
                    crf.current?.focus();
                    crf.current?.select();
                  }
                }}
              >
                {videoQualities.map((key) => (
                  <option value={key} key={key}>
                    {t('conversion.tools.' + key)}
                  </option>
                ))}
                <option value="custom">{t('conversion.tools.custom')}</option>
              </Select>
            </Control>
            {!!heights.length && (
              <Control
                label={t('conversion.dialog.parameters.video.maxResolution')}
              >
                <Select
                  value={settings.maxHeight}
                  onChange={(e) => update({ maxHeight: e.target.value })}
                >
                  <option value="">
                    {source}
                    {video?.height ? ' · ' + video.height + 'p' : ''}
                  </option>
                  {heights.map((n) => (
                    <option key={n} value={n}>
                      {n}p
                    </option>
                  ))}
                </Select>
              </Control>
            )}
            {!!rates.length && (
              <Control label={t('conversion.dialog.parameters.video.fps')}>
                <Select
                  value={settings.fps}
                  onChange={(e) => update({ fps: e.target.value })}
                >
                  <option value="">
                    {source}
                    {video?.fps ? ' · ' + formatRate(video.fps) : ''}
                  </option>
                  {rates.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </Select>
              </Control>
            )}
          </>
        )}
        {hasBitrate(choice) && (
          <Control label={t('conversion.dialog.parameters.audio.bitrate')}>
            <Select
              value={settings.bitrate}
              onChange={(e) => update({ bitrate: Number(e.target.value) })}
            >
              {bitrates.map((n) => (
                <option key={n} value={n}>
                  {n} kb/s
                </option>
              ))}
            </Select>
          </Control>
        )}
        {audio.length > 1 && (
          <Control label={t('conversion.tools.track')}>
            <Select
              value={settings.audioStream}
              onChange={(e) => update({ audioStream: e.target.value })}
            >
              {mode !== 'audio' && (
                <option value="">{t('conversion.tools.allTracks')}</option>
              )}
              {audio.map((track, i) => (
                <option key={track.index} value={track.index}>
                  {[i + 1, track.label, track.codec?.toUpperCase()]
                    .filter(Boolean)
                    .join(' · ')}
                </option>
              ))}
            </Select>
          </Control>
        )}
      </div>
      <div className="convert-toggles">
        {audio.length > 0 && mode !== 'remux' && (
          <Toggle
            label={t('conversion.dialog.parameters.audio.loudnorm')}
            checked={settings.normalize}
            onChange={(normalize) => update({ normalize })}
          />
        )}
        {choice.supports_subtitles && (
          <Toggle
            label={t('conversion.dialog.parameters.common.copySubs')}
            checked={settings.copySubs}
            onChange={(copySubs) => update({ copySubs })}
          />
        )}
        {choice.supports_chapters && (
          <Toggle
            label={t('conversion.dialog.parameters.common.copyChapters')}
            checked={settings.copyChapters}
            onChange={(copyChapters) => update({ copyChapters })}
          />
        )}
      </div>
      {mode === 'video' && (
        <details className="convert-more" ref={advanced}>
          <summary>
            <SlidersHorizontal />
            {t('conversion.tools.advanced')}
            <ChevronDown />
          </summary>
          <div className="convert-fields">
            <Control label={t('conversion.dialog.parameters.video.crf')}>
              <input
                ref={crf}
                type="number"
                min="0"
                max="51"
                step="1"
                required
                value={settings.crf}
                onChange={(e) => update({ crf: e.target.value })}
                aria-describedby="convert-crf-note"
              />
            </Control>
            {choice.video_codec !== 'libvpx-vp9' && (
              <Control label={t('conversion.dialog.parameters.video.preset')}>
                <Select
                  value={settings.preset}
                  onChange={(e) => update({ preset: e.target.value })}
                >
                  {presets.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </Select>
              </Control>
            )}
          </div>
          <p id="convert-crf-note" className="k-muted">
            {t('conversion.tools.crfNote')}
          </p>
        </details>
      )}
    </>
  );
}
