import { formatDistanceToNow } from "date-fns";
import { fr } from "date-fns/locale";
import { cn } from "@/lib/cn";
import type { QueueItem } from "./types";

const formatStateLabel = (item: QueueItem) => {
  switch (item.state) {
    case "queued":
      return "En file";
    case "analyzing":
      return "Analyse";
    case "ready":
      return "Prêt";
    case "downloading":
      return "Téléchargement";
    case "postprocessing":
      return "Post-traitement";
    case "completed":
      return "Terminé";
    case "paused":
      return "En pause";
    case "canceled":
      return "Annulé";
    case "error":
      return "Erreur";
    default:
      return item.state;
  }
};

const formatProgress = (item: QueueItem) => {
  if (item.state === "completed") {
    return "100%";
  }
  if (item.state === "error") {
    return item.errorReason ?? "Erreur";
  }
  if (typeof item.progress === "number") {
    return `${Math.round(item.progress)}%`;
  }
  return "--";
};

const formatQueueDate = (timestamp: number) =>
  formatDistanceToNow(new Date(timestamp), { addSuffix: true, locale: fr });

type QueueListProps = {
  downloadingItems: QueueItem[];
  completedItems: QueueItem[];
  loading?: boolean;
  selectedId?: string | null;
  onSelect: (item: QueueItem) => void;
  onPause: (id: string) => Promise<void> | void;
  onResume: (id: string) => Promise<void> | void;
  onCancel: (id: string) => Promise<void> | void;
  onClean: (id: string) => Promise<void> | void;
  onCleanAll: () => Promise<void> | void;
};

const handleAsync = async (fn: () => Promise<void> | void) => {
  try {
    await fn();
  } catch (error) {
    console.error(error);
  }
};

const renderActionButtons = (
  item: QueueItem,
  handlers: {
    onPause: (id: string) => Promise<void> | void;
    onResume: (id: string) => Promise<void> | void;
    onCancel: (id: string) => Promise<void> | void;
    onClean?: (id: string) => Promise<void> | void;
  }
) => {
  const buttons: { label: string; onClick: () => void; disabled?: boolean }[] = [];

  if (item.state === "downloading" || item.state === "postprocessing" || item.state === "ready") {
    buttons.push({
      label: "Pause",
      onClick: () => handleAsync(() => handlers.onPause(item.id))
    });
  } else if (item.state === "paused") {
    buttons.push({
      label: "Reprendre",
      onClick: () => handleAsync(() => handlers.onResume(item.id))
    });
  }

  if (item.state !== "completed" && item.state !== "canceled") {
    buttons.push({
      label: "Annuler",
      onClick: () => handleAsync(() => handlers.onCancel(item.id))
    });
  }

  if (item.state === "completed" && handlers.onClean) {
    buttons.push({
      label: "Retirer",
      onClick: () => handleAsync(() => handlers.onClean?.(item.id))
    });
  }

  if (buttons.length === 0) {
    return "—";
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      {buttons.map((button) => (
        <button
          key={button.label}
          type="button"
          onClick={button.onClick}
          className="rounded-full border border-emerald/30 px-2.5 py-1 text-xs font-semibold text-emerald transition hover:bg-emerald/10"
        >
          {button.label}
        </button>
      ))}
    </div>
  );
};

const renderTable = (
  title: string,
  items: QueueItem[],
  emptyMessage: string,
  loading: boolean,
  selectedId: string | null | undefined,
  onSelect: (item: QueueItem) => void,
  actionHandlers: {
    onPause: (id: string) => Promise<void> | void;
    onResume: (id: string) => Promise<void> | void;
    onCancel: (id: string) => Promise<void> | void;
    onClean?: (id: string) => Promise<void> | void;
  },
  extraActions?: () => JSX.Element | null
) => {
  const hasItems = items.length > 0;
  return (
    <section className="space-y-3">
      <header className="flex items-center justify-between">
        <h3 className="text-lg font-semibold text-ink">{title}</h3>
        <div className="flex items-center gap-3">
          {loading ? <span className="text-xs text-emerald/60">Actualisation...</span> : null}
          {extraActions ? extraActions() : null}
        </div>
      </header>
      {!hasItems ? (
        <p className="rounded-xl border border-dashed border-emerald/20 bg-mint/20 px-4 py-8 text-center text-sm text-emerald/70">
          {loading ? "Chargement..." : emptyMessage}
        </p>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-white/10">
          <table className="min-w-full bg-white/5 text-sm text-ink">
            <thead className="bg-black/10 text-xs uppercase text-ink/60">
              <tr>
                <th className="px-3 py-2 text-left">Titre</th>
                <th className="px-3 py-2 text-left">Format</th>
                <th className="px-3 py-2 text-left">Progression</th>
                <th className="px-3 py-2 text-left">État</th>
                <th className="px-3 py-2 text-left">Débit</th>
                <th className="px-3 py-2 text-left">Ajouté</th>
                <th className="px-3 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const selected = item.id === selectedId;
                const metaTitle = item.meta?.title ?? item.url;
                const metaUploader = item.meta?.uploader;
                return (
                  <tr
                    key={item.id}
                    onClick={() => onSelect(item)}
                    className={cn(
                      "cursor-pointer border-t border-white/10 bg-white/5 transition hover:bg-emerald/10",
                      selected && "bg-emerald/15"
                    )}
                  >
                    <td className="px-3 py-2">
                      <p className="font-semibold text-ink">{metaTitle}</p>
                      {metaUploader ? <p className="text-xs text-ink/60">{metaUploader}</p> : null}
                    </td>
                    <td className="px-3 py-2 text-ink/70">{item.format.toUpperCase?.() ?? item.format}</td>
                    <td className="px-3 py-2 text-ink/70">{formatProgress(item)}</td>
                    <td className="px-3 py-2 text-ink/70">{formatStateLabel(item)}</td>
                    <td className="px-3 py-2 text-ink/70">
                      {item.rateKBps ? `${item.rateKBps} kB/s` : "--"}
                    </td>
                    <td className="px-3 py-2 text-ink/70">{formatQueueDate(item.createdAt)}</td>
                    <td className="px-3 py-2 text-right">
                      {renderActionButtons(item, actionHandlers)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};

export function QueueList({
  downloadingItems,
  completedItems,
  loading = false,
  selectedId,
  onSelect,
  onPause,
  onResume,
  onCancel,
  onClean,
  onCleanAll
}: QueueListProps) {
  return (
    <div className="min-h-0 flex-1 space-y-6 overflow-hidden pr-2">
      {renderTable(
        "Téléchargements",
        downloadingItems,
        "Aucun téléchargement en cours ou en attente.",
        loading,
        selectedId ?? null,
        onSelect,
        { onPause, onResume, onCancel },
        undefined
      )}

      {renderTable(
        "Terminés",
        completedItems,
        "Aucun téléchargement terminé pour le moment.",
        loading,
        selectedId ?? null,
        onSelect,
        { onPause, onResume, onCancel, onClean },
        () =>
          completedItems.length > 0 && onCleanAll
            ? (
                <button
                  type="button"
                  onClick={() => handleAsync(onCleanAll)}
                  className="rounded-full border border-emerald/30 px-2.5 py-1 text-xs font-semibold text-emerald transition hover:bg-emerald/10"
                >
                  Tout nettoyer
                </button>
              )
            : null
      )}
    </div>
  );
}
