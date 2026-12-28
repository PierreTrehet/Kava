import { useTranslation } from 'react-i18next';
import { useDesk } from '@/store/deskStore';
import { usePlaybackPositions } from '@/store/playbackPositions';
import { useEffect, useMemo, useState } from 'react';
import {
  BookmarkPlus,
  Check,
  Clipboard,
  Download,
  FilePenLine,
  Image,
  ListPlus,
  Play,
  RefreshCw,
  RotateCcw,
  Smartphone,
  Trash2
} from 'lucide-react';
import { open as openFile } from '@tauri-apps/plugin-dialog';
import { MediaArtwork } from '@/components/media/MediaArtwork';
import { toast } from 'sonner';
import DownloadDialog from '../Downloads/DownloadDialog';
import { repairChoices, supportsLinkType } from '@/lib/linkChoices';
import { analyzeMedia } from '../Downloads/ipc';
import { canPlay, isRemote, stablePage } from '@/lib/hybrid';
import { editDetails, compareVersion, type EditFields } from '@/lib/curation';
import { formatDuration, searchText } from '@/lib/mediaFormat';
import { releaseAudio } from '@/lib/audioPlayback';
import { invokeCommand } from '@/lib/invokeCommand';
import {
  keepOffline,
  replaceSource,
  dropOfflineCopy,
  forgetLink,
  candidate,
  storeLink,
  entryLink,
  type Link
} from '@/lib/onlineMedia';
import { useLibraryStore, type LibraryEntry } from '@/store/libraryStore';
import { usePlaylistStore } from '@/store/playlistStore';
import { useFavoriteStore } from '@/store/favoriteStore';
import { useQueueStore } from '@/store/queueStore';
import { startMedia, useVideoStore } from '@/store/videoStore';
import {
  useOrganizer,
  origin,
  inspect,
  relink,
  type Inspection,
  type Origin
} from '@/store/organizerStore';
import { openNearby } from '@/components/nearby/open';
import {
  ConfirmChoice,
  TitleCard,
  ToolBody,
  ToolTabs,
  useOperation
} from './LibraryTools';

type Tab = 'Fiche' | 'Corriger' | 'Playlists' | 'Versions' | 'Relier';
type Check = { question: string; action: string; work: () => Promise<void> };

import { ListeningButton } from '@/components/player/ListeningPanel';

import { RemoveMediaDialog } from './RemoveMediaDialog';

