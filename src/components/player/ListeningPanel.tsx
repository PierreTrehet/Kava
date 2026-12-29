import { useTranslation } from 'react-i18next';
import { useEffect, useState } from 'react';
import {
  BookmarkPlus,
  BookOpen,
  Clock3,
  Timer,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Pencil,
  Trash2,
  Copy,
  FileDown,
  ExternalLink
} from 'lucide-react';
import { isTauri, invoke } from '@tauri-apps/api/core';
import { useDesk, isDiscreet } from '@/store/deskStore';
import { usePlayerStore } from '@/store/playerStore';
import type { LibraryEntry } from '@/store/libraryStore';
import { pauseMedia } from '@/store/videoStore';
import { captionLibrary } from '@/lib/captionLibrary';
import {
  useListening,
  useCategory,
  useProfile,
  metadataFor,
  refreshTracks
} from '@/store/listeningStore';
import { useOrganizer } from '@/store/organizerStore';
import { editDetails } from '@/lib/curation';
import {
  clockLabel,
  timeCode,
  nextChapter,
  remaining,
  type Category
} from '@/lib/playbackTools';
import { marksFor, type Marker } from '@/lib/listening';
import { noteSheet, safeShare } from '@/lib/captions';
import { canPlay } from '@/lib/hybrid';
import { saveText } from '@/lib/textDocument';
import { searchText } from '@/lib/mediaFormat';
import DownloadDialog from '@/pages/Downloads/DownloadDialog';
import {
  ConfirmChoice,
  ToolBody,
  ToolTabs,
  useOperation
} from '@/pages/Library/LibraryTools';
import {
  jump,
  skipBy,
  markHere,
  setSleep,
  extendSleep,
  playSpan
} from './listeningControl';
import { CaptionPanel } from './CaptionPanel';
import { ClipPanel } from './ClipPanel';
import { TranscriptionPanel } from './TranscriptionPanel';
import { useNetworkTracks } from '@/lib/networkPlayback';
import { LevelOptions } from './LevelOptions';
import './listening.css';

export type ReaderProps = { entry: LibraryEntry };
const tabs = [
  'marks',
  'playback',
  'timer',
  'abClip',
  'captions',
  'transcription',
  'notes'
] as const;
type Tab = (typeof tabs)[number];
const useCursor = (id: string) =>
  usePlayerStore((s) =>
    s.currentId === id ? Math.trunc(s.progressSec * 10) / 10 : 0
  );
const wallTime = (at: number, locale: string) =>
  new Date(at).toLocaleTimeString(locale, {
    hour: '2-digit',
    minute: '2-digit'
  });
