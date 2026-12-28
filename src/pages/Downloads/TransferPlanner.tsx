import { useState, useEffect, useId } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowDown, ArrowUp, ChevronFirst, Clock3 } from 'lucide-react';
import { toast } from 'sonner';
import { invokeCommand } from '@/lib/invokeCommand';
import { minuteLabel, readMinute } from '@/lib/transferReport';
import { messageOf, transferText } from '@/lib/intakeText';
import type { QueueItem } from './types';
import DownloadDialog from './DownloadDialog';
import { ToolBody, useOperation } from '../Library/LibraryTools';

type Schedule = {
  enabled: boolean;
  start: number;
  end: number;
  maxKib: number;
};
type Report = {
  policy: Schedule;
  waiting: string[];
  open: boolean;
  parallel: number;
  running: number;
};
const storage = 'kava.transfer-schedule.v1';
const signal = 'kava:transfer-plan';
const fallback: Schedule = { enabled: false, start: 1320, end: 360, maxKib: 0 };
function simulated(
  ids: string[],
  policy: Schedule = JSON.parse(localStorage.getItem(storage) ?? 'null') ??
    fallback
): Report {
  const now = new Date(),
    m = now.getHours() * 60 + now.getMinutes();
  const open =
    !policy.enabled ||
    (policy.start < policy.end
      ? m >= policy.start && m < policy.end
      : m >= policy.start || m < policy.end);
  const keys: string[] = JSON.parse(localStorage.getItem('kava.order') ?? '[]');
  return {
    policy,
    open,
    parallel: 2,
    running: 0,
    waiting: [...new Set([...keys.filter((k) => ids.includes(k)), ...ids])]
  };
}
export async function moveTransfer(
  id: string,
  position = 0,
  waiting?: string[],
  title?: string
) {
  try {
    const report = await invokeCommand<Report>(
      'transfer_priority',
      { id, position },
      () => {
        const keys: string[] =
          waiting ?? JSON.parse(localStorage.getItem('kava.order') ?? '[]');
        const order = keys.filter((k) => k !== id);
        order.splice(position, 0, id);
        localStorage.setItem('kava.order', JSON.stringify(order));
        return simulated(order);
      }
    );
    window.dispatchEvent(new Event(signal));
    const index = report.waiting.indexOf(id);
    toast.success(
      title && index >= 0
        ? transferText('priorityRank', {
            title,
            position: index + 1,
            total: report.waiting.length
          })
        : transferText(position ? 'orderUpdated' : 'nextSlot')
    );
  } catch (e) {
    toast.error(messageOf(e));
  }
}

