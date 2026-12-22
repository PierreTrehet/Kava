import { PanelContent } from '@/components/dialogs/PanelContent';
import { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import {
  Folder,
  FolderCheck,
  Film,
  Music,
  Library,
  RotateCcw,
  Pencil,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Save,
  Trash2,
  X
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { CollectionEditor } from '@/pages/Library/CollectionBrowser';
import type {
  DefaultDownloadPaths,
  LibraryFolder,
  CreateLibraryFolderPayload,
  UpdateLibraryFolderPayload
} from '@/lib/ipc';
import {
  composeFolderPath,
  isFolderNameValid,
  isAbsoluteFolderPath
} from '@/utils/folderPath';
import { isTauriApp } from '@/lib/tauri';

type Props = {
  editor?: Extract<CollectionEditor, { kind: 'folder' }>;
  onClose: () => void;
  defaultPaths?: DefaultDownloadPaths | null;
  onCreate: (payload: CreateLibraryFolderPayload) => Promise<LibraryFolder>;
  onUpdate: (payload: UpdateLibraryFolderPayload) => Promise<LibraryFolder>;
  onDelete: (id: string) => Promise<void>;
};

export function FolderManagerDialog({
  editor,
  onClose,
  defaultPaths,
  onCreate,
  onUpdate,
  onDelete
}: Props) {
  const { t } = useTranslation();
  const remove = Boolean(editor?.remove);
  const [name, setName] = useState(editor?.entry.name ?? '');
  const [kind, setKind] = useState<LibraryFolder['kind']>(
    editor?.entry.kind ?? 'mixed'
  );
  const [input, setInput] = useState(editor?.entry.path);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const base =
    input ??
    (kind === 'video' ? defaultPaths?.video : defaultPaths?.audio) ??
    '';
  // Editing a display name must never redirect a folder or create a sibling.
  const path = editor
    ? base.trim()
    : base.trim() && name.trim()
      ? composeFolderPath(base.trim(), name.trim()).finalPath
      : '';
  const invalidName = !isFolderNameValid(name, Boolean(editor));
  const badPath = editor?.entry.path !== base && !isAbsoluteFolderPath(base);
  const categoryIcons = { mixed: Library, audio: Music, video: Film };
  const title = remove
    ? t('library.folderManager.delete.title')
    : editor
      ? t('library.folderManager.actions.edit')
      : t('library.folderManager.createSection.title');
  const choose = async () => {
    setError('');
    if (!isTauriApp()) {
      document.getElementById('folder-path')?.focus();
      setError(t('workspace.nativeBrowse'));
      return;
    }
    try {
      const folder = await openDialog({
        directory: true,
        multiple: false,
        defaultPath: base || undefined
      });
      if (typeof folder === 'string') setInput(folder);
    } catch {
      setError(t('manager.actionFailed'));
    }
  };
  const save = async () => {
    if (busy || (!remove && (invalidName || badPath || !path))) return;
    setBusy(true);
    setError('');
    try {
      if (editor?.remove) await onDelete(editor.entry.id);
      else if (editor)
        await onUpdate({ id: editor.entry.id, name: name.trim(), kind, path });
      else await onCreate({ name: name.trim(), kind, path });
      onClose();
    } catch (err) {
      setBusy(false);
      setError(err instanceof Error ? err.message : t('manager.saveFailed'));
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
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            document
              .getElementById(remove ? 'folder-cancel' : 'folder-name')
              ?.focus();
          }}
        >
          <header>
            <div>
              <Dialog.Title className="k-wrap k-subtitle">
                {remove ? <Trash2 /> : editor ? <Pencil /> : <FolderPlus />}
                {title}
              </Dialog.Title>
              <Dialog.Description className="k-muted mt-3">
                {t(
                  remove
                    ? 'library.folderManager.delete.description'
                    : editor
                      ? 'workspace.folderEdit'
                      : 'workspace.folderIntro'
                )}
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
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            {!remove && (
              <>
                <label className="grid gap-2 font-bold">
                  {t('library.folderManager.createSection.nameLabel')}
                  <span className="k-field">
                    <Folder />
                    <input
                      id="folder-name"
                      placeholder={t(
                        'library.folderManager.createSection.namePlaceholder'
                      )}
                      aria-describedby={
                        name && invalidName ? 'bad-folder-name' : undefined
                      }
                      value={name}
                      required
                      autoComplete="off"
                      disabled={busy}
                      onChange={(e) => setName(e.target.value)}
                      aria-invalid={Boolean(name.trim() && invalidName)}
                    />
                  </span>
                  {Boolean(name.trim() && invalidName) && (
                    <small
                      className="text-coral"
                      id="bad-folder-name"
                      role="alert"
                    >
                      {t('workspace.invalidName')}
                    </small>
                  )}
                </label>
                <div className="grid gap-2">
                  <span className="font-bold" id="folder-kind">
                    {t('panels.folderKind')}
                  </span>
                  <div
                    role="group"
                    className="choice-cards"
                    aria-labelledby="folder-kind"
                  >
                    {(['mixed', 'audio', 'video'] as const).map((id) => {
                      const TypeIcon = categoryIcons[id];
                      return (
                        <button
                          type="button"
                          key={id}
                          onClick={() => setKind(id)}
                          disabled={busy}
                          aria-pressed={kind === id}
                        >
                          <TypeIcon aria-hidden />
                          {t('library.folderManager.kind.' + id)}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="grid gap-2">
                  <div className="k-line">
                    <label htmlFor="folder-path" className="font-bold">
                      {t(
                        editor
                          ? 'common.labels.path'
                          : 'library.folderManager.createSection.baseLabel'
                      )}
                    </label>
                    {!editor && input !== undefined && defaultPaths && (
                      <button
                        type="button"
                        className="panel-text-action"
                        disabled={busy}
                        onClick={() => setInput(undefined)}
                      >
                        <RotateCcw />
                        {t('panels.defaultPath')}
                      </button>
                    )}
                  </div>
                  <div className="k-wrap">
                    <label className="k-field flex-1">
                      <HardDrive />
                      <input
                        id="folder-path"
                        dir="ltr"
                        aria-invalid={!!base && badPath}
                        aria-describedby={
                          !!base && badPath ? 'bad-folder-path' : undefined
                        }
                        required
                        disabled={busy}
                        value={base}
                        onChange={(e) => setInput(e.target.value)}
                      />
                    </label>
                    <button
                      type="button"
                      className="k-button"
                      disabled={busy}
                      onClick={() => void choose()}
                    >
                      <FolderOpen />
                      {t('library.folderManager.createSection.browse')}
                    </button>
                  </div>
                  {base && badPath && (
                    <small
                      className="text-coral"
                      id="bad-folder-path"
                      role="alert"
                    >
                      {t('panels.invalidPath')}
                    </small>
                  )}
                </div>
              </>
            )}
            {(remove || (!editor && !invalidName && !badPath && path)) && (
              <div className="k-info folder-result" role="status">
                <FolderCheck />
                <div className="min-w-0">
                  <strong>{remove ? name : t('workspace.destination')}</strong>
                  <p className="mt-1 wrap-anywhere font-medium" dir="auto">
                    {path || base || '—'}
                  </p>
                </div>
              </div>
            )}
            {error && (
              <p role="alert" className="text-coral">
                {error}
              </p>
            )}
            <div className="panel-actions">
              <Dialog.Close
                type="button"
                className="k-button"
                id="folder-cancel"
                disabled={busy}
              >
                {t('common.actions.cancel')}
              </Dialog.Close>
              <button
                type="submit"
                className={remove ? 'k-button danger' : 'k-button primary'}
                disabled={
                  busy || (!remove && (invalidName || badPath || !path))
                }
              >
                {remove ? <Trash2 /> : editor ? <Save /> : <FolderPlus />}
                {t(
                  remove
                    ? 'library.folderManager.actions.delete'
                    : editor
                      ? 'common.actions.save'
                      : 'library.folderManager.createSection.title'
                )}
              </button>
            </div>
          </form>
        </PanelContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
