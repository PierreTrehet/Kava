import { useEffect, useMemo, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  AlertTriangle,
  ArrowLeftRight,
  AudioLines,
  CheckCircle2,
  ChevronDown,
  FileOutput,
  LoaderCircle,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Smartphone,
  Trash2,
  X
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { PanelContent } from '@/components/dialogs/PanelContent';
import { Select } from '@/components/ui/Select';
import {
  builtInProfiles,
  conversionRows,
  enqueueRows,
  maxProfiles,
  parseProfiles,
  profileBitrates,
  profileFormats,
  profileHeights,
  profileStorageKey,
  targetBytes,
  type BatchRow
} from '@/lib/conversionBatch';
import { outputPath } from '@/lib/conversion';
import {
  convertEnqueue,
  convertPrepare,
  type ConversionProfile
} from '@/lib/ipc';
import { formatBytes, formatDuration } from '@/lib/mediaFormat';
import { useConversionStore } from '@/store/conversionStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useDownloadPaths } from '@/store/preferencesStore';
import { useBatch, type BatchRequest } from './batch';
import './conversion-batch.css';

function initialProfiles() {
  try {
    return parseProfiles(localStorage.getItem(profileStorageKey));
  } catch {
    return [];
  }
}

function Row({
  row,
  remove,
  rejected
}: {
  row: BatchRow;
  remove: () => void;
  rejected: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { source, issue, plan } = row;
  const params = plan?.target.params;
  const meta = source.preparation?.meta;
  const size = plan?.batch?.estimatedBytes;
  const message =
    issue &&
    t(
      {
        missing: 'conversion.batch.local',
        noAudio: 'conversion.tools.noAudio',
        noVideo: 'conversion.batch.noVideo',
        unreadable: 'conversion.batch.unreadable',
        duration: 'conversion.batch.duration',
        tooSmall: 'conversion.batch.tooSmall',
        duplicate: 'conversion.batch.duplicate',
        unsupported: 'conversion.tools.noTrack',
        folder: 'conversion.dialog.errors.noDirectory'
      }[issue]
    );
  return (
    <li className="batch-row" data-issue={!!issue || rejected}>
      <div className="min-w-0">
        <p className="truncate k-muted" dir="auto" title={source.path}>
          {source.title}
        </p>
        {plan ? (
          <>
            <strong
              className="truncate"
              dir="auto"
              title={outputPath(plan.out.dir, plan.out.template)}
            >
              {plan.out.template}
            </strong>
            <p className="batch-params k-muted">
              {[
                formatDuration(meta?.duration_sec),
                plan.target.container.toUpperCase(),
                params?.maxHeight && params.maxHeight + 'p',
                params?.videoBitrate && params.videoBitrate + ' kb/s',
                params?.audioBitrate && params.audioBitrate + ' kb/s'
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            {rejected && (
              <span className="text-coral">
                {t('conversion.dialog.toasts.failed')}
              </span>
            )}
          </>
        ) : message ? (
          <p className="text-coral">{message}</p>
        ) : (
          <p className="k-muted">{t('conversion.dialog.loading')}</p>
        )}
      </div>
      {plan ? (
        <span className="batch-size" dir="auto">
          {size ? '≈ ' + formatBytes(size, i18n.language) : '—'}
        </span>
      ) : issue ? (
        <AlertTriangle className="text-coral" />
      ) : (
        <LoaderCircle className="animate-spin" />
      )}
      <button
        className="k-icon"
        onClick={remove}
        aria-label={t('conversion.batch.remove') + ' · ' + source.title}
      >
        <X />
      </button>
    </li>
  );
}

export default function ConversionBatch({
  request,
  onHistory
}: {
  request: BatchRequest;
  onHistory: () => void;
}) {
  const { t, i18n } = useTranslation();
  const paths = useDownloadPaths();
  const [sources, setSources] = useState(request.sources);
  const [work, setWork] = useState(() =>
    request.sources.filter(
      (item) => item.path && !item.missing && !item.preparation
    )
  );
  const [rejected, setRejected] = useState<Set<string>>(new Set());
  const [done, setDone] = useState(0);
  const [progress, setProgress] = useState<number>();
  const [profiles, setProfiles] = useState(initialProfiles);
  const initial = request.profile ?? builtInProfiles.phone;
  const [profile, setProfile] = useState(initial);
  const [limit, setLimit] = useState(!!initial.maxBytes);
  const [mb, setMb] = useState(
    String((initial.maxBytes || 100_000_000) / 1_000_000)
  );
  const [reserved] = useState(() => [
    ...useLibraryStore.getState().items.map((item) => item.path),
    ...useConversionStore
      .getState()
      .jobs.filter((job) => !['error', 'canceled'].includes(job.status))
      .map((job) => job.output_path || job.desired_path)
  ]);
  const busy = progress !== undefined;
  const maxBytes = limit ? targetBytes(mb) : null;
  const invalid = limit && !maxBytes;
  const applied = useMemo<ConversionProfile>(
    () => ({
      format: profile.format,
      height: profile.height,
      audioBitrate: profile.audioBitrate,
      name: profile.name.trim(),
      ...(maxBytes && { maxBytes })
    }),
    [maxBytes, profile]
  );
  const rows = useMemo(
    () => conversionRows(sources, paths, applied, request.id, reserved),
    [sources, paths, applied, request.id, reserved]
  );
  const pending = rows.filter((row) => !row.plan && !row.issue).length;
  const ready = rows.filter((row) => row.plan);
  const estimate = ready.reduce(
    (sum, row) => sum + (row.plan?.batch?.estimatedBytes || 0),
    0
  );
  const total = ready.every((row) => row.plan?.batch?.estimatedBytes);
  const blocked = rows.length - ready.length - pending;
  const current = profiles.findIndex(
    (p) => p.name.toLowerCase() === applied.name.toLowerCase()
  );
  const currentName = current >= 0 ? profiles[current].name : '';
  const outputDirs = [...new Set(ready.map((row) => row.plan!.out.dir))];

  useEffect(() => {
    // Small groups keep the rest of Kava responsive, including while the
    // user closes a large preview. Never start conversion during a probe.
    let active = true;
    async function inspect() {
      for (let i = 0; i < work.length && active; i += 2) {
        const updates = await Promise.all(
          work.slice(i, i + 2).map(async (source) => {
            try {
              return {
                ...source,
                preparation: await convertPrepare(source.path),
                failed: false
              };
            } catch {
              return { ...source, failed: true };
            }
          })
        );
        if (active)
          setSources((old) =>
            old.map(
              (item) => updates.find((update) => update.id === item.id) ?? item
            )
          );
      }
    }
    void inspect();
    return () => {
      active = false;
    };
  }, [work]);

  function close(history = false) {
    if (busy) return;
    useBatch.setState({ request: null });
    request.onRelease?.();
    if (history) {
      request.onSuccess?.();
      onHistory();
    }
  }
  function choose(value: ConversionProfile) {
    setProfile(value);
    setLimit(!!value.maxBytes);
    setMb(String((value.maxBytes || 100_000_000) / 1_000_000));
  }
  function save(remove = false) {
    if ((!remove && invalid) || !applied.name) return;
    const next = profiles.filter((_, i) => i !== current);
    if (!remove) next.push(applied);
    try {
      localStorage.setItem(profileStorageKey, JSON.stringify(next));
      setProfiles(next);
      if (remove) setProfile({ ...profile, name: '' });
      else toast.success(applied.name);
    } catch {
      toast.error(t('manager.saveFailed'));
    }
  }
  async function launch() {
    if (busy || pending || invalid || !ready.length) return;
    setProgress(0);
    await useConversionStore.getState().refresh();
    const accepted = new Set<string>();
    const failures = await enqueueRows(ready, convertEnqueue, (source, ok) => {
      if (ok) accepted.add(source.id);
      setProgress((n) => (n || 0) + 1);
    });
    void useConversionStore.getState().refresh();
    setDone((n) => n + accepted.size);
    setRejected(new Set(failures.map((item) => item.id)));
    setProgress(undefined);
    if (accepted.size)
      toast.success(
        t('conversion.dialog.toasts.enqueued') + ' · ' + accepted.size
      );
    if (accepted.size === sources.length) {
      close(true);
      return;
    }
    // Remove only jobs that were actually accepted by the engine. A retry
    // can never silently re-create a successful output in the same batch.
    setSources((old) => old.filter((source) => !accepted.has(source.id)));
  }
  const preset =
    profile.format === 'phone'
      ? 'phone'
      : profile.format === 'mp3'
        ? 'audio'
        : 'custom';
  const hasVideo = profile.format === 'phone' || profile.format === 'mp4';
  return (
    <Dialog.Root
      open
      onOpenChange={(value) => {
        if (!value) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="k-shade" />
        <PanelContent
          className="k-panel modal conversion-batch"
          aria-describedby={undefined}
        >
          <header>
            <Dialog.Title className="k-subtitle">
              <ArrowLeftRight />
              {t('conversion.batch.title')}
            </Dialog.Title>
            <Dialog.Close
              className="k-icon"
              disabled={busy}
              aria-label={t('common.actions.close')}
            >
              <X />
            </Dialog.Close>
          </header>
          <fieldset disabled={busy} className="batch-layout">
            <div className="batch-controls">
              <div className="batch-presets">
                <button
                  className="k-button"
                  aria-pressed={preset === 'phone' && !profile.name}
                  onClick={() => choose(builtInProfiles.phone)}
                >
                  <Smartphone />
                  {t('conversion.batch.phone')}
                </button>
                <button
                  className="k-button"
                  aria-pressed={preset === 'audio' && !profile.name}
                  onClick={() => choose(builtInProfiles.audio)}
                >
                  <AudioLines />
                  {t('conversion.batch.audio')}
                </button>
              </div>
              {profiles.length > 0 && (
                <label className="k-field">
                  <SlidersHorizontal />
                  <Select
                    aria-label={t('conversion.batch.saved')}
                    value={currentName}
                    onChange={(event) => {
                      const value = profiles.find(
                        (p) => p.name === event.target.value
                      );
                      if (value) choose(value);
                    }}
                  >
                    <option value="" disabled>
                      {t('conversion.batch.saved')}
                    </option>
                    {profiles.map((item) => (
                      <option key={item.name} value={item.name}>
                        {item.name}
                      </option>
                    ))}
                  </Select>
                </label>
              )}
              <p className="k-muted">
                {profile.format === 'phone'
                  ? t('conversion.batch.phoneHint')
                  : profile.format.toUpperCase()}{' '}
                · {t('conversion.batch.track')}
              </p>
              <label className="batch-switch">
                <input
                  type="checkbox"
                  checked={limit}
                  onChange={(event) => setLimit(event.target.checked)}
                />
                {t('conversion.batch.limit')}
              </label>
              {limit && (
                <>
                  <label className="k-field">
                    <input
                      inputMode="decimal"
                      dir="ltr"
                      aria-invalid={invalid}
                      maxLength={10}
                      aria-label={t('conversion.batch.size')}
                      value={mb}
                      onChange={(event) => setMb(event.target.value)}
                    />
                    <span>
                      {formatBytes(1_000_000, i18n.language).replace(
                        /^\p{N}+\s*/u,
                        ''
                      )}
                    </span>
                  </label>
                  {invalid ? (
                    <p role="alert" className="text-coral">
                      {t('conversion.batch.invalid')}
                    </p>
                  ) : (
                    <p className="k-muted">{t('conversion.batch.margin')}</p>
                  )}
                </>
              )}
              <details className="batch-details">
                <summary>
                  <SlidersHorizontal />
                  {t('conversion.batch.custom')}
                  <ChevronDown />
                </summary>
                <label>
                  {t('common.labels.format')}
                  <span className="k-field">
                    <Select
                      value={profile.format}
                      onChange={(event) =>
                        setProfile({
                          ...profile,
                          format: event.target
                            .value as ConversionProfile['format']
                        })
                      }
                    >
                      {profileFormats.map((format) => (
                        <option value={format} key={format}>
                          {format === 'phone'
                            ? t('conversion.batch.phoneHint')
                            : format === 'mp4'
                              ? 'MP4 · H.264'
                              : format.toUpperCase()}
                        </option>
                      ))}
                    </Select>
                  </span>
                </label>
                {hasVideo && (
                  <label>
                    {t('conversion.dialog.parameters.video.maxResolution')}
                    <span className="k-field">
                      <Select
                        value={profile.height}
                        onChange={(event) =>
                          setProfile({
                            ...profile,
                            height: Number(event.target.value)
                          })
                        }
                      >
                        {profileHeights.map((n) => (
                          <option key={n} value={n}>
                            {n}p
                          </option>
                        ))}
                      </Select>
                    </span>
                  </label>
                )}
                <label>
                  {t('conversion.dialog.parameters.audio.bitrate')}
                  <span className="k-field">
                    <Select
                      value={profile.audioBitrate}
                      onChange={(event) =>
                        setProfile({
                          ...profile,
                          audioBitrate: Number(event.target.value)
                        })
                      }
                    >
                      {profileBitrates.map((n) => (
                        <option key={n} value={n}>
                          {n} kb/s
                        </option>
                      ))}
                    </Select>
                  </span>
                </label>
                <label>
                  {t('conversion.batch.name')}
                  <span className="k-field">
                    <input
                      value={profile.name}
                      maxLength={60}
                      onChange={(event) =>
                        setProfile({ ...profile, name: event.target.value })
                      }
                    />
                  </span>
                </label>
                <div className="k-wrap">
                  <button
                    className="k-button"
                    disabled={
                      invalid ||
                      !applied.name ||
                      (current < 0 && profiles.length >= maxProfiles)
                    }
                    onClick={() => save()}
                  >
                    <Save />
                    {t('common.actions.save')}
                  </button>
                  {current >= 0 && (
                    <button
                      className="k-icon danger"
                      onClick={() => save(true)}
                      aria-label={t('common.actions.delete')}
                    >
                      <Trash2 />
                    </button>
                  )}
                </div>
              </details>
              <p className="k-muted">{t('conversion.tools.safe')}</p>
            </div>
            <div className="batch-preview">
              <span role="status" className="sr-only" aria-atomic="true">
                {pending
                  ? t('conversion.dialog.loading')
                  : t('downloads.playlist.modal.selectionCount', {
                      selected: ready.length,
                      total: rows.length
                    })}
              </span>
              <div className="k-line">
                <h3 className="k-minor">
                  {t('conversion.dialog.output.title')} · {ready.length}/
                  {rows.length}
                </h3>
                <strong className="batch-size">
                  {total && estimate > 0
                    ? '≈ ' + formatBytes(estimate, i18n.language)
                    : ''}
                </strong>
              </div>
              {outputDirs.map((dir) => (
                <p key={dir} className="batch-folder k-muted" dir="auto">
                  <FileOutput />
                  <bdi title={dir}>{dir}</bdi>
                </p>
              ))}
              {done > 0 && (
                <p className="batch-hint" role="status">
                  <CheckCircle2 />
                  {t('conversion.dialog.toasts.enqueued')} · {done}
                </p>
              )}
              {blocked > 0 && (
                <p className="batch-hint text-coral">
                  <AlertTriangle />
                  {t('manager.skipped')} · {blocked}
                </p>
              )}
              {rows.some((row) => row.issue === 'unreadable') && (
                <button
                  className="k-button quiet"
                  disabled={!!pending}
                  onClick={() => {
                    setWork(sources.filter((item) => item.failed));
                    setSources((old) =>
                      old.map((item) =>
                        item.failed ? { ...item, failed: false } : item
                      )
                    );
                  }}
                >
                  <RotateCcw />
                  {t('common.actions.retry')}
                </button>
              )}
              <ul>
                {rows.map((row) => (
                  <Row
                    key={row.source.id}
                    row={row}
                    rejected={rejected.has(row.source.id)}
                    remove={() =>
                      setSources((old) =>
                        old.filter((source) => source.id !== row.source.id)
                      )
                    }
                  />
                ))}
              </ul>
            </div>
          </fieldset>
          <footer>
            <button
              className="k-button"
              disabled={busy}
              onClick={() => close(done > 0)}
            >
              {t(done ? 'workspace.convert.history' : 'common.actions.cancel')}
            </button>
            <button
              className="k-button primary"
              disabled={busy || invalid || !!pending || !ready.length}
              onClick={() => void launch()}
            >
              {busy || pending ? (
                <LoaderCircle className="animate-spin" />
              ) : (
                <ArrowLeftRight />
              )}
              {t(
                rejected.size
                  ? 'manager.retryAll'
                  : 'conversion.dialog.actions.convert'
              )}{' '}
              ({busy ? progress + '/' : ''}
              {ready.length})
            </button>
          </footer>
        </PanelContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
