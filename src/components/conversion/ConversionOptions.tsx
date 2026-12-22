import { useTranslation } from 'react-i18next';
import {
  Check,
  Copy,
  Film,
  Music2,
  ChevronDown,
  FileOutput,
  Folder,
  FolderOpen,
  Pencil,
  RotateCcw,
  ShieldCheck,
  TriangleAlert
} from 'lucide-react';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { toast } from 'sonner';
import type { ConversionPreparation, ConversionSuggestion } from '@/lib/ipc';
import { isTauriApp } from '@/lib/tauri';
import { formatBytes } from '@/lib/mediaFormat';
import {
  conversionTracks,
  defaultTemplate,
  formatRate,
  hasBitrate,
  operationOf,
  outputPath,
  type ConversionSettings,
  type Operation
} from '@/lib/conversion';
import { ConversionFields, Toggle } from './ConversionFields';

const modes = [
  ['video', 'common.labels.video', Film],
  ['audio', 'conversion.tools.extract', Music2],
  ['remux', 'conversion.tools.copy', Copy]
] as const;
const displayFormat = (container: string) =>
  container === 'webm' ? 'WebM' : container.toUpperCase();

type SourceProps = {
  preparation: ConversionPreparation;
  choice: ConversionSuggestion;
  settings: ConversionSettings;
};

export function ConversionOptions({
  preparation,
  choice,
  settings,
  choose,
  update
}: SourceProps & {
  choose: (next: ConversionSuggestion) => void;
  update: (patch: Partial<ConversionSettings>) => void;
}) {
  const { t } = useTranslation();
  const { meta, suggestions } = preparation;
  const mode = operationOf(choice);
  const forMode = (operation: Operation) =>
    suggestions.filter((s) => operationOf(s) === operation);
  const validModes = modes.filter(([key]) => forMode(key).length);
  function selectMode(key: Operation) {
    if (key === mode) return;
    const formats = forMode(key);
    const alternative =
      key === 'remux' && formats.find((s) => s.container !== meta.container);
    choose(alternative || formats[0]);
  }
  const help =
    mode === 'remux'
      ? t('conversion.tools.copyNote')
      : t('conversion.tools.hint.' + choice.container, {
          defaultValue: choice.label
        });
  return (
    <div className="convert-options">
      {validModes.length > 1 && (
        <div
          role="group"
          aria-label={t('conversion.tools.operation')}
          className="k-tabs convert-modes"
        >
          {validModes.map(([key, label, Icon]) => (
            <button
              key={key}
              aria-pressed={key === mode}
              onClick={() => selectMode(key)}
            >
              <Icon />
              {t(label)}
            </button>
          ))}
        </div>
      )}
      <div>
        <h2 className="k-minor" id="conversion-format">
          {t('conversion.dialog.suggestions.title')}
        </h2>
        <div
          role="group"
          aria-labelledby="conversion-format"
          className="convert-formats"
        >
          {forMode(mode).map((format) => (
            <button
              key={format.id}
              aria-pressed={format.id === choice.id}
              onClick={() => {
                if (format.id !== choice.id) choose(format);
              }}
            >
              {choice.id === format.id && <Check />}
              {displayFormat(format.container)}
            </button>
          ))}
        </div>
        <p className="k-muted convert-hint">{help}</p>
      </div>
      <ConversionFields
        key={choice.id}
        meta={meta}
        choice={choice}
        settings={settings}
        update={update}
      />
    </div>
  );
}

type OutputProps = SourceProps & {
  dir: string;
  name: string;
  template: string;
  overwrite: boolean;
  error: string;
  setDir: (dir?: string) => void;
  setTemplate: (template: string) => void;
  setOverwrite: (value: boolean) => void;
  overridden: boolean;
};

