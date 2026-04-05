import { useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Check, ListPlus, Search, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { Playlist } from "@/store/playlistStore";

type PlaylistAssociationDialogProps = {
  open: boolean;
  onOpenChange: (value: boolean) => void;
  playlists: Playlist[];
  currentPlaylistId?: string | null;
  itemTitle?: string;
  itemCount?: number;
  onConfirm: (playlistId: string | null) => Promise<void>;
  onCreate: (name: string) => Promise<{ id: string; name: string }>;
};

export function PlaylistAssociationDialog({
  open,
  onOpenChange,
  playlists,
  currentPlaylistId = null,
  itemTitle,
  itemCount,
  onConfirm,
  onCreate
}: PlaylistAssociationDialogProps) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<"select" | "create">("select");
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(currentPlaylistId);
  const [creatingName, setCreatingName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    setMode("select");
    setSearch("");
    setCreatingName("");
    setError(null);
    setBusy(false);
    setSelectedId(currentPlaylistId ?? null);
  }, [open, currentPlaylistId]);

  const filteredPlaylists = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) {
      return playlists;
    }
    return playlists.filter((playlist) => playlist.name.toLowerCase().includes(term));
  }, [playlists, search]);

  const dialogDescription = useMemo(() => {
    if (itemCount && itemCount > 1) {
      return t("library.playlistAssociation.descriptionWithItems", {
        count: itemCount,
        defaultValue: "Choose a playlist for {{count}} items."
      });
    }
    if (itemTitle) {
      return t("library.playlistAssociation.descriptionWithItem", { title: itemTitle });
    }
    return t("library.playlistAssociation.description");
  }, [itemCount, itemTitle, t]);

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
      const message = err instanceof Error ? err.message : t("library.playlistAssociation.errors.generic");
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
      setError(t("library.playlistAssociation.errors.nameRequired"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await onCreate(value);
      setSelectedId(result.id);
      setMode("select");
      setSearch("");
      setCreatingName("");
    } catch (err) {
      const message = err instanceof Error ? err.message : t("library.playlistAssociation.errors.createFailed");
      setError(message);
    } finally {
      setBusy(false);
    }
  };

  const hasChanges = (selectedId ?? null) !== (currentPlaylistId ?? null);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/25 backdrop-blur-sm" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-full max-w-xl -translate-x-1/2 -translate-y-1/2 rounded-[32px] bg-white p-6 shadow-2xl focus:outline-none">
          <header className="flex items-start justify-between gap-4">
            <div>
              <Dialog.Title className="text-2xl font-semibold text-ink">
                {t("library.playlistAssociation.title")}
              </Dialog.Title>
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
                    placeholder={t("library.playlistAssociation.searchPlaceholder")}
                    className="h-9 flex-1 border-none bg-transparent text-sm text-ink outline-none"
                  />
                </div>

                <div className="max-h-[240px] space-y-2 overflow-y-auto pr-1">
                  <button
                    type="button"
                    onClick={() => setSelectedId(null)}
                  className={`flex w-full items-center justify-between rounded-2xl border px-4 py-2 text-left text-sm transition ${
                    selectedId === null
                      ? "border-emerald/60 bg-emerald/10 text-emerald"
                      : "border-emerald/10 bg-white text-ink hover:border-emerald/30 hover:bg-mint/20"
                  }`}
                >
                    <span>{t("library.playlistAssociation.noneOption")}</span>
                    {selectedId === null ? <Check className="h-4 w-4" strokeWidth={2.5} /> : null}
                  </button>
                  {filteredPlaylists.length === 0 ? (
                    <p className="rounded-2xl border border-dashed border-emerald/25 bg-mint/20 px-4 py-6 text-center text-sm text-emerald/70">
                      {t("library.playlistAssociation.noResults")}
                    </p>
                  ) : (
                    filteredPlaylists.map((playlist) => {
                      const isSelected = playlist.id === selectedId;
                      return (
                        <button
                          key={playlist.id}
                          type="button"
                          onClick={() => setSelectedId(playlist.id)}
                          className={`flex w-full items-center justify-between rounded-2xl border px-4 py-3 text-left transition ${
                            isSelected
                              ? "border-emerald/60 bg-emerald/10 text-emerald"
                              : "border-emerald/10 bg-white text-ink hover:border-emerald/30 hover:bg-mint/20"
                          }`}
                        >
                          <div>
                            <p className="text-sm font-semibold">{playlist.name}</p>
                            <p className="text-xs text-emerald/60">
                              {t("library.playlistAssociation.itemCount", { count: playlist.itemIds.length })}
                            </p>
                          </div>
                          {isSelected ? <Check className="h-4 w-4" strokeWidth={2.5} /> : null}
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
                  <ListPlus className="h-4 w-4" strokeWidth={2.4} />
                  {t("library.playlistAssociation.createButton")}
                </button>
              </>
            ) : (
              <div className="space-y-4 rounded-2xl border border-emerald/20 bg-mint/20 px-4 py-4">
                <label className="flex flex-col gap-1 text-sm text-ink">
                  {t("library.playlistAssociation.createNameLabel")}
                  <input
                    value={creatingName}
                    onChange={(event) => setCreatingName(event.target.value)}
                    placeholder={t("library.playlistAssociation.createPlaceholder")}
                    className="rounded-xl border border-emerald/30 bg-white px-3 py-2 text-sm text-ink outline-none transition focus:border-emerald/50 focus:ring-2 focus:ring-emerald/20"
                  />
                </label>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setMode("select");
                      setError(null);
                      setCreatingName("");
                    }}
                    className="rounded-full border border-emerald/40 px-4 py-2 text-sm font-semibold text-emerald transition hover:border-emerald/60 hover:bg-mint/20"
                  >
                    {t("library.playlistAssociation.back")}
                  </button>
                  <button
                    type="button"
                    onClick={handleCreate}
                    className="inline-flex items-center justify-center rounded-full bg-emerald px-5 py-2 text-sm font-semibold text-white transition hover:bg-emerald/90 disabled:opacity-60"
                    disabled={busy || creatingName.trim().length === 0}
                  >
                    {t("library.playlistAssociation.createAction")}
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
