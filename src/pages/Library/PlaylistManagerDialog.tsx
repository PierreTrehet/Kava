import { usePlaylistStore } from '@/store/playlistStore';
import { PlaylistScope } from '@/components/associations/PlaylistScope';
import { PanelContent } from '@/components/dialogs/PanelContent';
import * as Dialog from '@radix-ui/react-dialog';
import { MediaArtwork } from '@/components/media/MediaArtwork';
import { useLibraryStore } from '@/store/libraryStore';
import { formatDuration, searchText } from '@/lib/mediaFormat';
import { deriveMediaLabels } from './mediaDisplay';
import { useMemo, useState } from 'react';
import {
  Check,
  ListMusic,
  ListPlus,
  ChevronDown,
  Search,
  Pencil,
  Plus,
  Trash2,
  X
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import type { PlaylistEdit, PlaylistReceipt } from '@/lib/playlistChanges';
import type { CollectionEditor } from './CollectionBrowser';

type Props = {
  editor?: Extract<CollectionEditor, { kind: 'playlist' }>;
  onClose: () => void;
  selection: string[];
  onEdit: (edit: PlaylistEdit) => Promise<PlaylistReceipt>;
};

export function PlaylistManagerDialog({
  editor,
  onClose,
  selection,
  onEdit
}: Props) {
  const { t } = useTranslation();
  const [name, setName] = useState(editor?.entry.name ?? '');
  const items = useLibraryStore((s) => s.items);
  const [ids, setIds] = useState(
    () => new Set(selection.length === 1 ? selection : [])
  );
  const [choose, setChoose] = useState(selection.length === 0);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(25);
  const filtered = useMemo(() => {
    const text = searchText(query);
    return text
      ? items.filter((item) =>
          searchText(
            [item.title, item.uploader, item.playlistName].join(' ')
          ).includes(text)
        )
      : items;
  }, [items, query]);
  const [move, setMove] = useState(false);
  const playlists = usePlaylistStore((s) => s.playlists);
  const others = useMemo(
    () =>
      !ids.size
        ? []
        : playlists.filter((list) => list.itemIds.some((id) => ids.has(id))),
    [playlists, ids]
  );
  const include = selection.length > 0 && selection.every((id) => ids.has(id));
  const setChosen = (keys: string[], value: boolean) => {
    setMove(false);
    setIds((prev) => {
      const next = new Set(prev);
      for (const id of keys)
        if (value) next.add(id);
        else next.delete(id);
      return next;
    });
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const remove = Boolean(editor?.remove);
  const title = t(
    remove
      ? 'common.actions.delete'
      : editor
        ? 'manager.rename'
        : 'workspace.createPlaylist'
  );
  const Icon = remove ? Trash2 : editor ? Pencil : ListPlus;
  const Submit = remove ? Trash2 : editor ? Check : Plus;
  const save = async () => {
    if (busy || !name.trim()) return;
    setBusy(true);
    setError(false);
    try {
      const receipt = await onEdit(
        editor
          ? editor.remove
            ? { action: 'delete', id: editor.entry.id }
            : { action: 'rename', id: editor.entry.id, name: name.trim() }
          : {
              action: others.length && move ? 'create' : 'collect',
              name: name.trim(),
              ids: [...ids]
            }
      );
      if (!editor)
        toast.success(
          t('library.page.toasts.playlistCreated', { name: receipt.name })
        );
      onClose();
    } catch {
      setBusy(false);
      setError(true);
    }
  };
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="k-shade" />
        <PanelContent
          className="k-panel modal collection-dialog"
          aria-busy={busy}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            document
              .querySelector<HTMLInputElement>('#playlist-name')
              ?.select();
            if (remove) document.getElementById('playlist-cancel')?.focus();
          }}
        >
          <header>
            <div className="min-w-0">
              <Dialog.Title className="k-subtitle k-wrap">
                <Icon aria-hidden />
                {title}
              </Dialog.Title>
              <Dialog.Description className="k-muted mt-3 wrap-anywhere">
                {remove
                  ? t('manager.deleteList', { name })
                  : t('workspace.playlistIntro')}
              </Dialog.Description>
            </div>
            <Dialog.Close
              className="k-icon"
              disabled={busy}
              aria-label={t('common.actions.close')}
            >
              <X />
            </Dialog.Close>
          </header>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            {!remove && (
              <label className="grid gap-2 font-bold">
                {t('library.playlistManager.placeholder')}
                <span className="k-field">
                  <ListMusic />
                  <input
                    id="playlist-name"
                    placeholder={t('panels.playlistExample')}
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    disabled={busy}
                    aria-label={t('library.playlistManager.placeholder')}
                    autoComplete="off"
                  />
                </span>
              </label>
            )}
            {!editor && selection.length > 0 && (
              <label className="flex items-center gap-2 font-semibold">
                <input
                  type="checkbox"
                  checked={include}
                  onChange={(e) => setChosen(selection, e.target.checked)}
                  disabled={busy}
                />
                {t('desk.includeSelection', { count: selection.length })}
              </label>
            )}
            {!editor && items.length > 0 && (
              <section className="playlist-picker">
                <button
                  type="button"
                  className="k-line picker-toggle"
                  disabled={busy}
                  onClick={() => setChoose(!choose)}
                  aria-expanded={choose}
                  aria-controls={choose ? 'playlist-media' : undefined}
                >
                  <ListPlus aria-hidden />
                  {t('panels.pick')}{' '}
                  <span className="picker-count">{ids.size}</span>
                  <ChevronDown aria-hidden />
                </button>
                {choose && (
                  <div id="playlist-media">
                    <div className="k-search">
                      <Search aria-hidden />
                      <input
                        type="search"
                        autoComplete="off"
                        placeholder={t('manager.searchShort')}
                        aria-label={t('manager.searchShort')}
                        disabled={busy}
                        value={query}
                        onChange={(event) => {
                          setQuery(event.target.value);
                          setLimit(25);
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') event.preventDefault();
                        }}
                      />
                      {query && (
                        <button
                          type="button"
                          className="k-icon"
                          aria-label={t('workspace.clearSearch')}
                          onClick={() => {
                            setQuery('');
                            setLimit(25);
                          }}
                        >
                          <X />
                        </button>
                      )}
                    </div>
                    <div className="picker-items" key={query}>
                      {filtered.slice(0, limit).map((item) => {
                        const { title, subtitle } = deriveMediaLabels(item);
                        const chosen = ids.has(item.id);
                        return (
                          <label
                            className="picker-media"
                            key={item.id}
                            data-selected={chosen}
                          >
                            <span className="picker-thumb">
                              <MediaArtwork
                                source={item.artworkPath}
                                mediaPath={item.path}
                                title={title}
                                kind={item.kind}
                                revision={item.sizeBytes}
                              />
                            </span>
                            <span className="min-w-0">
                              <strong dir="auto" className="block truncate">
                                {title}
                              </strong>
                              <small className="block truncate k-muted">
                                {[subtitle, item.playlistName]
                                  .filter(Boolean)
                                  .join(' · ') ||
                                  t('common.labels.' + item.kind)}
                              </small>
                            </span>
                            <small dir="ltr">
                              {formatDuration(item.durationSec)}
                            </small>
                            <input
                              aria-label={title}
                              type="checkbox"
                              disabled={busy}
                              checked={chosen}
                              onChange={(e) =>
                                setChosen([item.id], e.target.checked)
                              }
                            />
                          </label>
                        );
                      })}
                      {!filtered.length && (
                        <p role="status" className="k-muted p-4 text-center">
                          {t('manager.noResult')}
                        </p>
                      )}
                      {filtered.length > limit && (
                        <button
                          className="k-button quiet"
                          type="button"
                          onClick={() => setLimit(limit + 25)}
                        >
                          {t('manager.showMore')}
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </section>
            )}
            {!editor &&
              (others.length ? (
                <PlaylistScope
                  others={others}
                  busy={busy}
                  moving={move}
                  onMove={setMove}
                />
              ) : (
                <div className="playlist-feedback" role="status">
                  {!ids.size
                    ? t('panels.emptyPlaylist')
                    : t('workspace.playlistHelp')}
                </div>
              ))}
            {error && (
              <p role="alert" className="text-coral">
                {t('manager.saveFailed')}
              </p>
            )}
            <div className="panel-actions">
              <Dialog.Close
                type="button"
                id="playlist-cancel"
                className="k-button"
                disabled={busy}
              >
                {t('common.actions.cancel')}
              </Dialog.Close>
              <button
                type="submit"
                className={remove ? 'k-button danger' : 'k-button primary'}
                disabled={busy || !name.trim()}
              >
                <Submit />
                {editor
                  ? t(remove ? 'common.actions.delete' : 'common.actions.save')
                  : t('workspace.createPlaylist')}
              </button>
            </div>
          </form>
        </PanelContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