export function ManageTitles({
  ids,
  close,
  initial
}: {
  ids: string[];
  close: () => void;
  initial?: Tab;
}) {
  const [removal, remove] = useState<LibraryEntry[]>([]);
  const { t, i18n } = useTranslation();
  const hidden = useDesk((s) => s.hidden.includes(ids[0]));
  const done = useDesk((s) => s.done.includes(ids[0]));
  const started = usePlaybackPositions((s) =>
    s.records.some((r) => r.id === ids[0])
  );
  const mark = useDesk((s) => s.mark);
  const all = useLibraryStore((s) => s.items);
  const entries = useMemo(() => {
    const index = new Map(all.map((e) => [e.id, e]));
    return ids.map((id) => index.get(id)).filter((v): v is LibraryEntry => !!v);
  }, [all, ids]);
  const single = entries.length === 1;
  const item = entries[0];
  const lists = usePlaylistStore((s) => s.playlists);
  const selected = useMemo(() => new Set(ids), [ids]);
  const memberships = useMemo(
    () =>
      lists.map((list) => ({
        ...list,
        count: list.itemIds.reduce((n, id) => n + Number(selected.has(id)), 0)
      })),
    [selected, lists]
  );
  const catalog = useOrganizer();
  const { busy, error, run, clearError } = useOperation();
  const [tab, setTab] = useState<Tab>(
    initial ?? (ids.length === 1 ? 'Fiche' : 'Corriger')
  );
  const [record, setRecord] = useState<Origin>();
  const [reports, setReports] = useState<Record<string, Inspection>>({});
  const [check, setCheck] = useState<Check>();
  const [fields, setFields] = useState<EditFields>({});
  const [addTags, setAddTags] = useState(true);
  const [viewChanges, setViewChanges] = useState(false);
  const [states, setStates] = useState<Record<string, boolean>>({});
  const [name, setName] = useState('');
  const [search, setSearch] = useState('');
  const [url, setUrl] = useState('');
  const [results, setResults] = useState<Link[]>();
  const [otherId, setOtherId] = useState('');
  useEffect(() => {
    void useOrganizer
      .getState()
      .refresh()
      .catch(() => toast.error(t('desk.editsFailed')));
  }, [t]);
  useEffect(() => {
    if (!item || !single) return;
    let active = true;
    setRecord(undefined);
    void origin(item)
      .then((v) => {
        if (active) setRecord(v);
      })
      .catch(() => {
        if (active) setRecord(undefined);
      });
    if (item.path && !item.missing) {
      void useOrganizer
        .getState()
        .loadTags([item.id])
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [item, single]);
  const similar = useMemo(() => {
    if (!item || !(tab === 'Versions' || tab === 'Relier')) return [];
    const q = searchText(search);
    const rows = all.flatMap((e) => {
      if (
        e.id === item.id ||
        (tab === 'Relier' && (!e.path || e.missing || e.kind !== item.kind))
      )
        return [];
      const relation = compareVersion(item, e);
      const sameSize = !!e.sizeBytes && e.sizeBytes === item.sizeBytes;
      if (q && !searchText([e.title, e.uploader, e.path].join(' ')).includes(q))
        return [];
      if (!q && !relation && !sameSize && ids.length === 1 && tab !== 'Relier')
        return [];
      if (!q && !relation && !sameSize && ids.length > 1 && !selected.has(e.id))
        return [];
      const score =
        (selected.has(e.id) ? 12 : 0) +
        (relation === 'source' ? 6 : 0) +
        (sameSize ? 3 : 0) +
        (relation === 'title' ? 2 : 0);
      return [{ item: e, score }];
    });
    return rows.sort((a, b) => b.score - a.score).map((r) => r.item);
  }, [item, all, search, tab, ids, selected]);
  if (!item)
    return (
      <DownloadDialog
        title={t('desk.unavailable')}
        description={t('desk.refreshHelp')}
        compact
        onClose={close}
      >
        <button className="k-button" onClick={close}>
          {t('common.actions.close')}
        </button>
      </DownloadDialog>
    );
  const details = catalog.details[item.id] || {};
  const file = catalog.originals[item.id];
  const source = stablePage(item.webpageUrl);
  const linkOnly = isRemote(item);
  const copy = !!item.path && !item.missing;
  const other = similar.find((v) => v.id === otherId) ?? similar[0];
  const currentLists = memberships.filter((i) => i.count);
  const tabs: Tab[] = single
    ? ['Fiche', 'Corriger', 'Playlists', item.missing ? 'Relier' : 'Versions']
    : ['Corriger', 'Playlists', 'Versions'];
  const notice = (message: string) => toast.success(message);
  const go = (value: Tab) => {
    setSearch('');
    setTab(value);
    setCheck(undefined);
    clearError();
  };
  const play = (e: LibraryEntry) => {
    close();
    void startMedia(e, [e.id]);
  };
  const submit = async (reset = false) => {
    await catalog.apply(
      entries.map((e) => [
        e.id,
        editDetails(
          catalog.details[e.id],
          reset ? {} : fields,
          addTags && !single,
          reset
        )
      ])
    );
    setFields({});
    setViewChanges(false);
    notice(t('desk.changesSaved'));
  };
  const provenance = async () => {
    const target = stablePage(url || source);
    if (!target) throw new Error(t('desk.stable'));
    setResults(undefined);
    const data = await analyzeMedia(target);
    if (data.kind === 'playlist') {
      const links = repairChoices(target, data, item.kind);
      if (!links?.length) throw new Error(t('desk.noStream'));
      setResults(links);
    } else {
      if (!supportsLinkType(data.formats, item.kind))
        throw new Error(t('desk.incompatible'));
      setResults([candidate(data, item.kind, target)]);
    }
  };
  const applySource = async (result: Link) => {
    if (item.savedLink)
      await replaceSource(item.id, result.url, result.videoId, result.part);
    else
      await storeLink(
        {
          ...entryLink(item),
          url: result.url,
          videoId: result.videoId,
          part: result.part
        },
        undefined,
        item.id
      );
    setResults(undefined);
    setUrl('');
    notice(t('desk.sourceSaved'));
  };
  const field = (
    key: keyof EditFields,
    label: string,
    placeholder?: string
  ) => {
    const raw = details[key];
    const value =
      fields[key] ??
      (single ? (Array.isArray(raw) ? raw.join(', ') : String(raw ?? '')) : '');
    const props = {
      value,
      placeholder: single ? placeholder : t('desk.unchanged'),
      onChange: (e: { target: { value: string } }) => {
        setFields({ ...fields, [key]: e.target.value });
        setViewChanges(false);
      }
    };
    return (
      <label>
        {label}
        {key === 'notes' ? (
          <textarea {...props} maxLength={100000} />
        ) : key === 'disc' || key === 'track' ? (
          <input {...props} type="number" min={1} max={99999} />
        ) : (
          <input
            {...props}
            maxLength={
              key === 'tags' || key === 'contributors'
                ? 2048
                : key === 'title'
                  ? 512
                  : 256
            }
          />
        )}
      </label>
    );
  };
  const classification = async () => {
    const playlist = usePlaylistStore.getState();
    await playlist.edit({
      action: 'classify',
      targets: states,
      create: name.trim() || undefined,
      ids
    });
    setStates({});
    setName('');
    notice(t('desk.listsUpdated'));
  };
  const comparison = async () => {
    if (!other) return;
    const results: Record<string, Inspection> = {};
    for (const e of [item, other]) {
      if (e.path && !e.missing)
        results[e.id] = await inspect(
          e,
          item.sizeBytes === other.sizeBytes && !!item.path && !item.missing
        );
    }
    setReports({ ...reports, ...results });
  };
  const offerMerge = (retain: LibraryEntry, discard: LibraryEntry) =>
    setCheck({
      question: t('desk.combineLists', { title: retain.title }),
      action: t('desk.copyLists'),
      work: async () => {
        const targets = Object.fromEntries(
          lists
            .filter(
              (list) =>
                list.itemIds.includes(discard.id) &&
                !list.itemIds.includes(retain.id)
            )
            .map((list) => [list.id, true])
        );
        if (Object.keys(targets).length)
          await usePlaylistStore
            .getState()
            .edit({ action: 'classify', targets, ids: [retain.id] });
        if (useFavoriteStore.getState().ids.has(discard.id))
          await useFavoriteStore.getState().toggle(retain.id, true);
        notice(t('desk.bothKept'));
      }
    });
  const strength =
    other &&
    compareVersion(
      item,
      other,
      reports[item.id]?.hash,
      reports[other.id]?.hash
    );
  const art = fields.artwork || details.artwork || item.artworkPath;
  return (
    <DownloadDialog
      compact
      busy={busy}
      title={
        single ? t('desk.manageOne') : entries.length + ' ' + t('desk.selected')
      }
      icon={FilePenLine}
      description={single ? item.title : t('desk.onlySelected')}
      onClose={close}
    >
      <ToolBody busy={busy} error={error}>
        <ToolTabs options={tabs} active={tab} onChange={go} />
        {tab === 'Fiche' && (
          <>
            <TitleCard item={item}>
              <div className="k-wrap mt-2">
                {canPlay(item) && (
                  <button
                    type="button"
                    className="k-button primary"
                    onClick={() => play(item)}
                  >
                    <Play />
                    {t('library.actions.play')}
                  </button>
                )}
                <ListeningButton entry={item} label />
                {linkOnly && !item.missing && (
                  <button
                    className="k-button"
                    onClick={() =>
                      void run(() => keepOffline(item), t('desk.queued'))
                    }
                  >
                    <Download />
                    {t('desk.keep')}
                  </button>
                )}
                {item.missing && (
                  <button className="k-button" onClick={() => go('Relier')}>
                    {t('desk.relink')}
                  </button>
                )}
                <button
                  className="k-button"
                  onClick={() => {
                    close();
                    openNearby({ ids });
                  }}
                >
                  <Smartphone />
                  {t('desk.sendPhone')}
                </button>
              </div>
            </TitleCard>
            <div className="tools-box">
              <strong>
                {done
                  ? t('downloads.queue.status.completed')
                  : started
                    ? t('manager.active')
                    : t('desk.discover')}
              </strong>
              <div className="k-wrap">
                {!done && (
                  <button
                    type="button"
                    className="k-button"
                    onClick={() => mark(item.id, 'done')}
                  >
                    {t('desk.markDone')}
                  </button>
                )}
                {(done || started) && (
                  <button
                    type="button"
                    className="k-button"
                    onClick={() => mark(item.id, 'reset')}
                  >
                    {t('desk.startOver')}
                  </button>
                )}
                <button
                  type="button"
                  className="k-button"
                  onClick={() => mark(item.id, hidden ? 'show' : 'hide')}
                >
                  {hidden ? t('desk.showResume') : t('desk.hideResume')}
                </button>
              </div>
            </div>
            <dl className="tools-record">
              <dt>{t('desk.addedOn')}</dt>
              <dd>{new Date(item.createdAt).toLocaleString(i18n.language)}</dd>
              <dt>{t('desk.origin')}</dt>
              <dd>
                {source ? (
                  <div className="k-wrap">
                    <span>{source}</span>
                    <button
                      className="k-icon"
                      title={t('manager.copyLink')}
                      aria-label={t('manager.copyLink')}
                      onClick={() =>
                        void run(
                          () => navigator.clipboard.writeText(source),
                          t('desk.copied')
                        )
                      }
                    >
                      <Clipboard />
                    </button>
                  </div>
                ) : (
                  t('library.sources.local')
                )}
              </dd>
              {record?.uploader && (
                <>
                  <dt>{t('desk.accountOrigin')}</dt>
                  <dd>{record.uploader}</dd>
                </>
              )}
              {(details.album || file?.album) && (
                <>
                  <dt>{t('directory.labels.album')}</dt>
                  <dd>
                    {[
                      details.album || file?.album,
                      details.disc || file?.disc,
                      details.track || file?.track
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </dd>
                </>
              )}
              {details.contributors?.length ? (
                <>
                  <dt>{t('desk.appearsOn')}</dt>
                  <dd>{details.contributors.join(' · ')}</dd>
                </>
              ) : null}
              {item.path && (
                <>
                  <dt>{t('desk.file')}</dt>
                  <dd>{item.path}</dd>
                </>
              )}
              <dt>{t('desk.track')}</dt>
              <dd>
                {[
                  item.part ? '#' + item.part : '',
                  record?.format,
                  reports[item.id]?.format
                ]
                  .filter(Boolean)
                  .join(' · ') || t('desk.toCheck')}{' '}
                {copy && !reports[item.id] && (
                  <button
                    className="panel-text-action"
                    onClick={() =>
                      void run(async () =>
                        setReports({
                          ...reports,
                          [item.id]: await inspect(item)
                        })
                      )
                    }
                  >
                    {t('desk.properties')}
                  </button>
                )}
              </dd>
              {record?.input && (
                <>
                  <dt>{t('desk.from')}</dt>
                  <dd>{record.input}</dd>
                </>
              )}
              {!!record?.outputs.length && (
                <>
                  <dt>{t('manager.conversions')}</dt>
                  <dd>{record.outputs.join(' · ')}</dd>
                </>
              )}
              <dt>{t('downloads.playlistManager.title')}</dt>
              <dd>
                {currentLists.map((l) => l.name).join(' · ') || t('desk.none')}
              </dd>
              {!!details.tags?.length && (
                <>
                  <dt>{t('desk.tags')}</dt>
                  <dd>{details.tags.join(' · ')}</dd>
                </>
              )}
              {details.notes && (
                <>
                  <dt>{t('desk.notes')}</dt>
                  <dd className="whitespace-pre-wrap">{details.notes}</dd>
                </>
              )}
            </dl>
            <section className="tools-box">
              <strong>
                {item.savedLink ? t('desk.repairLink') : t('desk.linkPage')}
              </strong>
              <div className="k-wrap">
                <input
                  className="flex-1"
                  aria-label={t('desk.newUrl')}
                  placeholder={source || 'https://…'}
                  dir="ltr"
                  value={url}
                  onChange={(e) => {
                    setUrl(e.target.value);
                    setResults(undefined);
                  }}
                />
                <button
                  className="k-button"
                  disabled={!url && !source}
                  onClick={() => void run(provenance)}
                >
                  <RefreshCw />
                  {t('downloads.hero.analyze')}
                </button>
              </div>
              {results && (
                <div className="tools-list">
                  {results.map((result, i) => (
                    <div className="k-line" key={i}>
                      <div>
                        <strong>{result.title}</strong>
                        <p>
                          {result.uploader} ·{' '}
                          {formatDuration(result.durationSec)}{' '}
                          {result.part ? ' · #' + result.part : ''}
                        </p>
                        <small>{result.url}</small>
                      </div>
                      <button
                        className="k-button"
                        onClick={() => void run(() => applySource(result))}
                      >
                        <BookmarkPlus />
                        {item.savedLink
                          ? t('desk.replace')
                          : t('desk.keepLink')}
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {copy && (
                <div className="k-wrap">
                  {item.savedLink && record?.imported && (
                    <p className="k-muted">{t('desk.importedOriginal')}</p>
                  )}
                  {item.savedLink && record?.imported === false && (
                    <button
                      className="k-button"
                      onClick={() =>
                        setCheck({
                          question: t('desk.removeCopyPrompt'),
                          action: t('desk.removeCopy'),
                          work: async () => {
                            if (
                              useVideoStore.getState().current?.id === item.id
                            )
                              useVideoStore.getState().close();
                            await releaseAudio(new Set([item.id]));
                            await dropOfflineCopy(item);
                            await useQueueStore.getState().refresh();
                            notice(t('desk.stillLinked'));
                          }
                        })
                      }
                    >
                      {t('desk.removeCopy')}
                    </button>
                  )}
                  {source && (
                    <button
                      className="k-button"
                      onClick={() =>
                        setCheck({
                          question: t('desk.forgetLinkPrompt'),
                          action: t('desk.forgetLink'),
                          work: async () => {
                            await forgetLink(item.id);
                            await useQueueStore.getState().refresh();
                            setResults(undefined);
                            setUrl('');
                          }
                        })
                      }
                    >
                      {t('desk.forgetLink')}
                    </button>
                  )}
                </div>
              )}
            </section>
            <button
              className="k-button danger self-start"
              onClick={() => remove([item])}
            >
              <Trash2 />
              {copy ? t('desk.deleteBoth') : t('desk.removeOne')}
            </button>
          </>
        )}

        {tab === 'Corriger' && (
          <>
            <p>{t('desk.editsHelp')}</p>
            <div className="tools-grid">
              {field('title', t('manager.title'), record?.title || item.title)}
              {field(
                'artist',
                t('manager.artist'),
                file?.artist || record?.uploader || item.uploader
              )}
              {field('album', t('directory.labels.album'), file?.album)}
              <div className="tools-twos">
                {field('disc', t('desk.disc'), String(file?.disc || ''))}
                {field('track', t('desk.track'), String(file?.track || ''))}
              </div>
              {field('contributors', t('desk.appearsOn'), t('desk.commas'))}
              {field('tags', t('desk.tags'), t('desk.tagSamples'))}
            </div>
            {!single && (
              <label>
                <input
                  type="checkbox"
                  checked={addTags}
                  onChange={(e) => {
                    setAddTags(e.target.checked);
                    setViewChanges(false);
                  }}
                />
                {t('desk.keepTags')}
              </label>
            )}
            {field('notes', t('desk.notes'))}
            <div className="k-wrap">
              <div className="tools-art">
                <MediaArtwork
                  title={item.title}
                  source={art}
                  mediaPath={item.path}
                  kind={item.kind}
                />
              </div>
              <button
                type="button"
                className="k-button"
                onClick={() =>
                  void run(async () => {
                    const path = await openFile({
                      multiple: false,
                      filters: [
                        {
                          name: t('desk.artwork'),
                          extensions: ['jpg', 'jpeg', 'png', 'webp']
                        }
                      ]
                    });
                    if (typeof path === 'string') {
                      const artwork = await invokeCommand<string>(
                        'organizer_artwork',
                        { path }
                      );
                      setFields({ ...fields, artwork });
                      setViewChanges(false);
                    }
                  })
                }
              >
                <Image />
                {t('desk.chooseArt')}
              </button>
              {(fields.artwork || details.artwork) && (
                <button
                  className="panel-text-action"
                  onClick={() => {
                    setFields({ ...fields, artwork: '' });
                    setViewChanges(false);
                  }}
                >
                  {t('desk.originalCover')}
                </button>
              )}
            </div>
            {viewChanges && (
              <div className="tools-box">
                <strong>
                  {t('desk.preview')} {entries.length}
                </strong>
                <div className="tools-list">
                  {entries.map((e) => {
                    const next = editDetails(
                      catalog.details[e.id],
                      fields,
                      addTags && !single
                    );
                    return (
                      <div key={e.id}>
                        <strong>
                          {e.title} → {next.title || e.title}
                        </strong>
                        <p>
                          {[
                            next.artist || e.uploader,
                            next.album,
                            next.disc,
                            next.track,
                            next.tags?.join(', '),
                            next.contributors?.join(', '),
                            next.notes
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
            <div className="k-wrap">
              <button
                className="k-button primary"
                disabled={!Object.keys(fields).length}
                onClick={() =>
                  viewChanges ? void run(() => submit()) : setViewChanges(true)
                }
              >
                <Check />
                {viewChanges ? t('desk.applyEdits') : t('desk.previewEdits')}
              </button>
              <button
                className="k-button"
                onClick={() =>
                  setCheck({
                    question: t('desk.resetPrompt'),
                    action: t('desk.reset'),
                    work: () => submit(true)
                  })
                }
              >
                {t('desk.restoreFileValues')}
              </button>
              {!!catalog.previous.length && (
                <button
                  className="k-button"
                  onClick={() =>
                    void run(async () => {
                      await catalog.apply(catalog.previous, { undo: true });
                      setFields({});
                      setViewChanges(false);
                    }, t('desk.editsUndone'))
                  }
                >
                  <RotateCcw />
                  {t('desk.undoEdit')} {catalog.previous.length}
                </button>
              )}
            </div>
          </>
        )}
        {tab === 'Playlists' && (
          <>
            <p>{t('desk.listsHelp')}</p>
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('desk.searchList')}
              aria-label={t('desk.searchList')}
            />
            <div className="tools-list">
              {memberships
                .filter((l) => searchText(l.name).includes(searchText(search)))
                .map((l) => {
                  const partial = l.count > 0 && l.count < ids.length;
                  return (
                    <label key={l.id}>
                      <input
                        type="checkbox"
                        ref={(el) => {
                          if (el)
                            el.indeterminate = partial && !(l.id in states);
                        }}
                        checked={states[l.id] ?? l.count === ids.length}
                        onChange={(e) =>
                          setStates({ ...states, [l.id]: e.target.checked })
                        }
                      />
                      <strong>{l.name}</strong>
                      <span className="ms-auto k-muted">
                        {partial
                          ? l.count + '/' + ids.length
                          : l.itemIds.length}
                      </span>
                    </label>
                  );
                })}
            </div>
            <label>
              {t('desk.newList')}
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('desk.optionalName')}
              />
            </label>
            <button
              className="k-button primary self-start"
              disabled={!name.trim() && !Object.keys(states).length}
              onClick={() => void run(classification)}
            >
              <ListPlus />
              {t('desk.applyLists')}
            </button>
          </>
        )}
        {(tab === 'Versions' || tab === 'Relier') && (
          <>
            <p>
              {tab === 'Relier'
                ? t('desk.compareMissing')
                : t('desk.compareHelp')}
            </p>
            <input
              type="search"
              aria-label={t('desk.versionSearch')}
              value={search}
              placeholder={t('desk.findFiles')}
              onChange={(e) => {
                setSearch(e.target.value);
                setCheck(undefined);
              }}
            />
            {other && (
              <>
                <select
                  value={other.id}
                  aria-label={t('desk.version')}
                  onChange={(e) => {
                    setOtherId(e.target.value);
                    setCheck(undefined);
                  }}
                >
                  {similar.slice(0, 500).map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.title} ·{' '}
                      {e.path || stablePage(e.webpageUrl) || t('desk.online')}
                    </option>
                  ))}
                </select>
                <div className="tools-grid">
                  {[item, other].map((e) => (
                    <section key={e.id} className="tools-box">
                      <TitleCard item={e} />
                      <p className="text-sm">
                        {e.path || stablePage(e.webpageUrl) || t('desk.online')}
                      </p>
                      <span>
                        {reports[e.id]?.format ||
                          e.path.split('.').pop()?.toUpperCase() ||
                          t('desk.online')}
                      </span>
                      <p>
                        {lists
                          .filter((l) => l.itemIds.includes(e.id))
                          .map((l) => l.name)
                          .join(' · ') ||
                          t('library.playlistAssociation.noneOption')}
                      </p>
                      <div className="k-wrap">
                        {canPlay(e) && (
                          <button className="k-button" onClick={() => play(e)}>
                            <Play />
                            {t('library.actions.play')}
                          </button>
                        )}
                        {tab === 'Versions' && (
                          <button
                            className="k-button"
                            onClick={() =>
                              offerMerge(e, e.id === other.id ? item : other)
                            }
                          >
                            {t('desk.retainBoth')}
                          </button>
                        )}
                        {tab === 'Versions' && (
                          <button
                            className="k-button danger"
                            onClick={() => remove([e])}
                          >
                            {t('desk.deleteVersion')}
                          </button>
                        )}
                      </div>
                    </section>
                  ))}
                </div>
                <div className="k-line">
                  <strong>
                    {strength === 'identical'
                      ? t('desk.identical')
                      : strength === 'source'
                        ? t('desk.variants')
                        : strength === 'title'
                          ? t('manager.similar')
                          : t('desk.different')}
                  </strong>
                  <button
                    className="k-button"
                    onClick={() => void run(comparison)}
                  >
                    {t('desk.compareFiles')}
                  </button>
                </div>
                {tab === 'Relier' && (
                  <button
                    className="k-button primary self-start"
                    onClick={() =>
                      setCheck({
                        question: t('desk.mergeRecords', { path: other.path }),
                        action: t('desk.linkFile'),
                        work: async () => {
                          await relink(item, other);
                          go('Fiche');
                          notice(t('desk.relinked'));
                        }
                      })
                    }
                  >
                    {t('desk.linkFileMore')}
                  </button>
                )}
              </>
            )}
            {!other && <p className="k-muted">{t('desk.noCandidates')}</p>}
          </>
        )}
        {check && (
          <ConfirmChoice
            question={check.question}
            action={check.action}
            cancel={() => setCheck(undefined)}
            accept={() =>
              void run(async () => {
                await check.work();
                setCheck(undefined);
              })
            }
          />
        )}
      </ToolBody>
      {!!removal.length && (
        <RemoveMediaDialog
          entries={removal}
          onClose={() => remove([])}
          onRemoved={close}
        />
      )}
    </DownloadDialog>
  );
}
