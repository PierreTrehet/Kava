import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { transferText } from '@/lib/intakeText';
import { Rss, RefreshCw, BookmarkPlus, Trash2, Check } from 'lucide-react';
import { toast } from 'sonner';
import { invokeCommand } from '@/lib/invokeCommand';
import { storeLink, findCopy, type Link } from '@/lib/onlineMedia';
import {
  mergeSource,
  episodeAttachment,
  autoCandidates,
  safeEpisode,
  removeFromInbox,
  parseSyndication,
  type Subscription,
  type Episode
} from '@/lib/subscriptions';
import { useLibraryStore } from '@/store/libraryStore';
import { useQueueStore } from '@/store/queueStore';
import { formatDuration } from '@/lib/mediaFormat';
import { ToolBody, ConfirmChoice, useOperation } from '../Library/LibraryTools';
import { analyzeMedia } from './ipc';
import { blockedEntry } from '@/lib/collections';
import DownloadDialog from './DownloadDialog';

const storage = 'kava.inbox.v1';
const period = 6 * 3600_000;
function readSaved(): Subscription[] {
  try {
    const values = JSON.parse(localStorage.getItem(storage) || '[]');
    if (Array.isArray(values))
      return values.filter(
        (s) =>
          typeof s?.url === 'string' &&
          !!safeEpisode({ url: s.url, title: '' }) &&
          (s.kind === 'audio' || s.kind === 'video') &&
          (s.mode === 'rss' || s.mode === 'channel') &&
          typeof s.label === 'string' &&
          Array.isArray(s.episodes) &&
          Array.isArray(s.dismissed)
      );
  } catch {
    /* A failed import never starts a network request. */
  }
  return [];
}
const linkFor = (s: Subscription, ep: Episode): Link => ({
  url: ep.url,
  title: ep.title,
  uploader: ep.creator || s.label,
  kind: s.kind,
  durationSec: ep.seconds
});
async function fetchSubscription(s: Subscription) {
  await invokeCommand<void>(
    'intake_validate_endpoint',
    { url: s.url },
    () => undefined
  );
  if (s.mode === 'rss') {
    const xml = await invokeCommand<string>(
      'intake_feed',
      { url: s.url },
      async () => {
        const response = await fetch(s.url, {
          credentials: 'omit',
          redirect: 'error'
        });
        if (!response.ok) throw new Error(transferText('feedAccess'));
        return response.text();
      }
    );
    return parseSyndication(xml, s.url);
  }
  const data = await analyzeMedia(s.url);
  if (!data.playlist) throw new Error(transferText('useChannel'));
  return {
    label: data.playlist.title,
    entries: data.playlist.entries
      .filter((e) => !blockedEntry(e) && e.url !== s.url)
      .map((e) => ({
        url: e.url,
        title: e.title,
        guid: e.videoId,
        creator: e.uploader,
        seconds: e.duration
      }))
  };
}

