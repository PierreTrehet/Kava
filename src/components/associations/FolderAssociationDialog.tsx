import { useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { FolderPlus, HardDrive, Locate, Search, X } from "lucide-react";
import { open as openDialog } from "@tauri-apps/api/dialog";
import type { DefaultDownloadPaths, LibraryFolder } from "@/lib/ipc";
import { composeFolderPath, sanitizeFolderName } from "@/utils/folderPath";
import { useTranslation } from "react-i18next";

type FolderAssociationDialogProps = {
  open: boolean;
  onOpenChange: (value: boolean) => void;
  folders: LibraryFolder[];
  currentFolderId?: string | null;
  itemTitle?: string;
  itemKind: "audio" | "video" | "mixed";
  itemCount?: number;
  defaultPaths?: DefaultDownloadPaths | null;
  onConfirm: (folderId: string | null) => Promise<void>;
  onCreate: (payload: { name: string; kind: "audio" | "video" | "mixed"; path: string }) => Promise<LibraryFolder>;
};

export function FolderAssociationDialog({
  open,
  onOpenChange,
  folders,
  currentFolderId = null,
  itemTitle,
  itemKind,
  itemCount,
  defaultPaths,
  onConfirm,
  onCreate
}: FolderAssociationDialogProps) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<"select" | "create">("select");
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(currentFolderId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createName, setCreateName] = useState("");
  const [createBasePath, setCreateBasePath] = useState("");

  useEffect(() => {
    if (!open) {
      return;
    }
    setMode("select");
    setBusy(false);
    setError(null);
    setSearch("");
    setSelectedId(currentFolderId ?? null);
    const fallback =
      itemKind === "audio"
        ? defaultPaths?.audio
        : itemKind === "video"
          ? defaultPaths?.video
          : defaultPaths?.audio ?? defaultPaths?.video;
    setCreateBasePath(fallback ?? "");
    setCreateName("");
  }, [open, currentFolderId, itemKind, defaultPaths]);

  const compatibility = useMemo(() => {
    if (itemKind === "audio") {
      return new Set<LibraryFolder["kind"]>(["audio", "mixed"]);
    }
    if (itemKind === "video") {
      return new Set<LibraryFolder["kind"]>(["video", "mixed"]);
    }
    return new Set<LibraryFolder["kind"]>(["audio", "video", "mixed"]);
  }, [itemKind]);

  const filteredFolders = useMemo(() => {
    const term = search.trim().toLowerCase();
    return folders.filter((folder) => {
      if (!compatibility.has(folder.kind)) {
        return false;
      }
      if (!term) {
        return true;
      }
      const haystack = `${folder.name} ${folder.path}`.toLowerCase();
      return haystack.includes(term);
    });
  }, [compatibility, folders, search]);

  const handleConfirm = async () => {
    if (busy) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onConfirm(selectedId ?? null);
      onOpenChange(false);
    } catch (err) {
      const message = err instanceof Error ? err.message : t("library.folderAssociation.errors.generic");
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
    const sanitizedName = sanitizeFolderName(createName);
    if (!sanitizedName) {
      setError(t("library.folderAssociation.errors.nameRequired"));
      return;
    }
    const basePath = createBasePath.trim();
    if (!basePath) {
      setError(t("library.folderAssociation.errors.pathRequired"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { finalPath, sanitizedName: finalName } = composeFolderPath(basePath, sanitizedName);
      const record = await onCreate({ name: finalName, kind: "mixed", path: finalPath });
      setSelectedId(record.id);
      setMode("select");
      setCreateName("");
      setSearch("");
      if (!folders.some((folder) => folder.id === record.id)) {
        // Ensure compatibility for a future re-render.
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : t("library.folderAssociation.errors.createFailed");
      setError(message);
    } finally {
      setBusy(false);
    }
  };

  const dialogDescription = useMemo(() => {
    if (itemCount && itemCount > 1) {
      return t("library.folderAssociation.descriptionWithItems", {
        count: itemCount,
        defaultValue: "Choose a folder for {{count}} items."
      });
    }
    if (itemTitle) {
      return t("library.folderAssociation.descriptionWithItem", { title: itemTitle });
    }
    return t("library.folderAssociation.description");
  }, [itemCount, itemTitle, t]);

  const handleBrowse = async () => {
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
      const message = err instanceof Error ? err.message : t("library.folderAssociation.errors.browseFailed");
      setError(message);
    }
  };

  const hasChanges = (selectedId ?? null) !== (currentFolderId ?? null);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/25 backdrop-blur-sm" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-full max-w-2xl -translate-x-1/2 -translate-y-1/2 rounded-[32px] bg-white p-6 shadow-2xl focus:outline-none">
          <header className="flex items-start justify-between gap-4">
            <div>
              <Dialog.Title className="text-2xl font-semibold text-ink">{t("library.folderAssociation.title")}</Dialog.Title>
              <Dialog.Description className="text-sm text-ink/60">
                {dialogDescription}
              </Dialog.Description>
            </div>
            <Dialog.Close
              className="rounded-full bg-mint/30 p-2 text-emerald transition hover:bg-mint/50"
              aria-label={t("common.actions.close")}
            >
              <X className="h-4 w-4" strokeWidth={2.5} />
            </Dialog.Close>
          </header>

          <div className="mt-5 space-y-4">
            {mode === "select" ? (
              <>
                <div className="flex items-center gap-3 rounded-2xl border border-emerald/20 bg-white px-3 py-2">
                  <Search className="h-4 w-4 text-emerald/60" />
                  <input
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder={t("library.folderAssociation.searchPlaceholder")}
                    className="h-9 flex-1 border-none bg-transparent text-sm text-ink outline-none"
                  />
                </div>
                <div className="max-h-[260px] space-y-2 overflow-y-auto pr-1">
                  <button
                    type="button"
                    onClick={() => setSelectedId(null)}
                    className={`flex w-full items-center justify-between rounded-2xl border px-4 py-2 text-left text-sm transition ${
                      selectedId === null
                        ? "border-emerald/60 bg-emerald/10 text-emerald"
                        : "border-emerald/10 bg-white text-ink hover:border-emerald/30 hover:bg-mint/20"
                    }`}
                  >
                    <span>{t("library.folderAssociation.defaultOption")}</span>
                    {selectedId === null ? <HardDrive className="h-4 w-4" strokeWidth={2.2} /> : null}
                  </button>
                  {filteredFolders.length === 0 ? (
                    <p className="rounded-2xl border border-dashed border-emerald/25 bg-mint/20 px-4 py-6 text-center text-sm text-emerald/70">
                      {t("library.folderAssociation.emptyMessage")}
                    </p>
                  ) : (
                    filteredFolders.map((folder) => {
                      const isSelected = folder.id === selectedId;
                      return (
                        <button
                          key={folder.id}
                          type="button"
                          onClick={() => setSelectedId(folder.id)}
                          className={`flex w-full items-start justify-between rounded-2xl border px-4 py-3 text-left transition ${
                            isSelected
                              ? "border-emerald/60 bg-emerald/10 text-emerald"
                              : "border-emerald/10 bg-white text-ink hover:border-emerald/30 hover:bg-mint/20"
                          }`}
                        >
                          <div className="flex flex-col gap-1">
                            <span className="text-sm font-semibold">{folder.name}</span>
                            <span className="text-xs text-emerald/60">{folder.path}</span>
                            <span className="text-[11px] uppercase tracking-wide text-emerald/50">
                              {t(`library.folderAssociation.kind.${folder.kind}`)}
                            </span>
                          </div>
                          {isSelected ? <Locate className="h-4 w-4" strokeWidth={2.2} /> : null}
                        </button>
                      );
                    })
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setMode("create");
                    setError(null);
                  }}
                  className="flex w-full items-center justify-center gap-2 rounded-2xl border border-dashed border-emerald/40 bg-mint/20 px-4 py-3 text-sm font-semibold text-emerald transition hover:border-emerald/60 hover:bg-mint/30"
                >
                  <FolderPlus className="h-4 w-4" strokeWidth={2.4} />
                  {t("library.folderAssociation.createButton")}
                </button>
              </>
            ) : (
              <div className="space-y-4 rounded-2xl border border-emerald/20 bg-mint/20 px-4 py-4">
                <label className="flex flex-col gap-1 text-sm text-ink">
                  {t("library.folderAssociation.create.nameLabel")}
                  <input
                    value={createName}
                    onChange={(event) => setCreateName(event.target.value)}
                    placeholder={t("library.folderAssociation.create.namePlaceholder")}
                    className="rounded-xl border border-emerald/30 bg-white px-3 py-2 text-sm text-ink outline-none transition focus:border-emerald/50 focus:ring-2 focus:ring-emerald/20"
                  />
                </label>
                <label className="flex flex-col gap-1 text-sm text-ink">
                  {t("library.folderAssociation.create.baseLabel")}
                  <div className="flex items-center gap-2">
                    <input
                      value={createBasePath}
                      onChange={(event) => setCreateBasePath(event.target.value)}
                      placeholder={
                        itemKind === "audio"
                          ? t("library.folderAssociation.create.basePlaceholderAudio")
                          : t("library.folderAssociation.create.basePlaceholderVideo")
                      }
                      className="flex-1 rounded-xl border border-emerald/30 bg-white px-3 py-2 text-sm text-ink outline-none transition focus:border-emerald/50 focus:ring-2 focus:ring-emerald/20"
                    />
                    <button
                      type="button"
                      onClick={handleBrowse}
                      className="rounded-full border border-emerald/40 px-4 py-2 text-sm font-semibold text-emerald transition hover:border-emerald/60 hover:bg-mint/20"
                    >
                      {t("library.folderAssociation.create.browse")}
                    </button>
                  </div>
                </label>
                <p className="rounded-xl border border-dashed border-emerald/20 bg-white/80 px-3 py-2 text-xs text-emerald/70">
                  {t("library.folderAssociation.create.preview", { path: previewPath })}
                </p>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setMode("select");
                      setError(null);
                      setCreateName("");
                    }}
                    className="rounded-full border border-emerald/40 px-4 py-2 text-sm font-semibold text-emerald transition hover:border-emerald/60 hover:bg-mint/20"
                  >
                    {t("library.folderAssociation.create.back")}
                  </button>
                  <button
                    type="button"
                    onClick={handleCreate}
                    className="inline-flex items-center justify-center rounded-full bg-emerald px-5 py-2 text-sm font-semibold text-white transition hover:bg-emerald/90 disabled:opacity-60"
                    disabled={busy}
                  >
                    {t("library.folderAssociation.create.action")}
                  </button>
                </div>
              </div>
            )}

            {error ? <p className="text-sm text-coral">{error}</p> : null}
          </div>

          <footer className="mt-6 flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="rounded-full border border-emerald/30 px-4 py-2 text-sm font-semibold text-emerald transition hover:border-emerald/50 hover:bg-mint/20"
              disabled={busy}
            >
              {t("common.actions.cancel")}
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              className="rounded-full bg-emerald px-5 py-2 text-sm font-semibold text-white transition hover:bg-emerald/90 disabled:opacity-60"
              disabled={busy || !hasChanges}
            >
              {t("common.actions.confirm")}
            </button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
