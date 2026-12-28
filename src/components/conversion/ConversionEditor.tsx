import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeftRight,
  SlidersHorizontal,
  ListChecks,
  Loader2,
  RotateCcw,
  X
} from 'lucide-react';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import {
  convertEnqueue,
  convertPrepare,
  type ConversionPreparation,
  type ConversionSuggestion,
  type DefaultDownloadPaths
} from '@/lib/ipc';
import {
  changeFormat,
  conversionPlan,
  conversionTracks,
  defaultTemplate,
  formatRate,
  initialOptions,
  operationOf,
  outputDirectory,
  outputPath,
  pathsMatch,
  previewName,
  type ConversionSettings
} from '@/lib/conversion';
import { formatDuration } from '@/lib/mediaFormat';
import { isAbsoluteFolderPath } from '@/utils/folderPath';
import type { LibraryEntry } from '@/store/libraryStore';
import { MediaArtwork } from '@/components/media/MediaArtwork';
import { PickFile } from './ConversionPicker';
import { openBatch } from './batch';
import type { PickerContext } from '@/lib/conversionPicker';
import { ConversionOptions, ConversionOutput } from './ConversionOptions';

type Props = {
  entry: LibraryEntry;
  items: LibraryEntry[];
  defaultPaths?: DefaultDownloadPaths | null;
  picker?: PickerContext;
  onChange: (entry: LibraryEntry, context: PickerContext) => void;
  onCancel: () => void;
  onHistory: () => void;
  onSuccess: () => void;
};

type Form = {
  preparation: ConversionPreparation;
  choice: ConversionSuggestion;
  settings: ConversionSettings;
};

function failureKey(reason: unknown) {
  const message = String(reason);
  if (message.includes('CONVERSION_CHANGED')) return 'conversion.tools.changed';
  if (/ffprobe (introuvable|absent)|FFPROBE_MISSING/i.test(message))
    return 'downloads.issues.FFPROBE_MISSING';
  if (/fichier.*introuvable|not found/i.test(message))
    return 'conversion.dialog.errors.fileMissing';
  if (/destinati|dossier|répertoire|permission|accès/i.test(message))
    return 'panels.invalidPath';
  return 'downloads.issues.POSTPROCESSING_FAILED';
}