export function Subscriptions({
  initial,
  analyze
}: {
  initial: string;
  analyze: (url: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const [raw, setRaw] = useState('');
  const [mode, setMode] = useState<Subscription['mode']>('rss');
  const [kind, setKind] = useState<Subscription['kind']>('audio');
  const [sources, setSources] = useState(readSaved);
  const [active, setActive] = useState('');
  const [remove, setRemove] = useState(false);
  const [limit, setLimit] = useState(25);
  const source = sources.find((i) => i.url === active) ?? sources[0];
  const { busy, error, run, clearError } = useOperation();
  const processing = useRef(new Set<string>());
  const write = (s: Subscription, drop = false) => {
    const data = readSaved().filter((x) => x.url !== s.url);
    if (!drop) data.unshift(s);
    try {
      localStorage.setItem(storage, JSON.stringify(data));
    } catch {
      throw new Error(t('intake.storageFull'));
    }
    setSources(data);
  };
  const update = async (s: Subscription, adding = false) => {
    if (processing.current.has(s.url)) return;
    processing.current.add(s.url);
    try {
      const result = await fetchSubscription(s);
      if (!result.entries.length) throw new Error(t('intake.noEpisodes'));
      const now = Date.now();
      const base = readSaved().find((x) => x.url === s.url);
      if (!adding && !base) return;
      const fresh = mergeSource(
        { ...(base ?? s), label: result.label || s.label },
        result.entries,
        now
      );
      if (!fresh.episodes.length && !fresh.dismissed.length)
        throw new Error(t('intake.noPermanent'));
      write(fresh);
      if (adding || !fresh.cap) return;
      const present = [
        ...useLibraryStore
          .getState()
          .items.filter((m) => m.kind === s.kind)
          .map((m) => m.webpageUrl || ''),
        ...useQueueStore.getState().jobs.map((j) => j.url)
      ];
      for (const ep of autoCandidates(fresh, present, now)) {
        const saved = readSaved().find((v) => v.url === s.url);
        if (!saved?.cap) break;
        try {
          await invokeCommand<void>(
            'intake_validate_endpoint',
            { url: ep.url },
            () => undefined
          );
          const job = await useQueueStore.getState().enqueue({
            url: ep.url,
            target: s.kind,
            ...(s.kind === 'audio'
              ? { audioFmt: 'mp3' as const, formatId: 'bestaudio/best' }
              : { videoFmt: 'mp4' as const, formatId: 'bv*+ba/b' }),
            meta: {
              title: ep.title,
              uploader: ep.creator,
              durationSec: ep.seconds
            }
          });
          if (job)
            write({
              ...saved,
              episodes: saved.episodes.map((e) =>
                e.key === ep.key ? { ...e, queued: true } : e
              )
            });
        } catch {
          throw new Error(t('intake.analyzeEpisode'));
        }
      }
    } catch (e) {
      const prev = readSaved().find((x) => x.url === s.url);
      if (prev)
        write({ ...prev, failed: true, retryAt: Date.now() + 3600_000 });
      throw e;
    } finally {
      processing.current.delete(s.url);
    }
  };
  const background = useRef(update);
  useEffect(() => {
    background.current = update;
  });
  useEffect(() => {
    let running = false;
    const sync = async () => {
      if (running || processing.current.size) return;
      running = true;
      try {
        for (const s of readSaved()) {
          if (
            !s.automatic ||
            Date.now() < (s.retryAt ?? (s.updated ?? 0) + period)
          )
            continue;
          await background.current(s).catch(() => {});
        }
      } finally {
        running = false;
      }
    };
    const first = window.setTimeout(() => void sync(), 30000);
    const timer = window.setInterval(() => void sync(), 15 * 60_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, []);
  const subscribe = async () => {
    const input = safeEpisode({ url: raw.trim(), title: '' });
    if (!input) throw new Error(t('intake.public'));
    const url = input.url;
    if (sources.some((s) => s.url === url)) {
      setActive(url);
      setRaw('');
      return;
    }
    if (sources.length >= 50) throw new Error(t('intake.maxFeeds'));
    await update(
      {
        url,
        label: new URL(url).hostname,
        mode,
        kind,
        cap: 0,
        automatic: false,
        episodes: [],
        dismissed: []
      },
      true
    );
    setActive(url);
    setRaw('');
  };
  return (
    <>
      <button
        type="button"
        className="k-button quiet"
        aria-label={t('intake.subscriptions')}
        title={t('intake.subscriptions')}
        onClick={() => {
          setRaw(initial);
          setOpen(true);
          setRemove(false);
          clearError();
        }}
      >
        <Rss aria-hidden />
        <span>{t('intake.subscriptions')}</span>
      </button>
      {open && (
        <DownloadDialog
          icon={Rss}
          title={t('intake.subscriptions')}
          compact
          busy={busy}
          description={t('intake.subsHint')}
          onClose={() => setOpen(false)}
        >
          <ToolBody error={error} busy={busy}>
            <form
              className="tools-box"
              onSubmit={(e) => {
                e.preventDefault();
                void run(subscribe);
              }}
            >
              <label>
                {t('intake.feedUrl')}
                <input
                  required
                  type="url"
                  placeholder="https://…"
                  dir="ltr"
                  value={raw}
                  onChange={(e) => setRaw(e.target.value)}
                />
              </label>
              <div className="k-wrap">
                <select
                  value={mode}
                  aria-label={t('intake.feedType')}
                  onChange={(e) =>
                    setMode(e.target.value as Subscription['mode'])
                  }
                >
                  <option value="rss">{t('intake.rss')}</option>
                  <option value="channel">{t('intake.channel')}</option>
                </select>
                <select
                  value={kind}
                  aria-label={t('intake.mediaKind')}
                  onChange={(e) =>
                    setKind(e.target.value as Subscription['kind'])
                  }
                >
                  <option value="audio">{t('common.labels.audio')}</option>
                  <option value="video">{t('common.labels.video')}</option>
                </select>
                <button
                  type="submit"
                  className="k-button primary ms-auto"
                  disabled={!raw.trim()}
                >
                  {t('intake.follow')}
                </button>
              </div>
            </form>
            {source && (
              <>
                <div className="k-wrap">
                  <select
                    className="min-w-0 flex-1"
                    aria-label={t('intake.myFeeds')}
                    value={source.url}
                    onChange={(e) => {
                      setActive(e.target.value);
                      setLimit(25);
                      setRemove(false);
                      clearError();
                    }}
                  >
                    {sources.map((s) => (
                      <option key={s.url} value={s.url}>
                        {s.label} · {s.episodes.length}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="k-button"
                    onClick={() =>
                      void run(() => update(source), t('intake.updated'))
                    }
                  >
                    <RefreshCw aria-hidden />
                    {t('intake.refresh')}
                  </button>
                </div>
                <p className="k-muted">
                  {t('common.labels.' + source.kind)} ·{' '}
                  {source.updated
                    ? new Date(source.updated).toLocaleString(i18n.language)
                    : t('intake.never')}{' '}
                  ·{' '}
                  {source.failed ? (
                    t('intake.partial')
                  ) : (
                    <bdi>{new URL(source.url).hostname}</bdi>
                  )}
                </p>
                <details className="tools-box">
                  <summary>
                    {t('intake.frequency')} ·{' '}
                    {source.cap || t('intake.manualRefresh')}
                  </summary>
                  <div className="tools-body">
                    <label>
                      <input
                        type="checkbox"
                        checked={!!source.automatic}
                        onChange={(e) =>
                          void run(() =>
                            write({ ...source, automatic: e.target.checked })
                          )
                        }
                      />
                      {t('intake.checkOften')}
                    </label>
                    <label>
                      {t('intake.newEpisodes')}
                      <select
                        aria-label={t('intake.newEpisodes')}
                        value={source.cap}
                        onChange={(e) =>
                          void run(() =>
                            write({ ...source, cap: Number(e.target.value) })
                          )
                        }
                      >
                        <option value="0">{t('intake.noneAuto')}</option>
                        {[1, 2, 3, 4, 5].map((n) => (
                          <option key={n} value={n}>
                            {t('intake.maxEpisodes', {
                              n,
                              format: source.kind === 'audio' ? 'MP3' : 'MP4'
                            })}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      className="k-button danger self-start"
                      onClick={() => setRemove(true)}
                    >
                      <Trash2 aria-hidden />
                      {t('intake.unfollow')}
                    </button>
                  </div>
                </details>
                {remove && (
                  <ConfirmChoice
                    question={t('intake.confirmUnfollow')}
                    action={t('intake.removeSub')}
                    accept={() =>
                      void run(() => {
                        write(source, true);
                        setRemove(false);
                      })
                    }
                    cancel={() => setRemove(false)}
                  />
                )}
                <div className="tools-list">
                  {source.episodes.slice(0, limit).map((ep) => {
                    const title =
                      ep.title === 'Sans titre'
                        ? t('common.labels.untitled')
                        : ep.title;
                    return (
                      <div className="k-line" key={ep.key}>
                        <div className="min-w-0 flex-1">
                          <strong dir="auto">{title}</strong>
                          <p className="k-muted">
                            <bdi>{ep.creator}</bdi> ·{' '}
                            {formatDuration(ep.seconds)}{' '}
                            {ep.queued ? ' · ' + t('intake.sent') : ''}
                          </p>
                        </div>
                        <div className="k-wrap">
                          <button
                            className="k-button"
                            aria-label={
                              t('downloads.hero.analyze') + ' · ' + title
                            }
                            onClick={() => {
                              setOpen(false);
                              analyze(ep.url);
                            }}
                          >
                            {t('downloads.hero.analyze')}
                          </button>
                          <button
                            className="k-icon"
                            title={t('intake.keepLink')}
                            aria-label={t('intake.keepLink') + ' · ' + title}
                            onClick={() =>
                              void run(async () => {
                                const link = linkFor(source, ep);
                                await storeLink(
                                  link,
                                  undefined,
                                  episodeAttachment(findCopy(link))
                                );
                                toast.success(t('intake.linkSaved'));
                              })
                            }
                          >
                            <BookmarkPlus />
                          </button>
                          <button
                            className="k-icon"
                            aria-label={t('intake.dismiss') + ' · ' + title}
                            title={t('intake.dismiss')}
                            onClick={() =>
                              void run(() =>
                                write(removeFromInbox(source, ep.key))
                              )
                            }
                          >
                            <Check />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
                {!source.episodes.length && (
                  <p role="status">{t('intake.empty')}</p>
                )}
                {limit < source.episodes.length && (
                  <button
                    className="k-button"
                    onClick={() => setLimit((n) => n + 50)}
                  >
                    {t('manager.showMore')}
                  </button>
                )}
              </>
            )}
          </ToolBody>
        </DownloadDialog>
      )}
    </>
  );
}
