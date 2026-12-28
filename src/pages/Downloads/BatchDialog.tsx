import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PlatformSignal } from '@/components/library/PlatformSignal';
import {
  serviceForUrl,
  extractorForUrl,
  restrictionForUrl
} from '@/data/platformIndex';
import { serviceSignal } from '@/lib/platformHealth';
import {
  usePlatformHealth,
  usePlatformTime
} from '@/store/platformHealthStore';
import {
  ListPlus,
  Clipboard,
  Undo2,
  Music,
  Film,
  CircleAlert,
  ListFilter
} from 'lucide-react';
import { toast } from 'sonner';
import { useQueueStore } from '@/store/queueStore';
import type { QueueItem } from './types';
import { batchReview, errorReport, nextBatch, type CheckResult } from './links';
import { readText, saveText } from '@/lib/textDocument';
import { messageOf, type Destination } from '@/lib/onlineMedia';
import { Destinations } from './DeliveryOptions';
import { analyzeMedia } from './ipc';
import DownloadDialog from './DownloadDialog';

const LIMIT = 50;

export default function BatchDialog({
  initialText,
  items,
  preferVideo,
  onClose,
  onAdded
}: {
  initialText: string;
  items: QueueItem[];
  preferVideo: boolean;
  onClose: () => void;
  onAdded: (id: string) => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState(initialText);
  const [video, setVideo] = useState(preferVideo);
  const [busy, setBusy] = useState(false);
  const [previous, setPrevious] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number }>();
  const input = useRef<HTMLTextAreaElement>(null);
  const health = usePlatformHealth();
  const [destination, setDestination] = useState<Destination>({});
  const [checks, setChecks] = useState(new Map<string, CheckResult>());
  const [reviewing, setReviewing] = useState(false);
  const cancel = useRef(false);
  const { links, problems, group, recognized } = useMemo(
    () =>
      batchReview(
        text,
        items
          .filter(
            (item) =>
              item.state !== 'error' &&
              item.state !== 'canceled' &&
              (video ? item.kind === 'video' : item.format === 'mp3')
          )
          .map((item) => item.url),
        checks
      ),
    [items, text, video, checks]
  );

  const reasonText = (reason: (typeof problems)[number]['reason']) =>
    t(
      {
        invalid: 'panels.invalid',
        playlist: 'panels.playlist',
        duplicate: 'panels.duplicate',
        queued: 'intake.alreadySent',
        failed: 'intake.invalidAnalysis',
        unavailable: 'intake.noFormat',
        rejected: 'intake.addFailed'
      }[reason]
    );
  const now = usePlatformTime();
  const warnings = useMemo(() => {
    const result = new Map<string, string>();
    for (const link of links.slice(0, LIMIT)) {
      const service = serviceForUrl(link);
      if (restrictionForUrl(link)) {
        result.set(new URL(link).hostname, link);
        continue;
      }
      if (!service) continue;
      const signal = serviceSignal(
        service,
        health,
        now,
        extractorForUrl(service, link)
      );
      if (signal.status === 'down' || signal.status === 'watch')
        result.set(service.domain, link);
    }
    return [...result.values()];
  }, [health, links, now]);
  const setValue = (value: string) => {
    setText(value);
    setPrevious(null);
  };
  async function paste() {
    try {
      const fragment = (await navigator.clipboard.readText()).trim();
      if (fragment && input.current && !input.current.disabled) {
        const value = input.current.value.trimEnd();
        setValue(value ? value + '\n' + fragment : fragment);
      }
    } catch {
      input.current?.focus();
      input.current?.setAttribute('placeholder', 'Ctrl+V');
    }
  }

  async function review() {
    if (busy) return;
    const targets =
      checks.size &&
      problems.some((p) =>
        ['failed', 'unavailable', 'rejected'].includes(p.reason)
      )
        ? problems
            .filter((p) =>
              ['failed', 'unavailable', 'rejected'].includes(p.reason)
            )
            .slice(0, LIMIT)
            .map((p) => p.link)
        : links.filter((url) => !checks.has(url)).slice(0, LIMIT);
    if (!targets.length) return;
    cancel.current = false;
    setReviewing(true);
    setBusy(true);
    const next = new Map(checks);
    try {
      for (const [index, url] of targets.entries()) {
        if (cancel.current) break;
        setProgress({ done: index, total: targets.length });
        try {
          const meta = await analyzeMedia(url);
          const available =
            meta.kind === 'single' &&
            meta.formats.some(
              (f) =>
                !f.isDrm &&
                (f.kind === 'progressive' ||
                  f.kind === (video ? 'video' : 'audio'))
            );
          next.set(url, available ? 'ok' : 'unavailable');
        } catch {
          next.set(url, 'failed');
        }
      }
      setChecks(next);
    } finally {
      setReviewing(false);
      setBusy(false);
      setProgress(undefined);
    }
  }

  async function loadText() {
    try {
      const file = await readText('batch');
      if (!file) return;
      const next = [text.trimEnd(), file.content.trim()]
        .filter(Boolean)
        .join('\n');
      if (next.length > 8193 * 1000) throw new Error(t('intake.batchLimit'));
      setValue(next);
    } catch (e) {
      toast.error(messageOf(e));
    }
  }
  async function submit() {
    if (busy || !group.length) return;
    setBusy(true);
    setProgress({ done: 0, total: group.length });
    const failed: string[] = [];
    const accepted: string[] = [];
    let first: string | undefined;
    try {
      for (const [index, url] of group.entries()) {
        try {
          const id = await useQueueStore.getState().enqueue(
            video
              ? {
                  url,
                  ...destination,
                  target: 'video',
                  videoFmt: 'mp4',
                  formatId: 'bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b'
                }
              : {
                  url,
                  ...destination,
                  target: 'audio',
                  audioFmt: 'mp3',
                  formatId: 'bestaudio/best'
                }
          );
          if (!id) failed.push(url);
          else {
            first ??= id;
            accepted.push(url);
          }
        } catch {
          failed.push(url);
        }
        setProgress({ done: index + 1, total: group.length });
      }
      if (first) onAdded(first);
      const left = nextBatch(text, accepted);
      if (!left.trim()) {
        onClose();
        return;
      }
      setValue(left);
      if (failed.length) {
        const next = new Map(checks);
        for (const url of failed) next.set(url, 'rejected');
        setChecks(next);
        toast.error(t('manager.retryFailed'));
      } else toast.success(t('intake.batchAdded', { n: accepted.length }));
    } finally {
      setBusy(false);
      setProgress(undefined);
    }
  }

  return (
    <DownloadDialog
      compact
      busy={busy}
      icon={ListPlus}
      title={t('manager.batch')}
      description={t('manager.batchHint')}
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form
        className="batch-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="k-line batch-actions flex-wrap">
          <label htmlFor="batch-links" className="font-bold">
            {t('manager.links')}
          </label>
          <span
            className="batch-total"
            role="status"
            aria-atomic="true"
            data-over={links.length > LIMIT}
            dir="ltr"
          >
            {links.length} / {LIMIT}
          </span>
          <button
            className="panel-text-action"
            type="button"
            disabled={busy}
            onClick={() => void loadText()}
          >
            {t('intake.importTxt')}
          </button>
          {navigator.clipboard && (
            <button
              className="panel-text-action ms-auto"
              type="button"
              onClick={paste}
              disabled={busy}
            >
              <Clipboard />
              {t('manager.paste')}
            </button>
          )}
        </div>
        <textarea
          ref={input}
          id="batch-links"
          autoFocus
          value={text}
          disabled={busy}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (
              (event.ctrlKey || event.metaKey) &&
              event.key === 'Enter' &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              void submit();
            }
          }}
          dir="ltr"
          rows={6}
          spellCheck={false}
          maxLength={1000 * 8193}
          placeholder={'https://…\nhttps://…'}
          className="k-field"
        />
        {links.length > LIMIT && (
          <p role="status" className="k-info">
            {t('intake.confirmLater', { max: LIMIT, n: links.length - LIMIT })}
          </p>
        )}
        <div className="k-wrap">
          <span className="k-muted" role="status" aria-atomic="true">
            {t('intake.analysisCount', {
              done: recognized,
              remaining: links.length - recognized
            })}
          </span>
          {!busy ? (
            <button
              type="button"
              className="panel-text-action ms-auto"
              onClick={() => void review()}
              disabled={
                recognized === links.length &&
                !problems.some((p) =>
                  ['failed', 'unavailable', 'rejected'].includes(p.reason)
                )
              }
            >
              {t(
                problems.some((p) =>
                  ['failed', 'unavailable', 'rejected'].includes(p.reason)
                )
                  ? 'manager.retryAll'
                  : 'intake.checkLinks'
              )}
            </button>
          ) : (
            reviewing && (
              <button
                type="button"
                className="panel-text-action"
                onClick={() => {
                  cancel.current = true;
                }}
              >
                {t('intake.stopAfter')}
              </button>
            )
          )}
        </div>
        {problems.length > 0 && !busy && (
          <section className="batch-issues">
            <div className="k-line flex-wrap">
              <strong>
                <CircleAlert aria-hidden />
                {t('manager.skipped')} · {problems.length}
              </strong>
              <button
                type="button"
                className="panel-text-action"
                onClick={() =>
                  void saveText(
                    'report',
                    'Kava-report.txt',
                    errorReport(
                      problems,
                      (n, reason) =>
                        t('panels.line', { n }) + ' — ' + reasonText(reason)
                    )
                  ).catch((e) => toast.error(messageOf(e)))
                }
              >
                {t('intake.exportErrors')}
              </button>
              <button
                type="button"
                className="panel-text-action"
                onClick={() => {
                  setPrevious(text);
                  setText(links.join('\n'));
                  input.current?.focus();
                }}
              >
                <ListFilter />
                {t('panels.cleanup')}
              </button>
            </div>
            <div className="batch-lines">
              {problems.slice(0, LIMIT).map((problem) => (
                <button
                  key={problem.line}
                  type="button"
                  onClick={() => {
                    const el = input.current;
                    if (!el) return;
                    el.focus();
                    el.setSelectionRange(problem.start, problem.end);
                    const lineHeight = parseFloat(
                      getComputedStyle(el).lineHeight
                    );
                    el.scrollTop = Math.max(0, lineHeight * (problem.line - 2));
                  }}
                >
                  <span>{t('panels.line', { n: problem.line })}</span>
                  {reasonText(problem.reason)}
                </button>
              ))}
            </div>
          </section>
        )}
        {previous !== null && !busy && (
          <button
            className="panel-text-action self-start"
            type="button"
            onClick={() => {
              setValue(previous);
              input.current?.focus();
            }}
          >
            <Undo2 />
            {t('panels.undo')}
          </button>
        )}
        {!busy && warnings.length > 0 && (
          <div className="batch-warnings">
            {warnings.map((link) => (
              <PlatformSignal key={link} url={link} />
            ))}
          </div>
        )}
        <div
          className="choice-cards"
          role="group"
          aria-label={t('common.labels.format')}
        >
          {[false, true].map((v) => (
            <button
              type="button"
              key={String(v)}
              disabled={busy}
              onClick={() => {
                if (v !== video) {
                  setVideo(v);
                  setDestination((d) => ({ playlistId: d.playlistId }));
                  setChecks(new Map());
                }
              }}
              aria-pressed={v === video}
            >
              {v ? <Film /> : <Music />}
              {v ? 'MP4' : 'MP3'}
              <span className="k-muted">
                {t(v ? 'common.labels.video' : 'common.labels.audio')}
              </span>
            </button>
          ))}
        </div>
        <Destinations
          kind={video ? 'video' : 'audio'}
          disabled={busy}
          value={destination}
          onChange={setDestination}
        />
        {progress && (
          <progress
            className="w-full"
            value={progress.done}
            max={progress.total}
            aria-label={t('downloads.queue.columns.progress')}
          />
        )}
        <div className="panel-actions">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="k-button"
          >
            {t('common.actions.cancel')}
          </button>
          <button
            type="submit"
            disabled={busy || !group.length}
            className="k-button primary"
          >
            <ListPlus size={17} />{' '}
            {busy
              ? t('common.states.processing') +
                ' ' +
                (progress?.done ?? 0) +
                ' / ' +
                (progress?.total ?? 0)
              : t('manager.add') +
                (group.length ? ' (' + group.length + ')' : '')}
          </button>
        </div>
      </form>
    </DownloadDialog>
  );
}
