import { useTranslation } from 'react-i18next';
import { useEffect, useState } from 'react';
import { FileDown, FilePlus, Search, Trash2 } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import {
  useListening,
  chooseTrack,
  languageScope,
  refreshTracks
} from '@/store/listeningStore';
import type { LibraryEntry } from '@/store/libraryStore';
import {
  parseCaptions,
  makeVtt,
  captionTitle,
  captionTime,
  type CaptionTrack,
  type TrackInfo
} from '@/lib/captions';
import { captionLibrary as library } from '@/lib/captionLibrary';
import { readText, saveText } from '@/lib/textDocument';
import { searchText } from '@/lib/mediaFormat';
import { clockLabel, langKey } from '@/lib/playbackTools';
import {
  ToolBody,
  useOperation,
  ConfirmChoice
} from '@/pages/Library/LibraryTools';
import { embedded, subtitlesFor } from './captionPlayback';
import { jump } from './listeningControl';
import { readerNotice } from './usePassage';

type Props = { entry: LibraryEntry };
const languages = [
  'fr',
  'en',
  'es',
  'pt',
  'de',
  'it',
  'nl',
  'ru',
  'ar',
  'zh',
  'ja',
  'ko',
  'hi',
  'pl',
  'tr',
  'sv',
  'uk',
  'he',
  'vi',
  'el',
  'da',
  'fi'
];
function Languages({ entry }: Props) {
  const { t, i18n } = useTranslation();
  const names = new Intl.DisplayNames([i18n.language], { type: 'language' });
  const scope = languageScope(entry);
  const [each, change] = useState(false);
  const key = each ? 'default' : scope.key;
  const settings = useListening((s) => s.languages[key]);
  const language = useListening((s) => s.language);
  const info = useListening((s) => s.metadata[entry.id]);
  const choices = new Set([
    ...(info?.streams.map((s) => langKey(s.language)).filter(Boolean) ?? []),
    ...languages
  ]);
  const choose = (kind: 'audio' | 'subtitle') => (
    <label>
      {kind === 'audio'
        ? t('listening.audioLanguage')
        : t('listening.subtitleLanguage')}
      <select
        value={settings?.[kind] ?? ''}
        onChange={(e) => {
          language(key, { [kind]: e.target.value || undefined });
          chooseTrack(
            entry.id,
            kind === 'audio' ? { audio: undefined } : { source: undefined }
          );
        }}
      >
        <option value="">
          {key === 'default'
            ? t('listening.auto')
            : t('listening.globalPreference')}
        </option>
        {[...choices].map((v) => (
          <option value={v} key={v}>
            {names.of(v) ?? v} · {v}
          </option>
        ))}
      </select>
    </label>
  );
  if (entry.kind !== 'video') return null;
  return (
    <section className="tools-box">
      <strong>
        {t('listening.nextLanguage')} ·{' '}
        {each ? t('listening.everyItem') : scope.name}
      </strong>
      {scope.key !== 'default' && (
        <label>
          <input
            type="checkbox"
            checked={each}
            onChange={(e) => change(e.target.checked)}
          />
          {t('listening.editGlobal')}
        </label>
      )}
      <div className="tools-twos">
        {choose('audio')}
        {choose('subtitle')}
      </div>
      <p className="k-muted">{t('listening.languageHint')}</p>
    </section>
  );
}

