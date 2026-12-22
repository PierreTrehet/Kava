import { PanelContent } from '@/components/dialogs/PanelContent';
import { useEffect, useEffectEvent, useMemo, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  ArrowRight,
  Check,
  ChevronRight,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Plus,
  Search,
  X
} from 'lucide-react';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import type { DefaultDownloadPaths, LibraryFolder } from '@/lib/ipc';
import { isTauriApp } from '@/lib/tauri';
import { SelectionFiles, type FileSummary } from './SelectionFiles';
import { searchText } from '@/lib/mediaFormat';
import {
  composeFolderPath,
  isFolderNameValid,
  isAbsoluteFolderPath
} from '@/utils/folderPath';
import { useTranslation } from 'react-i18next';

type FolderAssociationDialogProps = {
  open: boolean;
  onOpenChange: (value: boolean) => void;
  folders: LibraryFolder[];
  currentFolderId: string | null | undefined;
  itemTitle?: string;
  itemKind: 'audio' | 'video' | 'mixed';
  itemCount?: number;
  files: FileSummary[];
  defaultPaths?: DefaultDownloadPaths | null;
  onConfirm: (
    folderId: string | null,
    reportProgress: (count: number) => void
  ) => Promise<void>;
  onCreate: (payload: {
    name: string;
    kind: 'audio' | 'video' | 'mixed';
    path: string;
  }) => Promise<LibraryFolder>;
};

