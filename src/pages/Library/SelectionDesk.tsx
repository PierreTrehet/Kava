import { useTranslation } from 'react-i18next';
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import { BookmarkPlus, ChevronLeft, Disc3, Tags, Trash2 } from 'lucide-react';
import { MediaArtwork } from '@/components/media/MediaArtwork';
import { toast } from 'sonner';
import { useDesk, showDesk } from '@/store/deskStore';
import { useFavoriteStore } from '@/store/favoriteStore';
import { useFolderStore } from '@/store/folderStore';
import { useOrganizer, withTags } from '@/store/organizerStore';
import { usePlaybackPositions } from '@/store/playbackPositions';
import type { LibraryEntry as Media } from '@/store/libraryStore';
import {
  formatOf,
  indexCreators,
  matchRule,
  orderedTracks,
  renameTag,
  planRuleTags,
  sameTags,
  type AllDetails,
  type Details,
  type Rule
} from '@/lib/curation';
import { sourceOf } from '@/lib/sourceLabels';
import { searchText } from '@/lib/mediaFormat';
import { messageOf } from '@/lib/onlineMedia';
import { similarTitles } from './libraryView';
import {
  ConfirmChoice,
  ToolTabs,
  ToolBody,
  useOperation
} from './LibraryTools';
import { DeskList } from './DeskLists';
import type { DeskTools } from './deskActions';

export function useCatalog(items: Media[], load = true) {
  const { t } = useTranslation();
  const { details, originals, loadTags } = useOrganizer();
  const [status, setStatus] = useState('');
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!load) return;
    let stopped = false;
    setFailed(false);
    const work = async () => {
      const cache = useOrganizer.getState().originals;
      const ids = items.filter((e) => !cache[e.id]).map((e) => e.id);
      for (let i = 0; i < ids.length && !stopped; i += 400) {
        setStatus(t('desk.readingTags') + ' ' + i + ' / ' + ids.length);
        await loadTags(ids.slice(i, i + 400), !!retry);
      }
      if (!stopped) setStatus('');
    };
    void work().catch((e) => {
      if (!stopped) {
        setFailed(true);
        setStatus(t('desk.failedFiles') + ' ' + messageOf(e));
      }
    });
    return () => {
      stopped = true;
    };
  }, [items, loadTags, retry, load, t]);
  const data = useMemo(() => {
    const rows: AllDetails = Object.create(null);
    const publishers: Record<string, string> = Object.create(null);
    for (const e of items) {
      rows[e.id] = withTags(details[e.id], originals[e.id]);
      if (originals[e.id]?.publisher)
        publishers[e.id] = originals[e.id].publisher!;
    }
    return { rows, publishers };
  }, [items, details, originals]);
  return {
    ...data,
    pending: status && (
      <p className="k-muted">
        {status}
        {failed && (
          <button
            className="panel-text-action"
            onClick={() => setRetry((r) => r + 1)}
          >
            {t('common.actions.retry')}
          </button>
        )}
      </p>
    )
  };
}
const collator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base'
});