export function ConversionOutput({
  preparation,
  choice,
  settings,
  dir,
  name,
  template,
  overwrite,
  error,
  setDir,
  setTemplate,
  setOverwrite,
  overridden
}: OutputProps) {
  const { t, i18n } = useTranslation();
  const { meta } = preparation;
  const { video } = conversionTracks(meta);
  const mode = operationOf(choice);
  const changedHeight = mode === 'video' && settings.maxHeight;
  const frameRate =
    (mode === 'video' && settings.fps) || (video?.fps && formatRate(video.fps));
  const size =
    meta.duration_sec && hasBitrate(choice) && choice.container === 'mp3'
      ? '≈ ' +
        formatBytes(meta.duration_sec * settings.bitrate * 125, i18n.language)
      : '';
  const detail = [
    mode === 'remux' ? t('conversion.tools.copy') : choice.label,
    choice.kind === 'video' &&
      (changedHeight
        ? changedHeight + 'p'
        : video?.width && video.height && video.width + ' × ' + video.height),
    choice.kind === 'video' && frameRate && frameRate + ' fps',
    hasBitrate(choice) && settings.bitrate + ' kb/s',
    size
  ]
    .filter(Boolean)
    .join(' · ');
  const preview = outputPath(dir, name);
  async function browse() {
    try {
      const result = await openDialog({
        directory: true,
        defaultPath: dir.trim() || undefined
      });
      if (typeof result === 'string') setDir(result);
    } catch {
      toast.error(t('settings.downloads.errors.openFolder'));
    }
  }
  return (
    <aside className="convert-output" aria-labelledby="conversion-output">
      <h2 id="conversion-output" className="k-minor">
        <FileOutput />
        {t('conversion.dialog.output.title')}
      </h2>
      <div className="convert-result" aria-live="polite" aria-atomic="true">
        <strong dir="auto" title={preview}>
          {name}
        </strong>
        <span dir="auto" className="k-muted">
          {detail}
        </span>
      </div>
      <details className="convert-more">
        <summary>
          <Pencil />
          {t('conversion.dialog.output.template')}
          <ChevronDown />
        </summary>
        <span className="k-field">
          <input
            id="convert-template"
            dir="auto"
            value={template}
            maxLength={1024}
            aria-label={t('conversion.dialog.output.template')}
            aria-describedby="convert-vars"
            placeholder={defaultTemplate(meta)}
            onChange={(e) => setTemplate(e.target.value)}
          />
          <button
            className="k-icon"
            title={t('conversion.tools.resetName')}
            aria-label={t('conversion.tools.resetName')}
            onClick={() => setTemplate(defaultTemplate(meta))}
          >
            <RotateCcw />
          </button>
        </span>
        <small id="convert-vars" className="k-muted">
          {t('conversion.dialog.output.templateHint')}
        </small>
        {preview && (
          <output dir="auto" title={preview}>
            {preview}
          </output>
        )}
      </details>
      <div className="convert-control">
        <label htmlFor="convert-directory">
          {t('conversion.dialog.output.directory')}
        </label>
        <div className="k-field">
          <Folder />
          <input
            id="convert-directory"
            dir="auto"
            value={dir}
            title={dir}
            aria-invalid={!!error}
            aria-describedby={error ? 'convert-dir-error' : undefined}
            placeholder={t('conversion.dialog.output.directoryPlaceholder')}
            onChange={(e) => setDir(e.target.value)}
          />
          {overridden && (
            <button
              className="k-icon"
              title={t('panels.defaultPath')}
              aria-label={t('panels.defaultPath')}
              onClick={() => setDir()}
            >
              <RotateCcw />
            </button>
          )}
          {isTauriApp() && (
            <button
              className="k-icon"
              onClick={() => void browse()}
              aria-label={t('settings.downloads.browse')}
              title={t('settings.downloads.browse')}
            >
              <FolderOpen />
            </button>
          )}
        </div>
        {error && (
          <p id="convert-dir-error" className="text-coral" role="alert">
            {error}
          </p>
        )}
      </div>
      <Toggle
        checked={overwrite}
        onChange={setOverwrite}
        label={t('conversion.dialog.parameters.common.overwrite')}
      />
      <p className="convert-protect" data-warn={overwrite}>
        {overwrite ? <TriangleAlert /> : <ShieldCheck />}
        {overwrite ? t('conversion.tools.replace') : t('conversion.tools.safe')}
      </p>
    </aside>
  );
}