// The parent keys the editor by source path. Selecting another file also
// discards any explicit override of the output folder or overwrite policy.
export function ConversionEditor({
  entry,
  items,
  defaultPaths,
  picker,
  onChange,
  onCancel,
  onHistory,
  onSuccess
}: Props) {
  const { t } = useTranslation();
  const heading = useRef<HTMLHeadingElement>(null);
  const [picking, setPicking] = useState(false);
  const [form, setForm] = useState<Form>();
  const [error, setError] = useState('');
  const [attempt, retry] = useState(0);
  const [overwrite, setOverwrite] = useState(false);
  const [override, setOverride] = useState<string>();
  const [template, setTemplate] = useState('');
  const [busy, setBusy] = useState(false);
  const extract = !!picker?.extract;
  const preparation = form?.preparation;
  const meta = preparation?.meta;
  const track = meta && conversionTracks(meta).video;
  const dir =
    override ?? (form ? outputDirectory(entry, form.choice, defaultPaths) : '');
  const name = form
    ? previewName(
        entry.path,
        form.preparation.meta,
        form.choice.container,
        template
      )
    : '';
  const preview = outputPath(dir, name);
  const dirError = !dir.trim()
    ? t('conversion.dialog.errors.noDirectory')
    : !isAbsoluteFolderPath(dir) || /^[\\/]{2}/.test(dir.trim())
      ? t('panels.invalidPath')
      : pathsMatch(preview, entry.path)
        ? t('conversion.tools.sameFile')
        : '';
  const invalidCrf =
    form &&
    operationOf(form.choice) === 'video' &&
    (!/^\d+$/.test(form.settings.crf) || Number(form.settings.crf) > 51);
  const invalidName = new TextEncoder().encode(template.trim()).length > 1024;
  const validation = invalidCrf
    ? t('conversion.tools.crfInvalid')
    : invalidName
      ? t('conversion.tools.nameInvalid')
      : '';
  const message = !entry.path
    ? t('conversion.dialog.errors.pathMissing')
    : error && t(error);
  const ready =
    !!form && !!preview && !busy && !dirError && !validation && !message;

  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    if (!entry.path) return;
    let active = true;
    convertPrepare(entry.path)
      .then((result) => {
        if (!active) return;
        const choice = extract
          ? result.suggestions.find((s) => operationOf(s) === 'audio')
          : result.suggestions[0];
        if (!choice) {
          setError(
            extract ? 'conversion.tools.noAudio' : 'conversion.tools.noTrack'
          );
          return;
        }
        setTemplate(defaultTemplate(result.meta));
        setForm({
          preparation: result,
          choice,
          settings: initialOptions(choice, result.meta)
        });
      })
      .catch((reason) => {
        if (active) setError(failureKey(reason));
      });
    return () => {
      active = false;
    };
  }, [entry.path, attempt, extract]);

  function choose(next: ConversionSuggestion) {
    if (!form || busy) return;
    const settings = changeFormat(
      form.choice,
      next,
      form.preparation.meta,
      form.settings
    );
    setForm({ ...form, choice: next, settings });
    setOverwrite(false);
  }
  function update(patch: Partial<ConversionSettings>) {
    setForm(
      (current) =>
        current && { ...current, settings: { ...current.settings, ...patch } }
    );
  }
  async function submit() {
    if (!form || !ready) return;
    const plan = conversionPlan(
      entry.path,
      form.preparation.meta,
      form.choice,
      form.settings,
      { dir, template, overwrite }
    );
    setBusy(true);
    try {
      await convertEnqueue(plan);
      toast.success(t('conversion.dialog.toasts.enqueued'), {
        description: name
      });
      onSuccess();
    } catch (reason) {
      const key = failureKey(reason);
      if (key === 'conversion.tools.changed') setError(key);
      else
        toast.error(t('conversion.dialog.toasts.failed'), {
          description: t(key)
        });
      setBusy(false);
    }
  }

  return (
    <section
      className="k-page conversion-editor"
      aria-labelledby="conversion-heading"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !picking && !busy && !e.defaultPrevented)
          onCancel();
      }}
    >
      <header className="k-line k-separator">
        <h1
          ref={heading}
          tabIndex={-1}
          id="conversion-heading"
          className="k-heading outline-none"
        >
          {t('conversion.dialog.title')}
        </h1>
        <button
          className="k-button"
          disabled={busy}
          onClick={() => openBatch([{ ...entry, preparation }], { onSuccess })}
        >
          <SlidersHorizontal />
          {t('conversion.batch.title')}
        </button>
        <button className="k-button" disabled={busy} onClick={onHistory}>
          <Activity />
          {t('workspace.convert.history')}
        </button>
      </header>
      <div className="k-scroll">
        <div className="convert-source k-separator">
          <span className="convert-cover" data-kind={entry.kind}>
            <MediaArtwork
              source={entry.artworkPath}
              mediaPath={entry.path}
              revision={entry.sizeBytes}
              title={entry.title}
              kind={entry.kind}
            />
          </span>
          <div className="min-w-0">
            <h2 className="k-minor truncate" title={entry.title}>
              {entry.title}
            </h2>
            <p className="k-muted truncate">
              {[
                entry.uploader || meta?.artist,
                (meta?.container || entry.path.split('.').pop())?.toUpperCase(),
                track?.width &&
                  track.height &&
                  track.width + ' × ' + track.height,
                track?.fps && formatRate(track.fps) + ' fps',
                formatDuration(meta?.duration_sec ?? entry.durationSec)
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            <p
              dir="auto"
              className="convert-path k-muted truncate"
              title={entry.path}
            >
              {entry.path}
            </p>
          </div>
          <button
            className="k-button"
            disabled={busy}
            onClick={() => setPicking(true)}
          >
            <ListChecks />
            {t('workspace.convert.change')}
          </button>
        </div>
        {message ? (
          <div role="alert" className="k-info k-wrap">
            <span>{message}</span>
            {entry.path && error !== 'conversion.tools.noAudio' && (
              <button
                className="k-button"
                onClick={() => {
                  setError('');
                  setForm(undefined);
                  setOverwrite(false);
                  retry((n) => n + 1);
                }}
              >
                <RotateCcw />
                {t('common.actions.retry')}
              </button>
            )}
          </div>
        ) : !form ? (
          <p role="status" className="k-info">
            <Loader2 className="animate-spin" />
            {t('conversion.dialog.loading')}
          </p>
        ) : (
          <fieldset disabled={busy} className="convert-grid">
            <ConversionOptions {...form} choose={choose} update={update} />
            <ConversionOutput
              {...form}
              dir={dir}
              name={name}
              template={template}
              overwrite={overwrite}
              error={dirError}
              setDir={(value) => {
                setOverride(value);
                setOverwrite(false);
              }}
              overridden={override !== undefined}
              setTemplate={(value) => {
                setTemplate(value);
                setOverwrite(false);
              }}
              setOverwrite={setOverwrite}
            />
          </fieldset>
        )}
      </div>
      <footer className="k-line">
        <button className="k-button" disabled={busy} onClick={onCancel}>
          <X />
          {t('common.actions.cancel')}
        </button>
        {validation && (
          <span role="alert" className="text-coral">
            {validation}
          </span>
        )}
        <button
          className="k-button primary"
          disabled={!ready}
          onClick={() => void submit()}
        >
          {busy ? <Loader2 className="animate-spin" /> : <ArrowLeftRight />}
          {t('conversion.dialog.actions.convert')}
        </button>
      </footer>
      {picking && (
        <PickFile
          items={items}
          context={
            picker && {
              ...picker,
              extract:
                extract && (!form || operationOf(form.choice) === 'audio')
            }
          }
          onClose={() => setPicking(false)}
          onConvert={onChange}
        />
      )}
    </section>
  );
}