export function CreatorDesk({ tools }: { tools: DeskTools }) {
  const { t } = useTranslation();
  const { items, index, request } = tools;
  const { rows, publishers, pending } = useCatalog(items);
  const [query, setQuery] = useState('');
  const [person, setPerson] = useState(request.query ?? '');
  const [album, setAlbum] = useState('');
  const [group, setGroup] = useState<'Créateurs' | 'Albums'>('Créateurs');
  const [role, setRole] = useState('');
  const [page, setPage] = useState(0);
  const [scope, setScope] = useState<
    'Tout' | 'Vidéos' | 'Albums' | 'Participations'
  >('Tout');
  const creators = useMemo(
    () => indexCreators(items, rows, publishers),
    [items, rows, publishers]
  );
  const active = creators.find((r) => r.name === person);
  const library = useMemo(() => {
    const albums = new Map<
      string,
      { name: string; roles: string[]; ids: string[] }
    >();
    for (const item of items) {
      const info = rows[item.id];
      if (!info.album) continue;
      let record = albums.get(info.album);
      if (!record) {
        record = { name: info.album, roles: [], ids: [] };
        albums.set(info.album, record);
      }
      record.ids.push(item.id);
      if (
        info.artist &&
        !record.roles.includes(info.artist) &&
        record.roles.length < 3
      )
        record.roles.push(info.artist);
    }
    return [...albums.values()].sort((a, b) =>
      collator.compare(a.name, b.name)
    );
  }, [items, rows]);
  const roleLabel = useCallback(
    (name: string) =>
      name === 'Artiste'
        ? t('manager.artist')
        : name === 'Compte'
          ? t('desk.account')
          : name === 'Participation'
            ? t('desk.participation')
            : name,
    [t]
  );
  const text = useDeferredValue(searchText(query));
  const choices = useMemo(
    () =>
      (group === 'Créateurs' ? creators : library).filter(
        (row) =>
          (group === 'Albums' || !role || row.roles.includes(role)) &&
          searchText(
            row.name +
              ' ' +
              (group === 'Albums' ? row.roles : row.roles.map(roleLabel)).join(
                ' '
              )
          ).includes(text)
      ),
    [text, creators, library, group, role, roleLabel]
  );
  const selection = useMemo(() => {
    const list =
      active?.ids ?? library.find((a) => a.name === album)?.ids ?? [];
    return orderedTracks(
      list.flatMap((id) => {
        const item = index.get(id);
        if (!item) return [];
        if (album && rows[id].album !== album) return [];
        if (scope === 'Vidéos' && item.kind !== 'video') return [];
        if (
          scope === 'Participations' &&
          !rows[id].contributors?.some(
            (c) => searchText(c) === searchText(person)
          )
        )
          return [];
        return [item];
      }),
      rows
    );
  }, [active, library, album, rows, scope, index, person]);
  const show = (name: string) => {
    if (group === 'Créateurs') setPerson(name);
    else setAlbum(name);
    setScope('Tout');
  };
  return (
    <ToolBody>
      <div className="k-line">
        <h3 className="k-subtitle">{album || person || t('desk.creators')}</h3>
        {(person || album) && (
          <button
            type="button"
            className="k-button"
            onClick={() => {
              if (album) setAlbum('');
              else setPerson('');
              setScope('Tout');
            }}
          >
            <ChevronLeft />
            {t('library.playlistAssociation.back')}
          </button>
        )}
      </div>
      {pending}
      {person || album ? (
        <>
          {active && (
            <>
              <p className="k-muted">
                {active.roles.map(roleLabel).join(' · ')} ·{' '}
                {t('desk.creatorSize', {
                  n: active.ids.length,
                  albums: active.albums.length
                })}
              </p>
              {!album && (
                <ToolTabs
                  options={
                    ['Tout', 'Albums', 'Vidéos', 'Participations'] as const
                  }
                  active={scope}
                  onChange={setScope}
                />
              )}
              {scope === 'Albums' && (
                <div className="desk-tiles">
                  {active.albums.map((name) => (
                    <button
                      type="button"
                      key={name}
                      className="k-wrap"
                      onClick={() => {
                        setAlbum(name);
                        setScope('Tout');
                      }}
                    >
                      <Disc3 size={16} />
                      {name}
                    </button>
                  ))}
                  {!active.albums.length && <p>{t('desk.noAlbum')}</p>}
                </div>
              )}
            </>
          )}
          {scope !== 'Albums' && (
            <DeskList
              tools={tools}
              rows={selection}
              save
              info={rows}
              key={person + album + scope}
            />
          )}
        </>
      ) : (
        <>
          <div className="k-line">
            <ToolTabs
              options={['Créateurs', 'Albums'] as const}
              active={group}
              onChange={(g) => {
                setGroup(g);
                setPage(0);
              }}
            />
            {group === 'Créateurs' && (
              <select
                aria-label={t('desk.role')}
                value={role}
                onChange={(e) => {
                  setRole(e.target.value);
                  setPage(0);
                }}
              >
                <option value="">{t('desk.allRoles')}</option>
                <option value="Artiste">{t('desk.artistRole')}</option>
                <option value="Compte">{t('desk.accountRole')}</option>
                <option value="Participation">{t('desk.appearsOn')}</option>
              </select>
            )}
          </div>
          <input
            type="search"
            placeholder={t('desk.searchCreator')}
            aria-label={t('desk.searchCreator')}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(0);
            }}
          />
          <div className="k-line">
            <span className="k-muted" role="status">
              {choices.length} {t('desk.results')}
            </span>
            {choices.length > 42 && (
              <div className="k-wrap">
                <button
                  className="k-button"
                  disabled={page <= 0}
                  onClick={() => setPage(Math.max(0, page - 42))}
                >
                  {t('playbackBar.previous')}
                </button>
                {page + 1}–{Math.min(page + 42, choices.length)}
                <button
                  className="k-button"
                  disabled={page + 42 >= choices.length}
                  onClick={() => setPage(page + 42)}
                >
                  {t('playbackBar.next')}
                </button>
              </div>
            )}
          </div>
          <div className="desk-tiles">
            {choices.slice(page, page + 42).map((c) => {
              const sample = index.get(
                c.ids.find((id) => index.get(id)?.artworkPath) || c.ids[0]
              )!;
              return (
                <button
                  type="button"
                  key={c.name}
                  onClick={() => show(c.name)}
                  className="tools-item"
                >
                  <div className="tools-art">
                    <MediaArtwork
                      title={c.name}
                      source={sample.artworkPath}
                      kind={sample.kind}
                      mediaPath={sample.path}
                      revision={sample.sizeBytes}
                    />
                  </div>
                  <div className="min-w-0">
                    <strong>{c.name}</strong>
                    <p className="k-muted">
                      {[
                        ...(group === 'Albums'
                          ? c.roles
                          : c.roles.map(roleLabel)),
                        c.ids.length === 1
                          ? t('desk.oneItem')
                          : t('desk.numItems', { n: c.ids.length })
                      ].join(' · ')}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </>
      )}
    </ToolBody>
  );
}

function TagManager({
  tools,
  tags,
  after
}: {
  tools: DeskTools;
  tags: string[];
  after: (old: string, name: string) => void;
}) {
  const { t } = useTranslation();
  const [old, choose] = useState('');
  const [next, type] = useState('');
  const [ask, setAsk] = useState(false);
  const { busy, run, error } = useOperation();
  const { details, apply } = useOrganizer();
  const desk = useDesk();
  const name = next.trim();
  const changes = useMemo(
    () =>
      tools.items.flatMap<[string, Details]>((e) => {
        const d = details[e.id];
        if (
          !old ||
          !d?.tags?.some((x) => x.toLowerCase() === old.toLowerCase())
        )
          return [];
        return [[e.id, { ...d, tags: renameTag(d.tags, old, name) }]];
      }),
    [old, name, tools.items, details]
  );
  const update = async () => {
    const rules = planRuleTags(desk.views, old, name);
    if (changes.length) await apply(changes, { rules });
    after(old, name);
    setAsk(false);
    choose('');
    type('');
  };
  return (
    <details className="tools-box">
      <summary>
        <Tags size={16} className="inline" /> {t('desk.manageTags')}
      </summary>
      <ToolBody busy={busy} error={error}>
        <div className="k-wrap">
          <select
            value={old}
            aria-label={t('desk.tag')}
            onChange={(e) => {
              choose(e.target.value);
              type(e.target.value);
              setAsk(false);
            }}
          >
            <option value="">{t('desk.chooseTag')}</option>
            {tags.map((tag) => (
              <option key={tag}>{tag}</option>
            ))}
          </select>
          <input
            type="text"
            value={next}
            onChange={(e) => {
              type(e.target.value);
              setAsk(false);
            }}
            placeholder={t('desk.newName')}
            aria-label={t('desk.newTag')}
            maxLength={64}
          />
          <button
            className="k-button"
            disabled={!old || old === name || /[,;\n]/.test(name)}
            onClick={() => setAsk(true)}
          >
            {name ? t('manager.rename') : t('downloads.queue.actions.remove')}
          </button>
        </div>
        {old && (
          <p>
            {t('desk.tagEffect', { count: changes.length, n: changes.length })}
          </p>
        )}
        {ask && (
          <ConfirmChoice
            question={
              name
                ? t('desk.replaceTag', { old, name })
                : t('desk.removeTag', { old })
            }
            action={
              name ? t('manager.rename') : t('downloads.queue.actions.remove')
            }
            accept={() => void run(update, t('desk.tagsChanged'))}
            cancel={() => setAsk(false)}
          />
        )}
      </ToolBody>
    </details>
  );
}
export function useRule(tools: DeskTools, rule: Rule, rows: AllDetails) {
  const { items, lists } = tools;
  const favorites = useFavoriteStore((s) => s.ids);
  const records = usePlaybackPositions((s) => s.records);
  const finished = useDesk((s) => s.done);
  const similar = useMemo(
    () => (rule.similar ? similarTitles(items) : null),
    [items, rule.similar]
  );
  const listed = useMemo(() => {
    const lookup = new Map<string, Set<string>>();
    for (const list of lists)
      for (const id of list.itemIds) {
        const found = lookup.get(id) ?? new Set<string>();
        found.add(list.id);
        lookup.set(id, found);
      }
    return lookup;
  }, [lists]);
  const result = useMemo(() => {
    const done = new Set(finished),
      started = new Set(records.map((r) => r.id));
    return items.filter((e) =>
      matchRule(e, rows[e.id], rule, {
        favorite: favorites.has(e.id),
        started: started.has(e.id),
        done: done.has(e.id),
        listed: listed.has(e.id),
        lists: listed.get(e.id),
        similar: !!similar?.has(searchText(e.title))
      })
    );
  }, [rows, items, rule, favorites, records, finished, listed, similar]);
  return result;
}

export function SelectionDesk({ tools }: { tools: DeskTools }) {
  const { t } = useTranslation();
  const { items, lists, request } = tools;
  const { rows, pending } = useCatalog(items);
  const desk = useDesk();
  const folders = useFolderStore((s) => s.folders);
  const view = desk.views.find((v) => v.id === request.id);
  const [rule, change] = useState<Rule>(request.rule ?? view?.rule ?? {});
  const previousView = useRef(view);
  useEffect(() => {
    const prior = previousView.current;
    previousView.current = view;
    if (
      view &&
      prior?.id === view.id &&
      !sameTags(prior.rule.tags, view.rule.tags)
    ) {
      change((active) =>
        sameTags(active.tags, prior.rule.tags)
          ? { ...active, tags: view.rule.tags }
          : active
      );
    }
  }, [view]);
  const [name, setName] = useState(view?.name ?? '');
  const [ask, setAsk] = useState(false);
  const filters = useDeferredValue(rule);
  const results = useRule(tools, filters, rows);
  const patch = (diff: Rule) => change((r) => ({ ...r, ...diff }));
  const available = useMemo(() => {
    const unique = (values: string[]) =>
      [...new Set(values)].filter(Boolean).sort(collator.compare);
    const tags = new Map<string, string>();
    for (const d of Object.values(rows))
      for (const tag of d.tags ?? []) tags.set(tag.toLowerCase(), tag);
    return {
      tags: [...tags.values()].sort(collator.compare),
      sources: unique(items.map(sourceOf)),
      formats: unique(items.map(formatOf))
    };
  }, [rows, items]);
  const save = (replace: boolean) => {
    const title = name.trim();
    if (!title) return;
    const id = replace && view ? view.id : crypto.randomUUID();
    if (
      desk.views.some(
        (v) => v.id !== id && searchText(v.name) === searchText(title)
      )
    ) {
      toast.error(t('desk.viewExists'));
      return;
    }
    desk.set({
      views: [
        { id, name: title, rule },
        ...desk.views.filter((v) => v.id !== id)
      ]
    });
    showDesk('Mes sélections', { id });
    toast.success(t('desk.dynamicView'));
  };
  const tags = rule.tags || [];
  return (
    <ToolBody>
      <div className="k-line">
        <h3 className="k-subtitle">{t('desk.selections')}</h3>
        <div className="k-wrap">
          <select
            aria-label={t('desk.savedView')}
            value={view?.id ?? ''}
            onChange={(e) =>
              showDesk('Mes sélections', { id: e.target.value || undefined })
            }
          >
            <option value="">{t('desk.newView')}</option>
            {desk.views.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
          {view && (
            <button
              className="k-icon"
              aria-label={t('desk.deleteView')}
              onClick={() => setAsk(true)}
            >
              <Trash2 />
            </button>
          )}
        </div>
      </div>
      {ask && view && (
        <ConfirmChoice
          question={t('desk.deleteViewPrompt', { name: view.name })}
          action={t('common.actions.delete')}
          cancel={() => setAsk(false)}
          accept={() => {
            desk.set({ views: desk.views.filter((v) => v.id !== view.id) });
            showDesk('Mes sélections');
          }}
        />
      )}
      <div className="tools-grid">
        <input
          type="search"
          placeholder={t('desk.searchWords')}
          aria-label={t('desk.searchWords')}
          value={rule.q ?? ''}
          onChange={(e) => patch({ q: e.target.value })}
        />
        <select
          aria-label={t('desk.mediaType')}
          value={rule.kind ?? 'all'}
          onChange={(e) => patch({ kind: e.target.value as Rule['kind'] })}
        >
          <option value="all">{t('desk.bothKinds')}</option>
          <option value="audio">{t('common.labels.audio')}</option>
          <option value="video">{t('library.filters.kind.video')}</option>
        </select>
        <select
          aria-label={t('desk.playStatus')}
          value={rule.status ?? 'all'}
          onChange={(e) => patch({ status: e.target.value as Rule['status'] })}
        >
          <option value="all">{t('desk.allStates')}</option>
          <option value="new">{t('desk.discover')}</option>
          <option value="started">{t('manager.active')}</option>
          <option value="done">{t('downloads.queue.status.completed')}</option>
        </select>
        <select
          aria-label={t('desk.availability')}
          value={rule.location ?? 'all'}
          onChange={(e) =>
            patch({ location: e.target.value as Rule['location'] })
          }
        >
          <option value="all">{t('desk.allPlaces')}</option>
          <option value="local">{t('desk.thisPC')}</option>
          <option value="link">{t('desk.online')}</option>
          <option value="missing">{t('desk.missingFile')}</option>
        </select>
        <label className="k-wrap">
          {t('desk.minimum')}{' '}
          <input
            type="number"
            min={0}
            max={60000}
            className="w-20"
            value={rule.minutes ?? ''}
            onChange={(e) =>
              patch({
                minutes: Math.max(0, Number(e.target.value)) || undefined
              })
            }
          />
          {t('desk.unitMin')}
        </label>
        <label>
          <input
            type="checkbox"
            checked={!!rule.favorite}
            onChange={(e) => patch({ favorite: e.target.checked })}
          />
          {t('manager.favorites')}
        </label>
        <label>
          <input
            type="checkbox"
            checked={!!rule.unlisted}
            onChange={(e) =>
              patch({ unlisted: e.target.checked, playlistId: undefined })
            }
          />
          {t('workspace.noPlaylist')}
        </label>
        <label>
          <input
            type="checkbox"
            checked={!!rule.similar}
            onChange={(e) => patch({ similar: e.target.checked })}
          />
          {t('manager.similar')}
        </label>
      </div>
      <details
        className="tools-box"
        open={
          !!(
            request.rule?.playlistId ||
            request.rule?.source ||
            request.rule?.folderId ||
            request.rule?.format
          )
        }
      >
        <summary>{t('desk.filters')}</summary>
        <div className="tools-grid">
          <select
            value={rule.playlistId ?? ''}
            aria-label={t('library.filters.playlist.label')}
            onChange={(e) =>
              patch({ playlistId: e.target.value, unlisted: false })
            }
          >
            <option value="">{t('library.filters.playlist.all')}</option>
            {lists.map((p) => (
              <option value={p.id} key={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <select
            value={rule.folderId ?? ''}
            aria-label={t('library.filters.folder.label')}
            onChange={(e) => patch({ folderId: e.target.value })}
          >
            <option value="">{t('library.filters.folder.all')}</option>
            <option value="__none">{t('library.filters.folder.none')}</option>
            {folders.map((p) => (
              <option value={p.id} key={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <select
            value={rule.source ?? ''}
            aria-label={t('desk.bySource')}
            onChange={(e) => patch({ source: e.target.value })}
          >
            <option value="">{t('manager.allSources')}</option>
            {available.sources.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          <select
            value={rule.format ?? ''}
            aria-label={t('desk.byFormat')}
            onChange={(e) => patch({ format: e.target.value })}
          >
            <option value="">{t('desk.allFormats')}</option>
            {available.formats.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          <input
            type="text"
            aria-label={t('desk.performer')}
            placeholder={t('desk.performer')}
            value={rule.artist ?? ''}
            onChange={(e) => patch({ artist: e.target.value })}
          />
          <input
            type="text"
            aria-label={t('directory.labels.album')}
            placeholder={t('directory.labels.album')}
            value={rule.album ?? ''}
            onChange={(e) => patch({ album: e.target.value })}
          />
        </div>
      </details>
      {available.tags.length > 0 && (
        <>
          <div
            className="k-wrap"
            aria-label={t('desk.selectedTags')}
            role="group"
          >
            {available.tags.map((tag) => {
              const selected = tags.some(
                (x) => x.toLowerCase() === tag.toLowerCase()
              );
              return (
                <button
                  type="button"
                  className="k-choice"
                  aria-pressed={selected}
                  key={tag}
                  onClick={() =>
                    patch({
                      tags: selected ? renameTag(tags, tag, '') : [...tags, tag]
                    })
                  }
                >
                  {tag}
                </button>
              );
            })}
          </div>
          <TagManager
            tools={tools}
            tags={available.tags}
            after={(old, replacement) =>
              patch({ tags: renameTag(tags, old, replacement) })
            }
          />
        </>
      )}
      <form
        className="k-wrap"
        onSubmit={(e) => {
          e.preventDefault();
          save(!!view);
        }}
      >
        <input
          type="text"
          className="flex-1"
          aria-label={t('desk.selectionName')}
          maxLength={140}
          placeholder={t('desk.selectionName')}
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button className="k-button" disabled={!name.trim()}>
          <BookmarkPlus />
          {view ? t('desk.update') : t('desk.saveView')}
        </button>
        {view && (
          <button
            type="button"
            className="k-button"
            disabled={!name.trim() || view.name === name.trim()}
            onClick={() => save(false)}
          >
            {t('desk.duplicate')}
          </button>
        )}
        <button
          className="k-button quiet"
          type="button"
          onClick={() => change({})}
        >
          {t('manager.clear')}
        </button>
      </form>
      {pending}
      <DeskList rows={results} tools={tools} save />
    </ToolBody>
  );
}