export function TransferPlanner({ items }: { items: QueueItem[] }) {
  const { t } = useTranslation();
  const [opened, setOpened] = useState(false);
  const [report, setReport] = useState<Report>();
  const [draft, setDraft] = useState<Schedule>(fallback);
  const [limited, setLimited] = useState(false);
  const [times, setTimes] = useState({
    start: minuteLabel(fallback.start),
    end: minuteLabel(fallback.end)
  });
  const rateHint = useId();
  const { busy, run, error, clearError } = useOperation();
  const waiting = JSON.stringify(
    items.filter((i) => i.state === 'queued').map((i) => i.id)
  );
  useEffect(() => {
    let alive = true;
    const update = () =>
      void invokeCommand<Report>('transfer_dispatch', {}, () =>
        simulated(JSON.parse(waiting))
      )
        .then((r) => {
          if (alive) setReport(r);
        })
        .catch(() => {
          if (alive) setReport(undefined);
        });
    update();
    const interval = window.setInterval(update, 15000);
    window.addEventListener(signal, update);
    return () => {
      alive = false;
      clearInterval(interval);
      window.removeEventListener(signal, update);
    };
  }, [waiting, opened]);
  const reason =
    report && !report.open
      ? t('intake.waitingUntil', { time: minuteLabel(report.policy.start) })
      : t('intake.schedule');
  const byId = new Map(items.map((i) => [i.id, i]));
  const open = () => {
    clearError();
    const policy = report?.policy ?? fallback;
    setDraft(policy);
    setLimited(policy.maxKib > 0);
    setTimes({
      start: minuteLabel(policy.start),
      end: minuteLabel(policy.end)
    });
    setOpened(true);
  };
  const save = async () => {
    const start = readMinute(times.start),
      end = readMinute(times.end);
    if (
      draft.enabled &&
      (start === undefined || end === undefined || start === end)
    )
      throw new Error(t('intake.sameTime'));
    if (
      limited &&
      (!Number.isInteger(draft.maxKib) ||
        draft.maxKib < 16 ||
        draft.maxKib > 1048576)
    )
      throw new Error(t('intake.rateBounds'));
    const policy = {
      ...draft,
      start: start ?? draft.start,
      end: end ?? draft.end,
      maxKib: limited ? draft.maxKib : 0
    };
    const next = await invokeCommand<Report>(
      'transfer_schedule',
      { policy },
      () => {
        localStorage.setItem(storage, JSON.stringify(policy));
        return simulated(JSON.parse(waiting), policy);
      }
    );
    setReport(next);
    setOpened(false);
    toast.success(t('intake.scheduleSaved'));
  };
  return (
    <>
      <button
        type="button"
        className={'k-button ' + (report && !report.open ? 'primary' : 'soft')}
        aria-label={t('intake.schedule')}
        title={reason}
        onClick={open}
      >
        <Clock3 aria-hidden />
        <span>{reason}</span>
      </button>
      {opened && (
        <DownloadDialog
          compact
          icon={Clock3}
          title={t('intake.schedule')}
          description={t('intake.scheduleHint')}
          busy={busy}
          onClose={() => setOpened(false)}
        >
          <ToolBody busy={busy} error={error}>
            {report ? (
              <section>
                <h3 className="k-minor">
                  {t('manager.waiting')} · {report.waiting.length}
                </h3>
                <p className="k-muted" role="status" aria-atomic="true">
                  {!report.open
                    ? t('intake.resuming', {
                        time: minuteLabel(report.policy.start)
                      }) + ' '
                    : ''}
                  {t('intake.activeSlots', {
                    running: report.running,
                    total: report.parallel
                  })}
                </p>
                <div className="tools-list">
                  {report.waiting.map((id, i) => {
                    const e = byId.get(id);
                    const title =
                      e?.meta?.title || t('intake.item', { n: i + 1 });
                    return (
                      <div className="k-line" key={id}>
                        <span className="min-w-0 flex-1 truncate">
                          {i + 1}. <bdi>{title}</bdi>
                        </span>
                        <div className="k-wrap">
                          {(
                            [
                              [t('intake.priority'), ChevronFirst, 0],
                              [t('manager.moveUp'), ArrowUp, i - 1],
                              [t('manager.moveDown'), ArrowDown, i + 1]
                            ] as const
                          ).map(([label, Icon, position]) => (
                            <button
                              key={label}
                              className="k-icon"
                              type="button"
                              disabled={
                                position < 0 ||
                                position >= report.waiting.length ||
                                position === i
                              }
                              title={label}
                              aria-label={label + ' · ' + title}
                              onClick={() =>
                                void moveTransfer(
                                  id,
                                  position,
                                  report.waiting,
                                  title
                                )
                              }
                            >
                              <Icon aria-hidden />
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            ) : (
              <p role="alert">{t('intake.engineUnavailable')}</p>
            )}
            <form
              className="tools-box"
              onSubmit={(e) => {
                e.preventDefault();
                void run(save);
              }}
            >
              <label>
                <input
                  type="checkbox"
                  checked={draft.enabled}
                  onChange={(e) =>
                    setDraft({ ...draft, enabled: e.target.checked })
                  }
                />
                {t('intake.onlyDuring')}
              </label>
              {draft.enabled && (
                <div className="tools-twos">
                  {(['start', 'end'] as const).map((key) => (
                    <label key={key}>
                      {t('intake.' + key)}
                      <input
                        required
                        type="time"
                        value={times[key]}
                        onChange={(e) =>
                          setTimes({ ...times, [key]: e.target.value })
                        }
                      />
                    </label>
                  ))}
                </div>
              )}
              <p className="k-muted">{t('intake.afterHours')}</p>
              <label>
                <input
                  type="checkbox"
                  checked={limited}
                  onChange={(e) => {
                    setLimited(e.target.checked);
                    if (e.target.checked && !draft.maxKib)
                      setDraft({ ...draft, maxKib: 1024 });
                  }}
                />
                {t('intake.capSpeed')}
              </label>
              <label>
                {t('intake.rate')}
                <input
                  type="number"
                  min="16"
                  max="1048576"
                  step="1"
                  required
                  value={limited ? draft.maxKib || '' : ''}
                  placeholder={
                    limited ? '16 – 1 048 576' : t('intake.unlimited')
                  }
                  aria-describedby={limited ? rateHint : undefined}
                  onChange={(e) =>
                    setDraft({ ...draft, maxKib: Number(e.target.value) })
                  }
                  disabled={!limited}
                />
              </label>
              {limited && (
                <p id={rateHint}>
                  {t('intake.rateHint', { slots: report?.parallel || 2 })}
                </p>
              )}
              <button
                className="k-button primary self-start"
                disabled={!report}
              >
                {t('common.actions.save')}
              </button>
            </form>
          </ToolBody>
        </DownloadDialog>
      )}
    </>
  );
}