export function CaptionPanel({ entry }: Props) {
  const { t } = useTranslation();
  const id = entry.id;
  const settings = useListening((s) => s.tracks[id]);
  const revision = useListening((s) => s.revision);
  const large = useListening((s) => s.size);
  const high = useListening((s) => s.highContrast);
  const set = useListening((s) => s.set);
  const enabled = useListening((s) => s.useTextIndex);
  const metadata = useListening((s) => s.metadata[id]);
  const streams = subtitlesFor(metadata?.streams ?? []);
  const { busy, error, run } = useOperation();
  const [adjacent, neighbors] = useState<string[]>([]);
  const [rows, update] = useState<TrackInfo[]>([]);
  const [active, inspect] = useState<CaptionTrack>();
  const [draft, change] = useState<string>();
  const [query, search] = useState('');
  const [page, limit] = useState(30);
  const [hint, notify] = useState('');
  const [ask, confirm] = useState<'remove' | 'clear'>();
  const [loadError, report] = useState(false);
  const local = !!entry.path && !entry.missing;
  const video = entry.kind === 'video';
  const source = settings?.source;
  useEffect(() => {
    let live = true;
    void library
      .list(id)
      .then((list) => {
        if (live) {
          update(list);
          report(false);
        }
      })
      .catch(() => {
        if (live) report(true);
      });
    return () => {
      live = false;
    };
  }, [id, revision]);
  useEffect(() => {
    if (!local) return;
    let live = true;
    void library
      .nearby(id)
      .then((list) => {
        if (live) neighbors(list);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [id, local]);

  const select = (track: CaptionTrack | undefined, apply = true) => {
    inspect(track);
    change(undefined);
    limit(30);
    search('');
    confirm(undefined);
    if (track && apply && video) chooseTrack(id, { source: track.key });
  };
  const save = async (track: CaptionTrack, apply = true) => {
    await library.save(track);
    if (track.indexed) set({ useTextIndex: true });
    select(track, apply);
    refreshTracks();
  };
  const associate = (name?: string) =>
    void run(async () => {
      const doc = name
        ? { path: name, content: await library.open(id, name) }
        : await readText('captions');
      if (!doc) return;
      const label = captionTitle(doc.path);
      const language = langKey(label.split('.').at(-1));
      const cues = parseCaptions(doc.content);
      const duplicate = rows.find(
        (r) => r.label === label && r.count === cues.length
      );
      if (duplicate) {
        const known = await library.get(id, duplicate.key);
        if (makeVtt(known.cues) === makeVtt(cues)) {
          select(known);
          notify(t('listening.alreadyAttached'));
          return;
        }
      }
      await save({
        mediaId: id,
        key: 'manual.' + crypto.randomUUID(),
        label: label || t('listening.captions'),
        language: language || undefined,
        indexed: false,
        cues
      });
      notify(t('listening.trackAdded', { total: cues.length }));
    });
  const extract = (track: number, label: string, language?: string) =>
    void run(async () => {
      const raw = await invoke<string>('video_captions', {
        path: entry.path,
        track
      });
      const cues = parseCaptions(raw);
      await save(
        {
          mediaId: id,
          key: 'copy.' + crypto.randomUUID(),
          label,
          language: langKey(language) || undefined,
          indexed: true,
          cues
        },
        false
      );
      notify(t('listening.indexAdded'));
    });
  const clear = () =>
    void run(async () => {
      if (ask === 'clear') {
        await library.clear();
        set({ useTextIndex: false });
        if (active) inspect({ ...active, indexed: false });
        notify(t('listening.indexCleared'));
      } else if (ask === 'remove' && active) {
        await library.remove(id, active.key);
        if (source === active.key) chooseTrack(id, { source: 'off' });
        select(undefined);
        notify(t('listening.localRemoved'));
      }
      confirm(undefined);
      refreshTracks();
    });
  const words = searchText(query).split(' ').filter(Boolean);
  const hits =
    active?.cues.filter((c) =>
      words.every((t) => searchText(c.text).includes(t))
    ) ?? [];

  return (
    <ToolBody
      busy={busy}
      error={
        readerNotice(error) ||
        (loadError ? t('listening.cannotReadTracks') : '')
      }
    >
      <div className="k-wrap">
        <button className="k-button primary" onClick={() => associate()}>
          <FilePlus />
          {t('listening.attach')}
        </button>
        {video && (
          <button
            className="k-button"
            onClick={() => chooseTrack(id, { source: 'off' })}
          >
            {t('listening.hideCaptions')}
          </button>
        )}
      </div>
      {!!adjacent.length && (
        <section className="tools-box">
          <strong>{t('listening.adjacent')}</strong>
          {adjacent.map((name) => (
            <button
              className="panel-text-action text-start"
              key={name}
              onClick={() => associate(name)}
            >
              {name}
            </button>
          ))}
        </section>
      )}
      {video && (
        <section className="tools-box">
          <div className="tools-twos">
            <label>
              {t('listening.delay')}
              <input
                type="number"
                min={-120}
                max={120}
                step={0.1}
                value={settings?.delay ?? 0}
                onChange={(e) =>
                  chooseTrack(id, {
                    delay: Math.max(-120, Math.min(120, Number(e.target.value)))
                  })
                }
              />
            </label>
            <label>
              {t('listening.size')}
              <select
                value={large}
                onChange={(e) => set({ size: Number(e.target.value) })}
              >
                {[75, 90, 100, 110, 125, 150, 175, 200].map((v) => (
                  <option value={v} key={v}>
                    {v} %
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label>
            <input
              type="checkbox"
              checked={high}
              onChange={(e) => set({ highContrast: e.target.checked })}
            />
            {t('listening.contrast')}
          </label>
          <p className="k-muted">{t('listening.delayHint')}</p>
        </section>
      )}
      {!!streams.length && (
        <section className="tools-box">
          <strong>{t('listening.embedded')}</strong>
          {streams.map((s) => {
            const name = [
              s.label || t('listening.numberedTrack', { number: s.track + 1 }),
              s.language
            ]
              .filter(Boolean)
              .join(' · ');
            const listed = rows.some(
              (r) => r.key.startsWith('copy.') && r.label === name && r.indexed
            );
            return (
              <div className="k-line" key={s.track}>
                <button
                  className="k-choice"
                  aria-pressed={source === embedded(s.track)}
                  onClick={() => chooseTrack(id, { source: embedded(s.track) })}
                >
                  {name}
                </button>
                {listed ? (
                  <span className="k-muted">{t('listening.copyIndexed')}</span>
                ) : (
                  <button
                    className="panel-text-action"
                    onClick={() => extract(s.track, name, s.language)}
                  >
                    {t('listening.indexCopy')}
                  </button>
                )}
              </div>
            );
          })}
        </section>
      )}
      {!!rows.length && (
        <section className="tools-box">
          <strong>
            {t('listening.associatedTracks')} · {rows.length}
          </strong>
          {rows.map((r) => (
            <div className="k-wrap" key={r.key}>
              <button
                className="k-choice"
                aria-pressed={
                  source === r.key || (!video && active?.key === r.key)
                }
                onClick={() =>
                  void run(async () => select(await library.get(id, r.key)))
                }
              >
                {r.label} {r.language && ' · ' + r.language}
              </button>
              <span className="k-muted">
                {t('listening.passages', { total: r.count })}
                {r.indexed ? ' · ' + t('listening.indexed') : ''}
              </span>
            </div>
          ))}
        </section>
      )}
      {hint && (
        <p role="status" className="k-muted">
          {hint}
        </p>
      )}
      {active && (
        <section className="tools-box">
          <strong>{active.label}</strong>
          {draft === undefined ? (
            <>
              <div className="k-wrap">
                <button
                  className="k-button"
                  onClick={() =>
                    void run(async () => {
                      await save(
                        { ...active, indexed: !active.indexed },
                        false
                      );
                      notify(
                        active.indexed
                          ? t('listening.trackUnindexed')
                          : t('listening.trackSearchable')
                      );
                    })
                  }
                >
                  <Search />
                  {active.indexed
                    ? t('listening.unindex')
                    : t('listening.index')}
                </button>
                <button
                  className="k-button"
                  onClick={() => change(makeVtt(active.cues))}
                >
                  {t('listening.correct')}
                </button>
                <button
                  className="k-button"
                  onClick={() =>
                    void run(() =>
                      saveText(
                        'transcript',
                        'Kava-piste.vtt',
                        makeVtt(active.cues)
                      )
                    )
                  }
                >
                  <FileDown />
                  VTT
                </button>
                <button
                  className="k-button"
                  onClick={() =>
                    void run(() =>
                      saveText(
                        'transcript',
                        'Kava-piste.txt',
                        active.cues
                          .map((c) => clockLabel(c.start) + '  ' + c.text)
                          .join('\n')
                      )
                    )
                  }
                >
                  <FileDown />
                  {t('listening.text')}
                </button>
                <button className="k-button" onClick={() => confirm('remove')}>
                  <Trash2 />
                  {t('listening.deleteThis')}
                </button>
              </div>
              {ask === 'remove' && (
                <ConfirmChoice
                  question={t('listening.deleteQuestion')}
                  action={t('listening.deleteTrack')}
                  accept={clear}
                  cancel={() => confirm(undefined)}
                />
              )}
              <input
                type="search"
                placeholder={t('listening.findWord')}
                aria-label={t('listening.findTrack')}
                value={query}
                onChange={(e) => {
                  search(e.target.value);
                  limit(30);
                }}
              />
              <p className="k-muted">
                {t('listening.passages', { total: hits.length })}
              </p>
              <ol className="max-h-72 overflow-auto">
                {hits.slice(0, page).map((c, i) => (
                  <li key={i}>
                    <button
                      onClick={() =>
                        jump(entry, captionTime(c.start, settings?.delay), true)
                      }
                    >
                      <time>
                        {clockLabel(captionTime(c.start, settings?.delay))}
                      </time>
                      <span className="listen-text">{c.text}</span>
                    </button>
                  </li>
                ))}
              </ol>
              {hits.length > page && (
                <button
                  className="panel-text-action"
                  onClick={() => limit(page + 50)}
                >
                  {t('listening.morePassages')}
                </button>
              )}
            </>
          ) : (
            <>
              <label>
                {t('listening.vttText')}
                <textarea
                  dir="auto"
                  className="transcript-text"
                  value={draft}
                  onChange={(e) => change(e.target.value)}
                />
              </label>
              <div className="k-wrap">
                <button
                  className="k-button primary"
                  onClick={() =>
                    void run(async () => {
                      const cues = parseCaptions(draft);
                      if (cues.length !== active.cues.length)
                        throw new Error(t('listening.keepTimes'));
                      await save({ ...active, cues }, false);
                      notify(t('listening.corrected'));
                    })
                  }
                >
                  {t('listening.saveCorrections')}
                </button>
                <button className="k-button" onClick={() => change(undefined)}>
                  {t('listening.cancel')}
                </button>
              </div>
            </>
          )}
        </section>
      )}
      <section className="tools-box">
        <strong>{t('listening.librarySearch')}</strong>
        <label>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => set({ useTextIndex: e.target.checked })}
          />
          {t('listening.searchIndexed')}
        </label>
        <p className="k-muted">{t('listening.indexHint')}</p>
        <button
          className="k-button self-start"
          onClick={() => confirm('clear')}
        >
          {t('listening.clearAllCaptions')}
        </button>
        {ask === 'clear' && (
          <ConfirmChoice
            question={t('listening.confirmIndex')}
            action={t('listening.clearIndex')}
            accept={clear}
            cancel={() => confirm(undefined)}
          />
        )}
      </section>
      <Languages entry={entry} />
    </ToolBody>
  );
}