export function FolderAssociationDialog({
  open,
  onOpenChange,
  folders,
  currentFolderId,
  itemTitle,
  itemKind,
  itemCount,
  files,
  defaultPaths,
  onConfirm,
  onCreate
}: FolderAssociationDialogProps) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<'select' | 'create' | 'review'>('select');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null | undefined>(
    currentFolderId
  );
  const [busy, setBusy] = useState(false);
  const [processed, setProcessed] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [createName, setCreateName] = useState('');
  const [createBasePath, setCreateBasePath] = useState('');

  // A native update can change the selection while confirmation is in flight.
  // Finishing a create request must not reset the newly selected destination.
  const isPending = useEffectEvent(() => busy);
  useEffect(() => {
    if (!open || isPending()) {
      return;
    }
    setMode('select');
    setProcessed(null);
    setBusy(false);
    setError(null);
    setSearch('');
    setSelectedId(currentFolderId);
    const fallback =
      itemKind === 'audio'
        ? defaultPaths?.audio
        : itemKind === 'video'
          ? defaultPaths?.video
          : (defaultPaths?.audio ?? defaultPaths?.video);
    setCreateBasePath(fallback ?? '');
    setCreateName('');
  }, [open, currentFolderId, itemKind, defaultPaths]);

  const compatibility = useMemo(() => {
    if (itemKind === 'audio') {
      return new Set<LibraryFolder['kind']>(['audio', 'mixed']);
    }
    if (itemKind === 'video') {
      return new Set<LibraryFolder['kind']>(['video', 'mixed']);
    }
    return new Set<LibraryFolder['kind']>(['mixed']);
  }, [itemKind]);

  const filteredFolders = useMemo(() => {
    const term = searchText(search);
    return folders.filter((folder) => {
      if (!compatibility.has(folder.kind)) {
        return false;
      }
      if (!term) {
        return true;
      }
      const haystack = searchText(folder.name + ' ' + folder.path);
      return haystack.includes(term);
    });
  }, [compatibility, folders, search]);

  const handleConfirm = async () => {
    if (
      busy ||
      selectedId === undefined ||
      mode !== 'review' ||
      (selectedId &&
        !folders.some((f) => f.id === selectedId && compatibility.has(f.kind)))
    ) {
      return;
    }
    setBusy(true);
    setProcessed(0);
    setError(null);
    try {
      await onConfirm(selectedId, setProcessed);
      onOpenChange(false);
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : t('library.folderAssociation.errors.generic');
      setError(message);
    } finally {
      setBusy(false);
    }
  };

  const previewPath = useMemo(
    () => composeFolderPath(createBasePath, createName).finalPath,
    [createBasePath, createName]
  );

  const handleCreate = async () => {
    if (busy) {
      return;
    }
    const sanitizedName = createName.trim();
    if (!isFolderNameValid(sanitizedName)) {
      setError(t('workspace.invalidName'));
      return;
    }
    const basePath = createBasePath.trim();
    if (!isAbsoluteFolderPath(basePath)) {
      setError(
        t(
          basePath
            ? 'panels.invalidPath'
            : 'library.folderAssociation.errors.pathRequired'
        )
      );
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { finalPath, sanitizedName: finalName } = composeFolderPath(
        basePath,
        sanitizedName
      );
      const record = await onCreate({
        name: finalName,
        kind: 'mixed',
        path: finalPath
      });
      setSelectedId(record.id);
      setMode('select');
      setCreateName('');
      setSearch('');
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : t('library.folderAssociation.errors.createFailed');
      setError(message);
    } finally {
      setBusy(false);
    }
  };

  const dialogDescription = useMemo(() => {
    if (itemCount && itemCount > 1) {
      return t('library.folderAssociation.descriptionWithItems', {
        count: itemCount
      });
    }
    if (itemTitle) {
      return t('library.folderAssociation.descriptionWithItem', {
        title: itemTitle
      });
    }
    return t('library.folderAssociation.description');
  }, [itemCount, itemTitle, t]);

  const handleBrowse = async () => {
    try {
      if (!isTauriApp()) {
        setError(t('workspace.nativeBrowse'));
        document.getElementById('associate-base')?.focus();
        return;
      }
      const selected = await openDialog({
        directory: true,
        multiple: false
      });
      if (!selected) {
        return;
      }
      if (typeof selected === 'string') {
        setCreateBasePath(selected);
      }
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : t('library.folderAssociation.errors.browseFailed');
      setError(message);
    }
  };

  const hasChanges = selectedId !== undefined && selectedId !== currentFolderId;
  const destinations = selectedId
    ? [folders.find((folder) => folder.id === selectedId)?.path]
    : itemKind === 'mixed'
      ? [defaultPaths?.audio, defaultPaths?.video]
      : [defaultPaths?.[itemKind]];

  const review = mode === 'review';
  const create = mode === 'create';
  const pending = busy && review;
  const paths = Array.from(new Set(destinations.filter(Boolean)));
  const valid = hasChanges && !!paths.length && destinations.every(Boolean);
  const back = () => {
    setMode('select');
    setError(null);
    setProcessed(null);
  };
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
          className={
            'k-panel modal associate-modal' + (review ? ' review-modal' : '')
          }
          aria-busy={busy}
        >
          <header>
            <div className="min-w-0">
              <Dialog.Title className="k-subtitle k-wrap">
                <FolderPlus />
                {pending
                  ? t('organize.moving')
                  : review
                    ? t('organize.confirm', { count: files.length })
                    : t(
                        create
                          ? 'library.folderManager.createSection.title'
                          : 'library.folderAssociation.title'
                      )}
              </Dialog.Title>
              <Dialog.Description className="mt-2 k-muted wrap-anywhere">
                {review ? t('manager.moveFilesInfo') : dialogDescription}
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
          {review ? (
            <>
              {!pending && <SelectionFiles items={files} />}
              <div className="k-info">
                <FolderOpen />
                <div className="min-w-0">
                  <strong>{t('workspace.destination')}</strong>
                  {paths.map((path) => (
                    <p className="wrap-anywhere" dir="ltr" key={path}>
                      {path}
                    </p>
                  ))}
                </div>
              </div>
              {processed !== null && (
                <div role="status">
                  <progress
                    value={processed}
                    max={files.length}
                    className="w-full h-2 accent-emerald"
                  />
                  <div className="k-line">
                    <span>
                      {t('manager.filesMoved', {
                        done: processed,
                        total: files.length
                      })}
                    </span>
                    {pending && (
                      <span className="truncate">
                        {files[processed]?.title}
                      </span>
                    )}
                  </div>
                </div>
              )}
            </>
          ) : create ? (
            <form
              id="create-folder"
              onSubmit={(event) => {
                event.preventDefault();
                void handleCreate();
              }}
            >
              <label>
                {t('library.folderAssociation.create.nameLabel')}
                <span className="k-field">
                  <FolderPlus />
                  <input
                    disabled={busy}
                    value={createName}
                    onChange={(e) => setCreateName(e.target.value)}
                    placeholder={t(
                      'library.folderAssociation.create.namePlaceholder'
                    )}
                    required
                    autoFocus
                  />
                </span>
              </label>
              <label htmlFor="associate-base">
                {t('library.folderAssociation.create.baseLabel')}
              </label>
              <div className="k-line">
                <div className="k-field flex-1">
                  <Folder />
                  <input
                    id="associate-base"
                    disabled={busy}
                    value={createBasePath}
                    dir="ltr"
                    onChange={(e) => setCreateBasePath(e.target.value)}
                    required
                  />
                </div>
                <button
                  type="button"
                  className="k-button"
                  disabled={busy}
                  onClick={handleBrowse}
                >
                  <FolderOpen />
                  {t('settings.downloads.browse')}
                </button>
              </div>
              {createBasePath && !isAbsoluteFolderPath(createBasePath) ? (
                <p role="alert" className="pref-warning">
                  {t('panels.invalidPath')}
                </p>
              ) : (
                createBasePath &&
                createName.trim() &&
                (!isFolderNameValid(createName) ? (
                  <p role="alert" className="pref-warning">
                    {t('workspace.invalidName')}
                  </p>
                ) : (
                  <p className="k-info wrap-anywhere">
                    {t('library.folderAssociation.create.preview', {
                      path: previewPath
                    })}
                  </p>
                ))
              )}
            </form>
          ) : (
            <>
              <div className="k-search">
                <Search />
                <input
                  type="search"
                  aria-label={t('workspace.findFolder')}
                  placeholder={t('workspace.findFolder')}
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
                {filteredFolders.map((folder) => (
                  <button
                    key={folder.id}
                    type="button"
                    aria-pressed={selectedId === folder.id}
                    onClick={() => setSelectedId(folder.id)}
                  >
                    <Folder />
                    <span>
                      <strong>{folder.name}</strong>
                      <small dir="ltr">{folder.path}</small>
                    </span>
                    {selectedId === folder.id ? <Check /> : <ChevronRight />}
                  </button>
                ))}
                {!filteredFolders.length && (
                  <p role="status" className="k-muted k-text">
                    {t(
                      search
                        ? 'manager.noResult'
                        : 'library.folderAssociation.emptyMessage'
                    )}
                  </p>
                )}
                <button
                  type="button"
                  aria-label={t('library.folderAssociation.defaultOption')}
                  aria-pressed={selectedId === null}
                  onClick={() => setSelectedId(null)}
                >
                  <HardDrive />
                  <span>
                    <strong>
                      {t('library.folderAssociation.defaultOption')}
                    </strong>
                    <small>{t('preferences.paths')}</small>
                  </span>
                  {selectedId === null ? <Check /> : <ChevronRight />}
                </button>
              </div>
              <div>
                <button
                  type="button"
                  className="k-button quiet"
                  onClick={() => {
                    setMode('create');
                    setError(null);
                  }}
                >
                  <Plus />
                  {t('library.folderAssociation.createButton')}
                </button>
              </div>
              <p className="k-muted k-text">{t('organize.review')}</p>
            </>
          )}
          {error && (
            <p role="alert" className="pref-warning wrap-anywhere">
              {error}
            </p>
          )}
          <footer>
            {(create || review) && (
              <button
                type="button"
                className="k-button quiet me-auto"
                disabled={busy}
                onClick={back}
              >
                {t('library.folderAssociation.create.back')}
              </button>
            )}
            <Dialog.Close className="k-button" disabled={busy}>
              {t('common.actions.cancel')}
            </Dialog.Close>
            {create ? (
              <button
                className="k-button primary"
                form="create-folder"
                type="submit"
                disabled={
                  busy ||
                  !isFolderNameValid(createName) ||
                  !isAbsoluteFolderPath(createBasePath)
                }
              >
                <Plus />
                {t('library.folderAssociation.create.action')}
              </button>
            ) : review ? (
              <button
                type="button"
                className="k-button primary"
                disabled={busy || !valid}
                onClick={handleConfirm}
              >
                <FolderOpen />
                {t('manager.moveFile')}
              </button>
            ) : (
              <button
                type="button"
                className="k-button primary"
                disabled={!valid}
                onClick={() => {
                  setMode('review');
                  setError(null);
                }}
              >
                <ArrowRight />
                {t('organize.continue')}
              </button>
            )}
          </footer>
        </PanelContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
