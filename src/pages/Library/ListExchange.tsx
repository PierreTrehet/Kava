import { useTranslation } from 'react-i18next';
import { useMemo, useState } from 'react';
import { FileInput, FileOutput, FolderPlus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { MediaArtwork } from '@/components/media/MediaArtwork';
import {
  useDesk,
  showDesk,
  type PendingList,
  type Universe
} from '@/store/deskStore';
import { usePlaylistStore, type Playlist } from '@/store/playlistStore';
import { readText, saveText } from '@/lib/textDocument';
import { searchText } from '@/lib/mediaFormat';
import { canExportM3u, exportM3u, m3uEntries, splitPath } from '@/lib/curation';
import { safeMetadata } from '@/lib/shareableText';
import {
  moveIntoGroup,
  pendingImport,
  savePendingImport
} from '@/lib/libraryRules';
import { ToolBody, ConfirmChoice, useOperation } from './LibraryTools';
import type { DeskTools } from './deskActions';

const blank = (): Universe => ({
  id: '',
  title: '',
  description: '',
  color: '#3f6a4f',
  playlists: []
});

export function GroupsDesk({ tools }: { tools: DeskTools }) {
  const { t } = useTranslation();
  const desk = useDesk();
  const [draft, change] = useState(blank);
  const [ask, confirm] = useState(false);
  const [query, type] = useState('');
  const [filter, search] = useState('');
  const [editing, edit] = useState(!desk.universes.length);
  const [open, view] = useState('');
  const { lists, index } = tools;
  const selected = desk.universes.find((g) => g.id === open);
  const covers = tools.items.filter((r) => r.artworkPath || r.kind === 'video');
  const patch = (fields: Partial<Universe>) => {
    confirm(false);
    change((v) => ({ ...v, ...fields }));
  };
  const save = () => {
    if (!draft.title.trim()) return;
    const id = draft.id || crypto.randomUUID();
    if (
      desk.universes.some(
        (g) => g.id !== id && searchText(g.title) === searchText(draft.title)
      )
    ) {
      toast.error(t('desk.duplicateGroup'));
      return;
    }
    const updated = { ...draft, id, title: draft.title.trim() };
    const old = desk.universes.filter((g) => g.id !== id);
    const chosen = new Set(updated.playlists);
    desk.set({
      universes: [
        updated,
        ...old.map((g) => ({
          ...g,
          playlists: g.playlists.filter((pid) => !chosen.has(pid))
        }))
      ]
    });
    change(updated);
    view(id);
    edit(false);
    confirm(false);
  };
  return (
    <ToolBody>
      <div className="k-line">
        <h3 className="k-minor">{t('desk.playlistGroups')}</h3>
        <button
          className="k-button"
          onClick={() => {
            change(blank());
            edit(true);
            confirm(false);
            type('');
            search('');
          }}
        >
          <FolderPlus />
          {t('desk.newGroup')}
        </button>
      </div>
      <div className="desk-tiles">
        {desk.universes.map((g) => {
          const count = g.playlists.filter((id) =>
            lists.some((l) => l.id === id)
          ).length;
          const cover = g.cover ? index.get(g.cover) : undefined;
          return (
            <button
              key={g.id}
              className="tools-item"
              aria-pressed={open === g.id}
              onClick={() => {
                view(g.id);
                change(g);
                edit(false);
                confirm(false);
              }}
              style={{ borderInlineStart: '5px solid ' + g.color }}
            >
              {cover && (
                <div className="tools-art">
                  <MediaArtwork
                    title={cover.title}
                    kind={cover.kind}
                    source={cover.artworkPath}
                    mediaPath={cover.path}
                  />
                </div>
              )}
              <div className="min-w-0">
                <strong>{g.title}</strong>
                <p className="k-muted">
                  {count} {t('desk.listCount', { count })}
                </p>
              </div>
            </button>
          );
        })}
      </div>
      {editing ? (
        <div className="tools-box">
          <div className="k-wrap">
            <input
              className="flex-1"
              aria-label={t('desk.groupName')}
              placeholder={t('desk.groupName')}
              maxLength={120}
              value={draft.title}
              onChange={(e) => patch({ title: e.target.value })}
            />
            <input
              type="color"
              aria-label={t('desk.groupColor')}
              value={draft.color}
              onChange={(e) => patch({ color: e.target.value })}
            />
          </div>
          <textarea
            aria-label={t('desk.description')}
            placeholder={t('desk.optional')}
            value={draft.description}
            onChange={(e) => patch({ description: e.target.value })}
            maxLength={500}
          />
          {covers.length > 0 && (
            <details>
              <summary>
                {t('desk.cover')}{' '}
                {index.get(draft.cover || '')?.title || t('desk.noCover')}
              </summary>
              <div className="k-wrap">
                <input
                  type="search"
                  placeholder={t('desk.findCover')}
                  aria-label={t('desk.findCover')}
                  value={query}
                  onChange={(e) => type(e.target.value)}
                />
                <button
                  className="k-button"
                  onClick={() => patch({ cover: undefined })}
                >
                  {t('desk.noCover')}
                </button>
              </div>
              <div className="k-wrap mt-2">
                {covers
                  .filter((e) =>
                    searchText(e.title + ' ' + e.uploader).includes(
                      searchText(query)
                    )
                  )
                  .slice(0, 16)
                  .map((e) => (
                    <button
                      type="button"
                      key={e.id}
                      className="tools-art"
                      aria-label={e.title}
                      title={e.title}
                      aria-pressed={e.id === draft.cover}
                      onClick={() => patch({ cover: e.id })}
                    >
                      <MediaArtwork
                        title={e.title}
                        source={e.artworkPath}
                        mediaPath={e.path}
                        kind={e.kind}
                      />
                    </button>
                  ))}
              </div>
            </details>
          )}
          <p>
            {draft.playlists.length}{' '}
            {t('desk.groupHelp', { count: draft.playlists.length })}
          </p>
          {lists.length > 10 && (
            <input
              type="search"
              placeholder={t('desk.filterLists')}
              aria-label={t('desk.filterLists')}
              value={filter}
              onChange={(e) => search(e.target.value)}
            />
          )}
          <div className="tools-list">
            {lists
              .filter((l) => searchText(l.name).includes(searchText(filter)))
              .map((l) => {
                const before = desk.universes.find(
                  (g) => g.id !== draft.id && g.playlists.includes(l.id)
                );
                return (
                  <label key={l.id}>
                    <input
                      type="checkbox"
                      checked={draft.playlists.includes(l.id)}
                      onChange={(e) =>
                        patch({
                          playlists: e.target.checked
                            ? [...draft.playlists, l.id]
                            : draft.playlists.filter((id) => id !== l.id)
                        })
                      }
                    />
                    {l.name}
                    {before ? ' · actuellement dans ' + before.title : ''}
                  </label>
                );
              })}
          </div>
          <div className="k-wrap">
            <button
              type="button"
              className="k-button"
              onClick={() => {
                change(selected || blank());
                edit(false);
                confirm(false);
              }}
            >
              {t('common.actions.cancel')}
            </button>
            <button
              type="button"
              className="k-button primary"
              disabled={!draft.title.trim()}
              onClick={save}
            >
              {t('desk.saveGroup')}
            </button>
            {draft.id && (
              <button
                type="button"
                className="k-button danger"
                onClick={() => confirm(true)}
              >
                <Trash2 />
                {t('desk.delGroup')}
              </button>
            )}
          </div>
          {ask && (
            <ConfirmChoice
              question={t('desk.confirmGroup')}
              action={t('common.actions.delete')}
              cancel={() => confirm(false)}
              accept={() => {
                desk.set({
                  universes: desk.universes.filter((g) => g.id !== draft.id)
                });
                change(blank());
                view('');
                confirm(false);
                edit(false);
              }}
            />
          )}
        </div>
      ) : selected ? (
        <section className="tools-box">
          <div className="k-line">
            <h3 className="k-minor">{selected.title}</h3>
            <button
              className="k-button"
              onClick={() => {
                change(selected);
                edit(true);
              }}
            >
              {t('desk.editGroup')}
            </button>
          </div>
          {selected.description && <p>{selected.description}</p>}
          <div className="tools-list">
            {lists
              .filter((l) => selected.playlists.includes(l.id))
              .map((l) => (
                <div key={l.id} className="k-line">
                  <button
                    className="desk-title"
                    onClick={() => tools.go({ type: 'playlist', id: l.id })}
                  >
                    {l.name} · {l.itemIds.length}
                  </button>
                  <select
                    aria-label={t('manager.moveFile') + ' ' + l.name}
                    value={selected.id}
                    onChange={(e) =>
                      desk.set({
                        universes: moveIntoGroup(
                          desk.universes,
                          e.target.value || null,
                          l.id
                        )
                      })
                    }
                  >
                    <option value="">{t('desk.noGroup')}</option>
                    {desk.universes.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.title}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
          </div>
        </section>
      ) : (
        <p className="k-muted">{t('desk.chooseGroup')}</p>
      )}
    </ToolBody>
  );
}

const safeName = (name: string) =>
  name
    .replace(/[<>:"/\\|?*\r\n]/g, '-')
    .trim()
    .slice(0, 128) || 'Playlist';
export function M3uDesk({
  tools,
  list
}: {
  tools: DeskTools;
  list?: Playlist;
}) {
  const { t } = useTranslation();
  const desk = useDesk();
  const [draft, setDraft] = useState<PendingList>();
  const [page, change] = useState(0);
  const [saved, setSaved] = useState('');
  const [forget, ask] = useState<string>();
  const { busy, error, run } = useOperation();
  const { items, index } = tools;
  const files = useMemo(
    () =>
      list?.itemIds.flatMap((id) => {
        const item = index.get(id);
        return item && canExportM3u(item) ? [item] : [];
      }) ?? [],
    [index, list]
  );
  const preview = useMemo(
    () =>
      draft ? pendingImport(draft.rows, items, draft.directory) : undefined,
    [draft, items]
  );
  const current = tools.lists.find((l) => l.id === draft?.playlistId);
  const open = async () => {
    const doc = await readText('playlist');
    if (!doc) return;
    const rows = m3uEntries(doc.content, doc.path, items);
    if (!rows.length || rows.length > 50000)
      throw new Error(t('desk.listLength'));
    const name = safeName(
      doc.path.replace(/^.*[\\/]/, '').replace(/\.m3u8?$/i, '')
    );
    const directory = splitPath(doc.path).slice(0, -1).join('/');
    setDraft({ id: crypto.randomUUID(), name, rows, directory });
    change(0);
    setSaved('');
  };
  const save = async () => {
    if (!draft || !preview) return;
    const playlistId = await savePendingImport({
      draft,
      preview,
      current,
      previous: desk.pending,
      edit: usePlaylistStore.getState().edit,
      persist: (pending) => desk.set({ pending }),
      tooMany: t('desk.tooManyPending')
    });
    setSaved(playlistId || '');
    setDraft(undefined);
    toast.success(
      preview.ids.length ? t('desk.listDone') : t('desk.pendingDone')
    );
  };
  return (
    <ToolBody busy={busy} error={error}>
      <p className="k-muted">{t('desk.m3uHelp')}</p>
      {list && (
        <section className="tools-box">
          <strong>{t('desk.exportTitle', { name: list.name })}</strong>
          <p>
            {t('desk.exportCount', {
              n: files.length,
              lost: list.itemIds.length - files.length
            })}
          </p>
          <details>
            <summary>{t('desk.paths')}</summary>
            <div className="tools-list">
              {files.map((e) => (
                <p key={e.id}>{e.path}</p>
              ))}
            </div>
            <p>{t('desk.relative')}</p>
          </details>
          <button
            className="k-button self-start"
            disabled={!files.length}
            onClick={() =>
              void run(async () => {
                if (
                  await saveText(
                    'playlist',
                    safeName(safeMetadata(list.name, 'Playlist')) + '.m3u8',
                    (path) => exportM3u(files, path)
                  )
                )
                  toast.success(t('desk.exported'));
              })
            }
          >
            <FileOutput />
            {t('desk.exportM3u')}
          </button>
        </section>
      )}
      <div className="k-line">
        <strong>{t('desk.importLocal')}</strong>
        <button className="k-button" onClick={() => void run(open)}>
          <FileInput />
          {t('desk.importM3u')}
        </button>
      </div>
      {desk.pending.map((p) => (
        <div key={p.id} className="k-line">
          <button
            className="panel-text-action"
            onClick={() => {
              setDraft(p);
              change(0);
              setSaved('');
            }}
          >
            {p.name} · {p.rows.filter((r) => !r.id).length}{' '}
            {t('desk.reviewPending')}
          </button>
          <button
            className="k-icon"
            aria-label={t('desk.forgetFor') + ' ' + p.name}
            onClick={() => ask(p.id)}
          >
            <Trash2 />
          </button>
        </div>
      ))}
      {forget && (
        <ConfirmChoice
          question={t('desk.forgetPrompt')}
          action={t('desk.forget')}
          cancel={() => ask(undefined)}
          accept={() => {
            desk.set({ pending: desk.pending.filter((p) => p.id !== forget) });
            if (draft?.id === forget) setDraft(undefined);
            ask(undefined);
          }}
        />
      )}
      {draft && preview && (
        <section className="tools-box">
          <label>
            {t('common.labels.playlist')}
            <input
              aria-label={t('desk.importedName')}
              type="text"
              value={current?.name ?? draft.name}
              disabled={!!current}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </label>
          <p role="status">
            {[
              t('desk.importMatches', {
                count: preview.ids.length,
                n: preview.ids.length
              }),
              t('desk.importPending', {
                count: preview.missing,
                n: preview.missing
              }),
              t('desk.importDuplicates', {
                count: preview.duplicates,
                n: preview.duplicates
              }),
              t('desk.importIgnored', {
                count: preview.ignored,
                n: preview.ignored
              })
            ].join(' · ')}
          </p>
          <p className="k-muted">
            {t('desk.reviewMatches')} {current ? t('desk.importedOrder') : ''}
          </p>
          <div className="tools-list">
            {preview.rows.slice(page, page + 70).map((r, i) => (
              <div key={page + i}>
                <strong>
                  {page + i + 1} ·{' '}
                  {r.reason === 'network' ? t('desk.ignoreNetwork') : r.label}
                </strong>
                {r.id ? (
                  <p>{index.get(r.id)?.path}</p>
                ) : (
                  <p>
                    {r.reason === 'ambiguous'
                      ? t('desk.ambiguous')
                      : r.reason === 'network'
                        ? t('desk.ignored')
                        : t('desk.missingMatch')}
                  </p>
                )}
              </div>
            ))}
          </div>
          {preview.rows.length > 70 && (
            <div className="k-line">
              <button
                type="button"
                className="k-button"
                disabled={!page}
                onClick={() => change(page - 70)}
              >
                {t('playbackBar.previous')}
              </button>
              <button
                type="button"
                className="k-button"
                disabled={page + 70 >= preview.rows.length}
                onClick={() => change(page + 70)}
              >
                {t('playbackBar.next')}
              </button>
            </div>
          )}
          <div className="k-wrap">
            <button className="k-button" onClick={() => setDraft(undefined)}>
              {t('common.actions.cancel')}
            </button>
            <button
              className="k-button primary"
              disabled={
                !draft.name.trim() || !(preview.ids.length + preview.missing)
              }
              onClick={() => void run(save)}
            >
              {preview.ids.length
                ? current
                  ? t('desk.updateList')
                  : t('desk.importList')
                : t('desk.keepPending')}
            </button>
          </div>
        </section>
      )}
      {saved && (
        <button
          className="k-button"
          onClick={() => showDesk('Playlists', { id: saved })}
        >
          {t('desk.seeImported')}
        </button>
      )}
    </ToolBody>
  );
}
