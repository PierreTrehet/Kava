import * as Dialog from "@radix-ui/react-dialog";
import { useState } from "react";
import { Check, Edit3, Plus, X } from "lucide-react";
import type { LibraryEntry } from "@/store/libraryStore";
import type { Playlist } from "@/store/playlistStore";
import { useTranslation } from "react-i18next";

type PlaylistManagerDialogProps = {
  open: boolean;
  onOpenChange: (value: boolean) => void;
  playlists: Playlist[];
  entriesById: Record<string, LibraryEntry>;
  onCreate: (name: string) => void;
  onRename: (id: string, name: string) => void;
  onDelete: (id: string) => void;
};

export function PlaylistManagerDialog({
  open,
  onOpenChange,
  playlists,
  entriesById,
  onCreate,
  onRename,
  onDelete
}: PlaylistManagerDialogProps) {
  const { t } = useTranslation();
  const [newName, setNewName] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingValue, setEditingValue] = useState("");

  const handleCreate = () => {
    const candidate = newName.trim();
    if (!candidate) {
      return;
    }
    onCreate(candidate);
    setNewName("");
  };

  const handleRename = (id: string) => {
    const value = editingValue.trim();
    if (!value) {
      setEditingId(null);
      setEditingValue("");
      return;
    }
    onRename(id, value);
    setEditingId(null);
    setEditingValue("");
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/25 backdrop-blur-sm" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-full max-w-3xl -translate-x-1/2 -translate-y-1/2 rounded-[32px] bg-white p-6 shadow-2xl focus:outline-none">
          <div className="flex items-start justify-between gap-4">
            <div>
              <Dialog.Title className="text-2xl font-semibold text-ink">{t("library.playlistManager.title")}</Dialog.Title>
              <Dialog.Description className="text-sm text-ink/60">
                {t("library.playlistManager.subtitle")}
              </Dialog.Description>
            </div>
            <Dialog.Close className="rounded-full bg-mint/40 p-2 text-emerald transition hover:bg-mint/60" aria-label={t("common.actions.close")}>
              <X className="h-5 w-5" strokeWidth={2.2} />
            </Dialog.Close>
          </div>

          <div className="mt-6 rounded-2xl border border-emerald/15 bg-mint/20 p-4">
            <label className="flex items-center gap-3">
              <input
                type="text"
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                placeholder={t("library.playlistManager.placeholder")}
                className="flex-1 rounded-full border border-emerald/20 bg-white px-4 py-2 text-sm text-ink outline-none transition focus:border-emerald/40 focus:ring-2 focus:ring-emerald/20"
              />
              <button
                type="button"
                onClick={handleCreate}
                className="inline-flex items-center gap-2 rounded-full bg-emerald px-4 py-2 text-sm font-semibold text-white transition hover:bg-emerald/90"
              >
                <Plus className="h-4 w-4" strokeWidth={2.2} />
                {t("library.playlistManager.createButton")}
              </button>
            </label>
          </div>

          <div className="mt-6 max-h-[50vh] space-y-3 overflow-y-auto pr-2">
            {playlists.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-emerald/25 bg-white/80 px-6 py-12 text-center text-sm text-emerald/70">
                <p>{t("library.playlistManager.empty.title")}</p>
                <p className="mt-2 text-xs text-emerald/50">
                  {t("library.playlistManager.empty.subtitle")}
                </p>
              </div>
            ) : (
              playlists.map((playlist) => {
                const isEditing = editingId === playlist.id;
                const resolvedEntries = playlist.itemIds
                  .map((id) => entriesById[id])
                  .filter((entry): entry is LibraryEntry => Boolean(entry));
                const previewItems = resolvedEntries.slice(0, 4);
                const totalCount = resolvedEntries.length;

                return (
                  <div key={playlist.id} className="rounded-2xl border border-emerald/15 bg-white p-4 shadow-soft">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex flex-1 flex-col gap-1">
                        {isEditing ? (
                          <input
                            type="text"
                            value={editingValue}
                            onChange={(event) => setEditingValue(event.target.value)}
                            className="w-full rounded-lg border border-emerald/30 px-3 py-1 text-sm text-ink outline-none focus:border-emerald/60 focus:ring-2 focus:ring-emerald/20"
                          />
                        ) : (
                          <h3 className="text-lg font-semibold text-ink">{playlist.name}</h3>
                        )}
                        <p className="text-xs uppercase tracking-[0.3em] text-emerald/40">
                          {t("library.playlistManager.countLabel", { count: totalCount })}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        {isEditing ? (
                          <button
                            type="button"
                            onClick={() => handleRename(playlist.id)}
                            className="rounded-full bg-emerald px-3 py-1 text-xs font-semibold text-white transition hover:bg-emerald/90"
                          >
                            <Check className="h-4 w-4" strokeWidth={2.2} />
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(playlist.id);
                              setEditingValue(playlist.name);
                            }}
                            className="rounded-full bg-mint/40 p-2 text-emerald transition hover:bg-mint/60"
                          >
                            <Edit3 className="h-4 w-4" strokeWidth={2.2} />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onDelete(playlist.id)}
                          className="rounded-full bg-coral/20 p-2 text-coral transition hover:bg-coral/30"
                        >
                          <X className="h-4 w-4" strokeWidth={2.2} />
                        </button>
                      </div>
                    </div>
                    {previewItems.length > 0 ? (
                      <ul className="mt-3 space-y-2 text-sm text-ink/70">
                        {previewItems.map((entry) => (
                          <li key={entry.id} className="flex items-center justify-between rounded-xl bg-mint/20 px-3 py-2">
                            <span className="truncate">{entry.title}</span>
                            <span className="text-xs uppercase tracking-wide text-emerald/50">
                              {t(
                                entry.kind === "audio"
                                  ? "common.labels.audio"
                                  : "common.labels.video"
                              )}
                            </span>
                          </li>
                        ))}
                        {totalCount > previewItems.length ? (
                          <li className="rounded-xl bg-mint/10 px-3 py-2 text-xs text-emerald/60">
                            {t("library.playlistManager.moreItems", {
                              count: totalCount - previewItems.length
                            })}
                          </li>
                        ) : null}
                      </ul>
                    ) : (
                      <p className="mt-3 rounded-xl bg-mint/10 px-3 py-2 text-xs text-emerald/60">
                        {t("library.playlistManager.addHint")}
                      </p>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
