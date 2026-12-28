import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { transferText } from '@/lib/intakeText';
import { ClipboardCheck } from 'lucide-react';
import { toast } from 'sonner';
import {
  localReport,
  qualitySummary,
  recordedQuality,
  transferCause,
  type Quality,
  type Verified
} from '@/lib/transferReport';
import { getDiagnostics } from '@/lib/ipc';
import { invokeCommand } from '@/lib/invokeCommand';
import { messageOf } from '@/lib/onlineMedia';
import type { Inspection } from '@/store/organizerStore';
import type { QueueItem } from './types';

export function TransferReport({
  item,
  onClose
}: {
  item: QueueItem;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [results, setResults] = useState<Array<Verified | undefined>>([]);
  const [total, setTotal] = useState(0);
  const [doc, setDoc] = useState('');
  const done = item.state === 'completed';
  const multi = !!item.playlistProgress || item.meta?.kind === 'playlist';
  const [panelChoice, setPanelChoice] = useState<{
    id: string;
    quality: Quality;
  }>();
  const choice =
    panelChoice?.id === item.id
      ? panelChoice.quality
      : recordedQuality(item.id);
  useEffect(() => {
    let closed = false;
    if (!multi && !recordedQuality(item.id).selector) {
      void invokeCommand<Quality | null>(
        'chrome_quality',
        { job: item.id },
        () => null
      )
        .then((quality) => {
          if (!closed && quality) setPanelChoice({ id: item.id, quality });
        })
        .catch(() => {});
    }
    async function measure() {
      const ids = multi
        ? (
            await invokeCommand<{ id: string }[]>(
              'intake_members',
              { job: item.id },
              () => []
            )
          ).map((x) => x.id)
        : [item.id];
      if (closed) return;
      setTotal(ids.length);
      const rows: Array<Verified | undefined> = [];
      for (const id of ids) {
        if (closed) break;
        const info = await invokeCommand<Inspection | undefined>(
          'organizer_inspect',
          { id, checksum: false },
          () => undefined
        ).catch(() => undefined);
        rows.push(info);
        if (!closed && (rows.length % 5 === 0 || rows.length === ids.length))
          setResults(rows.slice());
      }
    }
    setResults([]);
    setDoc('');
    setTotal(0);
    if (done) void measure().catch(() => {});
    return () => {
      closed = true;
    };
  }, [item.id, done, multi]);
  if (item.state === 'error' || item.state === 'canceled') {
    const cause = transferCause(item.errorReason, transferText);
    return (
      <section className="tools-box">
        <strong>{cause.title}</strong>
        <span>{cause.advice}</span>
        {(choice.target || choice.source || choice.selector) && (
          <p>
            {qualitySummary(item.kind, choice, undefined, transferText, false)}
          </p>
        )}
        <button
          className="k-button"
          onClick={() => {
            onClose();
            window.dispatchEvent(
              new CustomEvent('kava:retry', { detail: item })
            );
          }}
        >
          {t('intake.retryQuality')}
        </button>
        {doc ? (
          <>
            <pre
              dir="auto"
              className="whitespace-pre-wrap"
              role="status"
              aria-atomic="true"
            >
              {doc}
            </pre>
            <button
              className="k-button"
              onClick={() =>
                void navigator.clipboard
                  .writeText(doc)
                  .then(() => toast.success(t('intake.copied')))
                  .catch((e) => toast.error(messageOf(e)))
              }
            >
              <ClipboardCheck aria-hidden />
              {t('intake.copyReport')}
            </button>
          </>
        ) : (
          <button
            className="k-button"
            onClick={() =>
              void getDiagnostics()
                .then((d) => setDoc(localReport(item, d, transferText)))
                .catch(() => setDoc(localReport(item, {}, transferText)))
            }
          >
            {t('intake.previewReport')}
          </button>
        )}
      </section>
    );
  }
  const count = new Map<string, number>();
  for (const row of results) {
    const label = qualitySummary(item.kind, choice, row, transferText);
    count.set(label, (count.get(label) ?? 0) + 1);
  }
  return (
    <section className="tools-box">
      <strong>
        {t(
          done && results.some((r) => r?.audio != null)
            ? 'intake.measured'
            : 'intake.quality'
        )}
      </strong>
      {choice.selector && (
        <p>{t('intake.selectedTrack', { value: choice.selector })}</p>
      )}
      {count.size ? (
        [...count].map(([label, n]) => (
          <span key={label}>
            {multi ? n + ' × ' : ''}
            {label}
          </span>
        ))
      ) : (
        <span>
          {qualitySummary(item.kind, choice, undefined, transferText)}
        </span>
      )}
      {total > results.length && (
        <progress
          max={total}
          value={results.length}
          aria-label={t('intake.verifyingFiles')}
        />
      )}
    </section>
  );
}