function useClock(active: boolean) {
  const [now, refresh] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => refresh(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}
function SleepChip() {
  const { t, i18n } = useTranslation();
  const timer = useListening((s) => s.timer);
  const on = timer?.kind === 'clock';
  const now = useClock(on);
  if (!timer) return null;
  const when =
    timer.kind === 'clock'
      ? wallTime(timer.at, i18n.language)
      : timer.kind === 'title'
        ? t('listening.endTitle')
        : t('listening.endChapter');
  const label = on
    ? t('listening.stopAt', { time: when }) +
      ' · ' +
      t('listening.minutesLeft', {
        value: Math.max(1, Math.ceil((timer.at - now) / 60000))
      })
    : t('listening.stop') + ' · ' + when;
  return (
    <button
      type="button"
      className="listen-timer"
      title={label + ' · ' + t('listening.extend')}
      aria-label={label + ' · ' + t('listening.extendFull')}
      onClick={() => extendSleep(15)}
    >
      <Timer />
      <span className="listen-clock">{when}</span> +15
    </button>
  );
}

export function ListeningButton({
  entry,
  video,
  label
}: {
  entry: LibraryEntry;
  video?: boolean;
  label?: boolean;
}) {
  const { t } = useTranslation();
  const [tab, choose] = useState<Tab>();
  const current = usePlayerStore((s) => s.currentId === entry.id);
  const title = t('listening.reader');
  const open = () => {
    if (document.fullscreenElement)
      void document.exitFullscreen().catch(() => undefined);
    choose(!entry.preview && !isDiscreet(entry.id) ? 'marks' : 'playback');
  };
  return (
    <span className="listen-tools">
      {current && !label && <SleepChip />}
      <button
        type="button"
        title={title}
        aria-label={title}
        className={
          label ? 'k-button' : video ? 'video-control' : 'k-playback-action'
        }
        onClick={open}
      >
        <BookOpen size={18} />
        {label && <span>{title}</span>}
      </button>
      {tab && <Reader key={entry.id} entry={entry} tab={tab} choose={choose} />}
    </span>
  );
}
function Reader({
  entry,
  tab,
  choose
}: ReaderProps & { tab: Tab; choose: (t?: Tab) => void }) {
  const { t } = useTranslation();
  const privateMode =
    useDesk((s) => s.discreet || s.privateId === entry.id) || entry.preview;
  useEffect(() => {
    void metadataFor(entry);
    if (!entry.preview)
      void useOrganizer
        .getState()
        .refresh()
        .catch(() => undefined);
  }, [entry]);
  const choices = privateMode
    ? (['playback', 'timer', 'abClip'] as Tab[])
    : [...tabs];
  const section = choices.includes(tab) ? tab : 'playback';
  return (
    <DownloadDialog
      title={t('listening.reader')}
      icon={BookOpen}
      description={entry.title}
      onClose={() => choose()}
    >
      <div className="listen-panel" onKeyDown={(e) => e.stopPropagation()}>
        <ToolTabs
          options={choices}
          active={section}
          label={(key) => t('listening.' + key)}
          onChange={choose}
        />
        {privateMode && (
          <p className="k-muted">
            {entry.phoneStream
              ? t('link.streamReadOnly')
              : entry.preview
                ? t('listening.addToLibrary')
                : t('listening.privateTools')}
          </p>
        )}
        {section === 'playback' && <Profiles entry={entry} />}
        {section === 'timer' && <TimerPanel entry={entry} />}
        {section === 'marks' && (
          <Bookmarks
            entry={entry}
            close={() => choose()}
            clip={() => choose('abClip')}
          />
        )}
        {section === 'abClip' && <ClipPanel entry={entry} />}
        {section === 'captions' && <CaptionPanel entry={entry} />}
        {section === 'transcription' && (
          <TranscriptionPanel entry={entry} edit={() => choose('captions')} />
        )}
        {section === 'notes' && <Notes entry={entry} />}
      </div>
    </DownloadDialog>
  );
}
function Profiles({ entry }: ReaderProps) {
  const { t, i18n } = useTranslation();
  const category = useCategory(entry);
  const network = useNetworkTracks(entry.id);
  const categories: Record<Category, string> = {
    music: t('listening.categoryMusic'),
    speech: t('listening.categorySpeech'),
    video: t('listening.categoryVideo')
  };
  const profile = useProfile(entry);
  const { speed, back, forward, rewind } = profile;
  const values = useListening((s) => s.categories);
  const set = useListening((s) => s.set);
  const update = useListening((s) => s.profile);
  const current = usePlayerStore((s) => s.currentId === entry.id);
  const playing = usePlayerStore((s) => current && s.status === 'playing');
  const cursor = useCursor(entry.id);
  const speedOptions = [
    0.5, 0.75, 0.85, 1, 1.1, 1.15, 1.2, 1.25, 1.3, 1.4, 1.5, 1.6, 1.75, 2, 2.25,
    2.5
  ];
  const nums = [5, 10, 15, 20, 30, 45, 60, 90];
  const select = (key: string) => {
    const next = { ...values };
    if (key) next[entry.id] = key as Category;
    else delete next[entry.id];
    set({ categories: next });
  };
  return (
    <ToolBody>
      <div className="tools-twos">
        <label>
          {t('listening.category')}
          <select
            value={values[entry.id] ?? ''}
            disabled={entry.preview || isDiscreet(entry.id)}
            onChange={(e) => select(e.target.value)}
          >
            <option value="">
              {t('listening.auto')} · {categories[category]}
            </option>
            {Object.entries(categories).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('listening.speed')} · {categories[category]}
          <select
            value={speed}
            onChange={(e) =>
              update(category, { speed: Number(e.target.value) })
            }
          >
            {speedOptions.map((n) => (
              <option key={n} value={n}>
                {n.toLocaleString(i18n.language)}×
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('listening.skipBack')}
          <select
            value={back}
            onChange={(e) => update(category, { back: Number(e.target.value) })}
          >
            {nums.map((n) => (
              <option key={n} value={n}>
                {t('listening.seconds', { value: n })}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('listening.skipAhead')}
          <select
            value={forward}
            onChange={(e) =>
              update(category, { forward: Number(e.target.value) })
            }
          >
            {nums.map((n) => (
              <option key={n} value={n}>
                {t('listening.seconds', { value: n })}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="k-muted">
        {t('listening.categoryHint', { name: categories[category] })}
      </p>
      <label>
        <input
          type="checkbox"
          checked={rewind}
          onChange={(e) => update(category, { rewind: e.target.checked })}
        />
        {t('listening.rewindLongPause')}
      </label>
      <div className="k-wrap">
        <button
          className="k-button"
          disabled={!current}
          aria-label={
            t('listening.skipBack') +
            ' · ' +
            t('listening.seconds', { value: back })
          }
          onClick={() => skipBy(entry, -back)}
        >
          <RotateCcw />
          {t('listening.seconds', { value: back })}
        </button>
        <button
          className="k-button primary"
          disabled={!canPlay(entry)}
          aria-label={
            playing ? t('library.actions.pause') : t('library.actions.play')
          }
          onClick={() =>
            playing ? void pauseMedia() : jump(entry, cursor, true)
          }
        >
          {playing ? <Pause /> : <Play />}
          {clockLabel(Math.floor(cursor))}
        </button>
        <button
          className="k-button"
          disabled={!current}
          aria-label={
            t('listening.skipAhead') +
            ' · ' +
            t('listening.seconds', { value: forward })
          }
          onClick={() => skipBy(entry, forward)}
        >
          <RotateCw />
          {t('listening.seconds', { value: forward })}
        </button>
      </div>
      {entry.kind === 'audio' && !!network?.choices.length && (
        <label>
          {t('listening.qualityLanguage')}
          <select
            value={network.selected}
            onChange={(e) => network.select(Number(e.target.value))}
          >
            <option value={-1}>{t('listening.auto')}</option>
            {network.choices.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
      )}
      <LevelOptions entry={entry} />
    </ToolBody>
  );
}
function TimerPanel({ entry }: ReaderProps) {
  const { t, i18n } = useTranslation();
  const timer = useListening((s) => s.timer);
  const p = useCursor(entry.id);
  const { speed } = useProfile(entry);
  const current = usePlayerStore(
    (s) => s.currentId === entry.id && s.status !== 'idle'
  );
  const duration = usePlayerStore((s) => s.durationSec);
  const chapters = useListening((s) => s.metadata[entry.id]?.chapters);
  const chapter = nextChapter(chapters ?? [], p);
  const now = useClock(!!timer);
  const rest = timer ? remaining(timer, now, entry.id, p, duration, speed) : 0;
  return (
    <ToolBody>
      <h3 className="k-subtitle k-wrap">
        <Timer size={20} />
        {t('listening.stopPlayback')}
      </h3>
      {!current && <p className="k-muted">{t('listening.startForTimer')}</p>}
      <div className="k-wrap">
        {[15, 30, 45].map((n) => (
          <button
            key={n}
            className="k-button"
            disabled={!current}
            onClick={() =>
              setSleep({ kind: 'clock', at: Date.now() + 60000 * n })
            }
          >
            {t('listening.minutes', { value: n })}
          </button>
        ))}
        <button
          className="k-button"
          disabled={!current}
          onClick={() => setSleep({ kind: 'title', id: entry.id })}
        >
          {t('listening.endTitle')}
        </button>
        {chapter && (
          <button
            className="k-button"
            disabled={!current}
            onClick={() =>
              setSleep({ kind: 'chapter', id: entry.id, at: chapter.end })
            }
          >
            {t('listening.endChapter')} · {chapter.title}
          </button>
        )}
      </div>
      {timer && (
        <section className="tools-box">
          <strong className="k-wrap">
            <Clock3 size={17} />
            {timer.kind === 'clock'
              ? t('listening.stopAt', {
                  time: wallTime(timer.at, i18n.language)
                })
              : timer.kind === 'title'
                ? t('listening.endTitle')
                : t('listening.endChapter')}
          </strong>
          {Number.isFinite(rest) && (
            <p>
              {t('listening.remaining')} · {clockLabel(Math.ceil(rest))}
              {timer.kind !== 'clock' &&
                ' · ' +
                  t('listening.continuousUntil', {
                    time: wallTime(now + rest * 1000, i18n.language)
                  })}
            </p>
          )}
          <div className="k-wrap">
            <button className="k-button" onClick={() => extendSleep(15)}>
              {timer.kind === 'clock'
                ? t('listening.extend')
                : t('listening.stopAfter15')}
            </button>
            <button className="k-button" onClick={() => setSleep()}>
              {t('listening.disableTimer')}
            </button>
          </div>
        </section>
      )}
      <p className="k-muted">{t('listening.timerHint')}</p>
    </ToolBody>
  );
}

function Bookmarks({
  entry,
  close,
  clip
}: ReaderProps & { close: () => void; clip: () => void }) {
  const { t } = useTranslation();
  const current = usePlayerStore((s) => s.currentId === entry.id);
  const cursor = useCursor(entry.id);
  const duration = usePlayerStore((s) =>
    s.currentId === entry.id ? s.durationSec : (entry.durationSec ?? 0)
  );
  const marks = useDesk((s) => s.marks);
  const list = marksFor(marks, entry.id);
  const [when, at] = useState('');
  const [name, rename] = useState('');
  const [edit, change] = useState<Marker>();
  const [pending, confirm] = useState<Marker>();
  const [q, query] = useState('');
  const { busy, error, run } = useOperation();
  const chapters = useListening((s) => s.metadata[entry.id]?.chapters);
  const [indexed, showIndex] = useState<boolean>();
  useEffect(() => {
    if (!chapters?.length) return;
    let live = true;
    void captionLibrary
      .chapterStatus(entry.id)
      .then((found) => {
        if (live) showIndex(found);
      })
      .catch(() => {
        if (live) showIndex(false);
      });
    return () => {
      live = false;
    };
  }, [chapters, entry.id]);
  const toggleChapters = () =>
    void run(async () => {
      if (!chapters?.length || indexed === undefined || isDiscreet(entry.id))
        return;
      await captionLibrary.setChapters(
        entry.id,
        indexed
          ? []
          : chapters.map(({ start, end, title }) => ({
              start,
              end,
              text: title
            }))
      );
      if (!indexed) useListening.getState().set({ useTextIndex: true });
      showIndex(!indexed);
      refreshTracks();
    });
  const reset = () => {
    change(undefined);
    rename('');
    at('');
  };
  const save = () =>
    void run(
      () => {
        const time = when.trim() ? timeCode(when) : cursor;
        if (
          time === undefined ||
          (duration > 0 && time >= duration) ||
          (edit?.end !== undefined && time >= edit.end)
        )
          throw new Error(t('listening.invalidTime'));
        markHere(entry, name, time, edit?.end, edit?.id);
        reset();
      },
      edit ? t('listening.markerSaved') : t('listening.markerAdded')
    );
  const terms = searchText(q).split(' ').filter(Boolean);
  const match = (line: string) =>
    terms.every((t) => searchText(line).includes(t));
  const go = (pos: number, end?: number) => {
    if (end) playSpan(entry, { start: pos, end });
    else jump(entry, pos, true);
    close();
  };
  return (
    <ToolBody busy={busy} error={error}>
      <div className="listen-langs">
        <label>
          {t('listening.markerName')}
          <input
            dir="auto"
            type="text"
            placeholder={t('listening.markerExample')}
            maxLength={8000}
            value={name}
            onChange={(e) => rename(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') save();
            }}
          />
        </label>
        <label className="listen-number">
          {t('listening.time')}
          <input
            dir="ltr"
            value={when}
            placeholder={clockLabel(cursor)}
            onChange={(e) => at(e.target.value)}
          />
        </label>
        <button className="k-button primary" onClick={save}>
          <BookmarkPlus />
          {edit ? t('listening.save') : t('listening.addMarker')}
        </button>
      </div>
      <div className="k-wrap">
        {edit && (
          <button className="k-button" onClick={reset}>
            {t('listening.cancelEdit')}
          </button>
        )}
        <button
          className="k-button"
          disabled={!current}
          onClick={() => at(clockLabel(cursor))}
        >
          {t('listening.position')} · {clockLabel(Math.floor(cursor))}
        </button>
        <button className="k-button" onClick={clip}>
          {t('listening.selectSpan')}
        </button>
      </div>
      <p className="k-muted">{t('listening.markerKeys')}</p>
      {!!(list.length || chapters?.length) && (
        <input
          type="search"
          aria-label={t('listening.filterSpans')}
          placeholder={t('listening.filterSpans')}
          value={q}
          onChange={(e) => query(e.target.value)}
        />
      )}
      {pending && (
        <ConfirmChoice
          question={t('listening.confirmMarker', { name: pending.text })}
          action={t('listening.removeMarker')}
          cancel={() => confirm(undefined)}
          accept={() =>
            void run(() => {
              const s = useDesk.getState();
              s.set({ marks: s.marks.filter((m) => m.id !== pending.id) });
              if (edit?.id === pending.id) reset();
              confirm(undefined);
            })
          }
        />
      )}
      <h3 className="k-minor">
        {t('listening.myMarkers')} · {list.length}
      </h3>
      <ol>
        {list
          .filter((m) => match(m.text))
          .map((m) => (
            <li key={m.id}>
              <button
                disabled={!canPlay(entry)}
                onClick={() => go(m.time, m.end)}
              >
                <time>
                  {clockLabel(m.time)}
                  {m.end ? ' – ' + clockLabel(m.end) : ''}
                </time>
                {m.text}
              </button>
              <button
                className="k-icon"
                title={t('listening.edit')}
                aria-label={t('listening.editNamed', { name: m.text })}
                onClick={() => {
                  change(m);
                  at(clockLabel(m.time));
                  rename(m.text);
                }}
              >
                <Pencil />
              </button>
              <button
                className="k-icon"
                title={t('listening.remove')}
                aria-label={t('listening.removeNamed', { name: m.text })}
                onClick={() => confirm(m)}
              >
                <Trash2 />
              </button>
            </li>
          ))}
      </ol>
      {!!chapters?.length && (
        <>
          <div className="k-line">
            <h3 className="k-minor">
              {t('listening.chapters')} · {chapters.length}
            </h3>
            <button
              type="button"
              className="panel-text-action"
              disabled={busy || indexed === undefined}
              onClick={toggleChapters}
            >
              {t(indexed ? 'desk.dropChapters' : 'desk.keepChapters')}
            </button>
          </div>
          <p className="k-muted">{t('desk.chapterIndexInfo')}</p>
          <ol>
            {chapters
              .filter((c) => match(c.title))
              .map((c, i) => (
                <li
                  key={i}
                  className={
                    current && c.start <= cursor && cursor < c.end
                      ? 'listen-current'
                      : ''
                  }
                >
                  <button
                    disabled={!canPlay(entry)}
                    onClick={() => go(c.start)}
                  >
                    <time>{clockLabel(c.start)}</time>
                    {c.title}
                  </button>
                </li>
              ))}
          </ol>
        </>
      )}
    </ToolBody>
  );
}

function Notes({ entry }: ReaderProps) {
  const { t } = useTranslation();
  const details = useOrganizer((s) => s.details[entry.id]);
  const marks = marksFor(
    useDesk((s) => s.marks),
    entry.id
  );
  const [draft, setDraft] = useState<string>();
  const [link, include] = useState(false);
  const [saved, setSaved] = useState(false);
  const [format, as] = useState<'md' | 'txt'>('md');
  const source = details?.hideSource ? null : safeShare(entry.webpageUrl);
  const notes = draft ?? details?.notes ?? '';
  const content = noteSheet(
    { title: entry.title, notes, source, marks },
    format,
    link,
    {
      title: t('listening.readingNotes'),
      marks: t('listening.marks')
    }
  );
  const { busy, error, run } = useOperation();
  const remember = () =>
    void run(async () => {
      await useOrganizer
        .getState()
        .apply([[entry.id, editDetails(details, { notes })]]);
      setDraft(undefined);
    }, t('listening.notesSaved'));
  const save = () =>
    void run(async () => {
      setSaved(false);
      const path = await saveText('notes', 'Kava-notes.' + format, content);
      setSaved(!!path);
    });
  return (
    <ToolBody busy={busy} error={error}>
      <label>
        {t('listening.personalNotes')}
        <textarea
          dir="auto"
          value={notes}
          maxLength={100000}
          onChange={(e) => setDraft(e.target.value)}
        />
      </label>
      <div className="k-wrap">
        <button
          className="k-button"
          disabled={draft === undefined}
          onClick={remember}
        >
          {t('listening.saveDetails')}
        </button>
      </div>
      <h3 className="k-minor">
        {t('listening.exportMarks', { total: marks.length })}
      </h3>
      <label>
        <input
          type="checkbox"
          disabled={!source}
          checked={!!source && link}
          onChange={(e) => include(e.target.checked)}
        />
        {source
          ? t('listening.includeLink') + ' · ' + source
          : t('listening.noLink')}
      </label>
      <div className="k-wrap">
        <button
          className="k-choice"
          aria-pressed={format === 'md'}
          onClick={() => as('md')}
        >
          Markdown
        </button>
        <button
          className="k-choice"
          aria-pressed={format === 'txt'}
          onClick={() => as('txt')}
        >
          {t('listening.text')}
        </button>
      </div>
      <pre dir="auto" className="listen-sheet tools-box">
        {content}
      </pre>
      <p className="k-muted">{t('listening.checkPreview')}</p>
      <div className="k-wrap">
        <button className="k-button primary" onClick={save}>
          <FileDown />
          {t('listening.exportNotes')}
        </button>
        <button
          className="k-button"
          onClick={() =>
            void run(
              () => navigator.clipboard.writeText(content),
              t('listening.notesCopied')
            )
          }
        >
          <Copy />
          {t('listening.copyNotes')}
        </button>
        {saved && isTauri() && (
          <button
            className="k-button"
            onClick={() =>
              void run(async () => {
                await invoke('document_open_note');
                setSaved(false);
              })
            }
          >
            <ExternalLink />
            {t('listening.openNotes')}
          </button>
        )}
      </div>
      {saved && <p role="status">{t('listening.exported')}</p>}
    </ToolBody>
  );
}
