import { useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { open as openDialog } from "@tauri-apps/api/dialog";
import { FolderOpen, FolderPlus, Pencil, Save, Trash2, X, ExternalLink } from "lucide-react";
import type { DefaultDownloadPaths, LibraryFolder } from "@/lib/ipc";
import { composeFolderPath, deriveBasePath, sanitizeFolderName, splitFolderPath } from "@/utils/folderPath";
import { cn } from "@/lib/cn";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

type FolderManagerDialogProps = {
  open: boolean;
  onOpenChange: (value: boolean) => void;
  folders: LibraryFolder[];
  defaultPaths?: DefaultDownloadPaths | null;
  onCreate: (payload: { name: string; kind: "audio" | "video" | "mixed"; path: string }) => Promise<LibraryFolder>;
  onUpdate: (payload: { id: string; name: string; kind: "audio" | "video" | "mixed"; path: string }) => Promise<LibraryFolder>;
  onDelete: (id: string) => Promise<void>;
  onOpenFolder?: (path: string) => Promise<void>;
};


export function FolderManagerDialog({
  open,
  onOpenChange,
  folders,
  defaultPaths,
  onCreate,
  onUpdate,
  onDelete,
  onOpenFolder
}: FolderManagerDialogProps) {
  const { t } = useTranslation();
  const translateKind = (kind: "audio" | "video" | "mixed") => t(`library.folderManager.kind.${kind}`);
  const [createName, setCreateName] = useState("");
  const [createBasePath, setCreateBasePath] = useState("");
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editKind, setEditKind] = useState<"audio" | "video" | "mixed">("mixed");
  const [editBasePath, setEditBasePath] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [folderToDelete, setFolderToDelete] = useState<LibraryFolder | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setCreateName("");
      setCreateBasePath(defaultPaths?.audio ?? "");
      setCreateError(null);
      setCreateBusy(false);
      setEditingId(null);
      setEditError(null);
    } else {
      setCreateBasePath(defaultPaths?.audio ?? "");
    }
  }, [open, defaultPaths]);

  const createPreview = useMemo(
    () => composeFolderPath(createBasePath, createName).finalPath,
    [createBasePath, createName]
  );

  const sortedFolders = useMemo(() => {
    return [...folders].sort((a, b) => a.path.localeCompare(b.path));
  }, [folders]);

  const handleCreate = async () => {
    if (createBusy) {
      return;
    }
    const sanitizedName = sanitizeFolderName(createName);
    if (!sanitizedName) {
      setCreateError(t("library.folderManager.errors.nameRequired"));
      return;
    }
    const basePath = createBasePath.trim();
    if (!basePath) {
      setCreateError(t("library.folderManager.errors.baseRequired"));
      return;
    }
    const { finalPath, sanitizedName: finalName } = composeFolderPath(basePath, sanitizedName);
    setCreateBusy(true);
    setCreateError(null);
    try {
      await onCreate({ name: finalName, kind: "mixed", path: finalPath });
      setCreateName("");
    } catch (err) {
      const message = err instanceof Error ? err.message : t("library.folderManager.errors.createFailed");
      setCreateError(message);
    } finally {
      setCreateBusy(false);
    }
  };

  const startEditing = (folder: LibraryFolder) => {
    const { basePath, leaf } = deriveBasePath(folder.path);
    setEditingId(folder.id);
    setEditName(folder.name || leaf);
    setEditKind(folder.kind as "audio" | "video" | "mixed");
    setEditBasePath(basePath || (folder.kind === "audio" ? defaultPaths?.audio ?? "" : defaultPaths?.video ?? ""));
    setEditError(null);
  };

  const editPreview = useMemo(() => composeFolderPath(editBasePath, editName).finalPath, [editBasePath, editName]);

  const handleUpdate = async () => {
    if (!editingId || editBusy) {
      return;
    }
    const sanitizedName = sanitizeFolderName(editName);
    if (!sanitizedName) {
      setEditError(t("library.folderManager.errors.nameRequired"));
      return;
    }
    const basePath = editBasePath.trim();
    if (!basePath) {
      setEditError(t("library.folderManager.errors.baseRequired"));
      return;
    }
    const { finalPath, sanitizedName: finalName } = composeFolderPath(basePath, sanitizedName);
    setEditBusy(true);
    setEditError(null);
    try {
      await onUpdate({ id: editingId, name: finalName, kind: editKind, path: finalPath });
      setEditingId(null);
    } catch (err) {
      const message = err instanceof Error ? err.message : t("library.folderManager.errors.updateFailed");
      setEditError(message);
    } finally {
      setEditBusy(false);
    }
  };

  const requestDelete = (folder: LibraryFolder) => {
    if (deletingId) {
      return;
    }
    setFolderToDelete(folder);
    setDeleteError(null);
  };

  const cancelDelete = () => {
    if (deletingId) {
      return;
    }
    setFolderToDelete(null);
    setDeleteError(null);
  };

  const confirmDelete = async () => {
    if (!folderToDelete) {
      return;
    }
    setDeletingId(folderToDelete.id);
    setDeleteError(null);
    try {
      await onDelete(folderToDelete.id);
      if (editingId === folderToDelete.id) {
        setEditingId(null);
        setEditError(null);
      }
      setFolderToDelete(null);
    } catch (err) {
      const message = err instanceof Error ? err.message : t("library.folderManager.errors.deleteFailed");
      setDeleteError(message);
    } finally {
      setDeletingId(null);
    }
  };

  const deleteDialog =
    typeof document !== "undefined" && folderToDelete
      ? createPortal(
          <div
            className="fixed inset-0 z-[999] flex items-center justify-center bg-black/30 backdrop-blur-sm"
            onClick={cancelDelete}
          >
            <div
              className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl"
              role="dialog"
              aria-modal="true"
              aria-labelledby="folder-delete-title"
              onClick={(event) => event.stopPropagation()}
            >
              <h3 id="folder-delete-title" className="text-xl font-semibold text-ink">
                {t("library.folderManager.delete.title")}
              </h3>
              <p className="mt-3 text-sm text-ink/70">{t("library.folderManager.delete.description")}</p>
              {deleteError ? <p className="mt-3 text-sm text-coral">{deleteError}</p> : null}
              <div className="mt-6 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={cancelDelete}
                  className="rounded-full border border-emerald/30 px-4 py-2 text-sm font-semibold text-emerald transition hover:border-emerald/50 hover:bg-mint/20 disabled:opacity-60"
                  disabled={Boolean(deletingId)}
                >
                  {t("common.actions.cancel")}
                </button>
                <button
                  type="button"
                  onClick={confirmDelete}
                  className="rounded-full bg-coral px-4 py-2 text-sm font-semibold text-white transition hover:bg-coral/90 disabled:opacity-60"
                  disabled={Boolean(deletingId)}
                >
                  {t("common.actions.delete")}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )
      : null;

  return (
    <>
      <Dialog.Root modal={!folderToDelete} open={open} onOpenChange={onOpenChange}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-40 bg-black/25 backdrop-blur-sm" />
          <Dialog.Content
            className={cn(
              "fixed left-1/2 top-1/2 z-50 w-full max-w-3xl -translate-x-1/2 -translate-y-1/2 rounded-[32px] bg-white shadow-2xl focus:outline-none",
              folderToDelete ? "pointer-events-none" : ""
            )}
          >
            <div className="flex flex-col max-h-[80vh]">
              <header className="flex items-start justify-between gap-4 border-b border-emerald/10 px-6 py-4">
                <div>
                  <Dialog.Title className="text-2xl font-semibold text-ink">{t("library.folderManager.title")}</Dialog.Title>
                  <Dialog.Description className="text-sm text-ink/60">
                    {t("library.folderManager.description")}
                  </Dialog.Description>
                </div>
                <Dialog.Close
                  className="rounded-full bg-mint/30 p-2 text-emerald transition hover:bg-mint/50"
                  aria-label={t("common.actions.close")}
                >
                  <X className="h-4 w-4" strokeWidth={2.5} />
                </Dialog.Close>
              </header>

            <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
              <section className="rounded-2xl border border-emerald/20 bg-mint/20 p-4">
                <h3 className="text-sm font-semibold text-ink">{t("library.folderManager.createSection.title")}</h3>
                <label className="mt-3 flex flex-col gap-1 text-sm text-ink">
                  {t("library.folderManager.createSection.nameLabel")}
                  <input
                    value={createName}
                    onChange={(event) => setCreateName(event.target.value)}
                    placeholder={t("library.folderManager.createSection.namePlaceholder")}
                    className="rounded-xl border border-emerald/30 bg-white px-3 py-2 text-sm text-ink outline-none transition focus:border-emerald/50 focus:ring-2 focus:ring-emerald/20"
                  />
                </label>
                <label className="mt-3 flex flex-col gap-1 text-sm text-ink">
                  {t("library.folderManager.createSection.baseLabel")}
                  <div className="flex items-center gap-2">
                    <input
                      value={createBasePath}
                      onChange={(event) => setCreateBasePath(event.target.value)}
                      placeholder={defaultPaths?.audio ?? t("library.folderManager.createSection.basePlaceholder")}
                      className="flex-1 rounded-xl border border-emerald/30 bg-white px-3 py-2 text-sm text-ink outline-none transition focus:border-emerald/50 focus:ring-2 focus:ring-emerald/20"
                    />
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          const selected = await openDialog({
                            directory: true,
                            multiple: false
                          });
                          if (!selected) {
                            return;
                          }
                          if (typeof selected === "string") {
                            setCreateBasePath(selected);
                          }
                        } catch (err) {
                          const message = err instanceof Error ? err.message : t("library.folderManager.errors.browseFailed");
                          setCreateError(message);
                        }
                      }}
                      className="rounded-full border border-emerald/40 px-4 py-2 text-sm font-semibold text-emerald transition hover:border-emerald/60 hover:bg-mint/20"
                    >
                      {t("library.folderManager.createSection.browse")}
                    </button>
                  </div>
                </label>
                <p className="mt-2 rounded-xl border border-dashed border-emerald/30 bg-white px-3 py-2 text-xs text-emerald/70">
                  {t("library.folderManager.createSection.preview", { path: createPreview })}
                </p>
                {createError ? <p className="mt-2 text-sm text-coral">{createError}</p> : null}
                <div className="mt-3 flex justify-end">
                  <button
                    type="button"
                    onClick={handleCreate}
                    className="inline-flex items-center gap-2 rounded-full bg-emerald px-5 py-2 text-sm font-semibold text-white transition hover:bg-emerald/90 disabled:opacity-60"
                    disabled={createBusy}
                  >
                    <FolderPlus className="h-4 w-4" strokeWidth={2.2} />
                    {t("library.folderManager.createSection.action")}
                  </button>
                </div>
              </section>

              <section className="space-y-3">
                <header className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-ink">{t("library.folderManager.list.title")}</h3>
                  <span className="text-xs text-emerald/60">
                    {t("library.folderManager.list.count", { count: folders.length })}
                  </span>
                </header>
                {folders.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-emerald/25 bg-mint/20 px-4 py-8 text-center text-sm text-emerald/70">
                    {t("library.folderManager.list.empty")}
                  </div>
                ) : (
                  <div className="space-y-3">
                    {sortedFolders.map((folder) => {
                      const segments = splitFolderPath(folder.path);
                      const depth = Math.max(0, segments.length - 1);
                      const isEditing = editingId === folder.id;
                      return (
                        <div
                          key={folder.id}
                          className="rounded-2xl border border-emerald/15 bg-white p-4 shadow-soft"
                          style={{ paddingLeft: depth * 12 + 16 }}
                        >
                          {isEditing ? (
                            <div className="space-y-3">
                              <div className="flex items-center justify-between gap-2">
                                <h4 className="text-sm font-semibold text-ink">
                                  {t("library.folderManager.edit.title", { name: folder.name })}
                                </h4>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingId(null);
                                    setEditError(null);
                                  }}
                                  className="rounded-full border border-emerald/30 px-3 py-1 text-xs font-semibold text-emerald transition hover:border-emerald/50 hover:bg-mint/20"
                                >
                                  {t("common.actions.cancel")}
                                </button>
                              </div>
                              <label className="flex flex-col gap-1 text-sm text-ink">
                                {t("library.folderManager.edit.nameLabel")}
                                <input
                                  value={editName}
                                  onChange={(event) => setEditName(event.target.value)}
                                  className="rounded-xl border border-emerald/30 bg-white px-3 py-2 text-sm text-ink outline-none transition focus:border-emerald/50 focus:ring-2 focus:ring-emerald/20"
                                />
                              </label>
                              <label className="flex flex-col gap-1 text-sm text-ink">
                                {t("library.folderManager.edit.baseLabel")}
                                <input
                                  value={editBasePath}
                                  onChange={(event) => setEditBasePath(event.target.value)}
                                  className="rounded-xl border border-emerald/30 bg-white px-3 py-2 text-sm text-ink outline-none transition focus:border-emerald/50 focus:ring-2 focus:ring-emerald/20"
                                />
                              </label>
                              <p className="rounded-xl border border-dashed border-emerald/20 bg-mint/20 px-3 py-2 text-xs text-emerald/70">
                                {t("library.folderManager.edit.preview", { path: editPreview })}
                              </p>
                              {editError ? <p className="text-sm text-coral">{editError}</p> : null}
                              <div className="flex items-center justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={handleUpdate}
                                  className="inline-flex items-center gap-2 rounded-full bg-emerald px-4 py-2 text-sm font-semibold text-white transition hover:bg-emerald/90 disabled:opacity-60"
                                  disabled={editBusy}
                                >
                                  <Save className="h-4 w-4" strokeWidth={2.2} />
                                  {t("common.actions.save")}
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="flex flex-col gap-3">
                              <div className="flex items-start justify-between gap-3">
                                <div>
                                  <p className="text-sm font-semibold text-ink">{folder.name}</p>
                                  <p className="text-xs uppercase tracking-wide text-emerald/50">
                                    {`${translateKind(folder.kind as "audio" | "video" | "mixed")} · ${folder.path}`}
                                  </p>
                                </div>
                                <div className="flex items-center gap-2">
                                  {onOpenFolder ? (
                                    <button
                                      type="button"
                                      onClick={() => onOpenFolder(folder.path)}
                                      className="rounded-full border border-emerald/30 p-2 text-emerald transition hover:border-emerald/50 hover:bg-mint/20"
                                      aria-label={t("library.folderManager.actions.open")}
                                    >
                                      <ExternalLink className="h-4 w-4" strokeWidth={2.2} />
                                    </button>
                                  ) : null}
                                  <button
                                    type="button"
                                    onClick={() => startEditing(folder)}
                                    className="rounded-full border border-emerald/30 p-2 text-emerald transition hover:border-emerald/50 hover:bg-mint/20"
                                    aria-label={t("library.folderManager.actions.edit")}
                                  >
                                    <Pencil className="h-4 w-4" strokeWidth={2.2} />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => requestDelete(folder)}
                                    className="rounded-full border border-coral/40 p-2 text-coral transition hover:border-coral/60 hover:bg-coral/10"
                                    aria-label={t("library.folderManager.actions.delete")}
                                    disabled={deletingId === folder.id}
                                  >
                                    <Trash2 className="h-4 w-4" strokeWidth={2.2} />
                                  </button>
                                </div>
                              </div>
                              <div className="flex items-center gap-2 text-xs text-emerald/60">
                                <FolderOpen className="h-4 w-4" />
                                <span>{folder.path}</span>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          </div>
        </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      {deleteDialog}
    </>
  );
}
