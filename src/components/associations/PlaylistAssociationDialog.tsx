import { PlaylistScope } from './PlaylistScope';
import { PanelContent } from '@/components/dialogs/PanelContent';
import { useEffect, useEffectEvent, useMemo, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  Check,
  ListPlus,
  ListMusic,
  Plus,
  Search,
  X,
  ChevronRight,
  ListMinus
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Playlist } from '@/store/playlistStore';

import { searchText } from '@/lib/mediaFormat';
type PlaylistAssociationDialogProps = {
  open: boolean;
  onOpenChange: (value: boolean) => void;
  playlists: Playlist[];
  mediaIds: string[];
  currentPlaylistId: string | null | undefined;
  itemTitle?: string;
  itemCount?: number;
  onConfirm: (playlistId: string | null, keepOthers: boolean) => Promise<void>;
  onCreate: (name: string) => Promise<{ id: string; name: string }>;
};

export function PlaylistAssociationDialog({
  open,
  onOpenChange,
  playlists,
  mediaIds,
  currentPlaylistId,
  itemTitle,
  itemCount,
  onConfirm,
  onCreate
}: PlaylistAssociationDialogProps) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<'select' | 'create'>('select');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null | undefined>(
    currentPlaylistId
  );
  const [moveTo, setMoveTo] = useState<string>();
  const others = useMemo(() => {
    if (!open) return [];
    const ids = new Set(mediaIds);
    return playlists.filter(
      (p) =>
        p.id !== selectedId &&
        (p.id === currentPlaylistId || p.itemIds.some((id) => ids.has(id)))
    );
  }, [open, playlists, mediaIds, currentPlaylistId, selectedId]);
  const hasOthers = !!others.length;
  // Choosing a different target must not silently reuse a destructive choice.
  const moving = !!selectedId && moveTo === selectedId;
  const [creatingName, setCreatingName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A native update can change the selection while confirmation is in flight.
  // Finishing a create request must not reset the newly selected destination.
  const isPending = useEffectEvent(() => busy);
  useEffect(() => {
    if (!open || isPending()) {
      return;
    }
    setMode('select');
    setSearch('');
    setCreatingName('');
    setError(null);
    setBusy(false);
    setMoveTo(undefined);
    setSelectedId(currentPlaylistId);
  }, [open, currentPlaylistId]);

  const filteredPlaylists = useMemo(() => {
    const term = searchText(search);
    if (!term) {
      return playlists;
    }
    return playlists.filter((playlist) =>
      searchText(playlist.name).includes(term)
    );
  }, [playlists, search]);

  const dialogDescription = useMemo(() => {
    if (itemCount && itemCount > 1) {
      return t('library.playlistAssociation.descriptionWithItems', {
        count: itemCount
      });
    }
    if (itemTitle) {
      return t('library.playlistAssociation.descriptionWithItem', {
        title: itemTitle
      });
    }
    return t('library.playlistAssociation.description');
  }, [itemCount, itemTitle, t]);

  const handleConfirm = async () => {
    if (busy || selectedId === undefined) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onConfirm(selectedId, !!selectedId && !moving);
      onOpenChange(false);
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : t('library.playlistAssociation.errors.generic');
      setError(message);
    } finally {
      setBusy(false);
    }
  };

  const handleCreate = async () => {
    if (busy) {
      return;
    }
    const value = creatingName.trim();
    if (!value) {
      setError(t('library.playlistAssociation.errors.nameRequired'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await onCreate(value);
      setMoveTo(undefined);
      setSelectedId(result.id);
      setMode('select');
      setSearch('');
      setCreatingName('');
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : t('library.playlistAssociation.errors.createFailed');
      setError(message);
    } finally {
      setBusy(false);
    }
  };

  const hasChanges =
    selectedId !== undefined &&
    (selectedId !== currentPlaylistId ||
      (moving && hasOthers) ||
      (selectedId === null && hasOthers));

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(value) => {
        if (!busy) onOpenChange(value);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="k-shade" />
        <PanelContent
          className="k-panel modal associate-modal"
          aria-busy={busy}
        >
          <header>
            <div className="min-w-0">
              <Dialog.Title className="k-subtitle k-wrap">
                <ListMusic />
                {t(
                  mode === 'create'
                    ? 'workspace.createPlaylist'
                    : 'library.playlistAssociation.title'
                )}
              </Dialog.Title>
              <Dialog.Description className="mt-2 k-muted wrap-anywhere">
                {dialogDescription}
              </Dialog.Description>
            </div>
            <Dialog.Close
              className="k-icon"
              aria-label={t('common.actions.close')}
              disabled={busy}
            >
              <X />
            </Dialog.Close>
          </header>
          {mode === 'select' ? (
            <>
              <div className="k-search">
                <Search />
                <input
                  type="search"
                  placeholder={t('workspace.findPlaylist')}
                  aria-label={t('workspace.findPlaylist')}
                  disabled={busy}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                {search && (
                  <button
                    className="k-icon"
                    onClick={() => setSearch('')}
                    aria-label={t('workspace.clearSearch')}
                  >
                    <X />
                  </button>
                )}
              </div>
              <div className="associate-options">
                {filteredPlaylists.map((playlist) => (
                  <button
                    type="button"
                    key={playlist.id}
                    aria-pressed={playlist.id === selectedId}
                    onClick={() => {
                      setMoveTo(undefined);
                      setSelectedId(playlist.id);
                    }}
                    disabled={busy}
                  >
                    <ListMusic />
                    <span>
                      <strong>{playlist.name}</strong>
                      <small>
                        {playlist.itemIds.length}{' '}
                        {t('manager.media').toLowerCase()}
                      </small>
                    </span>
                    {playlist.id === selectedId ? <Check /> : <ChevronRight />}
                  </button>
                ))}
                {!filteredPlaylists.length && !!search && (
                  <p role="status" className="k-muted">
                    {t('library.playlistAssociation.noResults')}
                  </p>
                )}
                <button
                  type="button"
                  aria-label={t('library.playlistAssociation.noneOption')}
                  aria-pressed={selectedId === null}
                  disabled={busy}
                  onClick={() => {
                    setMoveTo(undefined);
                    setSelectedId(null);
                  }}
                >
                  <ListMinus />
                  <span>
                    <strong>
                      {t('library.playlistAssociation.noneOption')}
                    </strong>
                    <small>{t('organize.unassign')}</small>
                  </span>
                  {selectedId === null ? <Check /> : <ChevronRight />}
                </button>
              </div>
              {hasOthers && selectedId !== undefined && (
                <PlaylistScope
                  busy={busy}
                  others={others}
                  moving={moving}
                  clearing={!selectedId}
                  onMove={(move) =>
                    setMoveTo((move && selectedId) || undefined)
                  }
                />
              )}
              <div>
                <button
                  type="button"
                  className="k-button quiet"
                  disabled={busy}
                  onClick={() => {
                    setMode('create');
                    setError(null);
                  }}
                >
                  <Plus />
                  {t('library.playlistAssociation.createButton')}
                </button>
              </div>
            </>
          ) : (
            <form
              id="create-playlist"
              onSubmit={(event) => {
                event.preventDefault();
                void handleCreate();
              }}
            >
              <label>
                {t('library.playlistAssociation.createNameLabel')}
                <span className="k-field">
                  <ListPlus />
                  <input
                    autoFocus
                    required
                    value={creatingName}
                    disabled={busy}
                    placeholder={t(
                      'library.playlistAssociation.createPlaceholder'
                    )}
                    onChange={(e) => setCreatingName(e.target.value)}
                  />
                </span>
              </label>
            </form>
          )}
          <p className="k-muted k-text">{t('workspace.playlistHelp')}</p>
          {error && (
            <p className="pref-warning" role="alert">
              {error}
            </p>
          )}
          <footer>
            {mode === 'select' ? (
              <>
                <Dialog.Close className="k-button" disabled={busy}>
                  {t('common.actions.cancel')}
                </Dialog.Close>
                <button
                  type="button"
                  className="k-button primary"
                  disabled={busy || !hasChanges}
                  onClick={() => void handleConfirm()}
                >
                  <Check />
                  {t('common.actions.confirm')}
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  disabled={busy}
                  className="k-button"
                  onClick={() => {
                    setMode('select');
                    setError(null);
                  }}
                >
                  {t('library.playlistAssociation.back')}
                </button>
                <button
                  type="submit"
                  form="create-playlist"
                  className="k-button primary"
                  disabled={busy || !creatingName.trim()}
                >
                  <Plus />
                  {t('library.playlistAssociation.createAction')}
                </button>
              </>
            )}
          </footer>
        </PanelContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
