import { DownloadCard } from "./DownloadCard";
import type { QueueItem } from "./types";

type QueueListProps = {
  downloadingItems: QueueItem[];
  completedItems: QueueItem[];
  loading?: boolean;
  selectedId?: string | null;
  onSelect: (item: QueueItem) => void;
  onPause: (id: string) => Promise<void> | void;
  onResume: (id: string) => Promise<void> | void;
  onCancel: (id: string) => Promise<void> | void;
};

export function QueueList({
  downloadingItems,
  completedItems,
  loading = false,
  selectedId,
  onSelect,
  onPause,
  onResume,
  onCancel
}: QueueListProps) {
  return (
    <div className="flex-1 space-y-6 overflow-y-auto pr-2">
      <Section
        title="Downloading"
        items={downloadingItems}
        emptyMessage="Aucun téléchargement en cours ou en attente."
        loading={loading}
        selectedId={selectedId}
        onSelect={onSelect}
        onPause={onPause}
        onResume={onResume}
        onCancel={onCancel}
      />
      <Section
        title="Completed"
        items={completedItems}
        emptyMessage="Aucun téléchargement terminé pour le moment."
        loading={loading}
        selectedId={selectedId}
        onSelect={onSelect}
        onPause={onPause}
        onResume={onResume}
        onCancel={onCancel}
      />
    </div>
  );
}

type SectionProps = {
  title: string;
  items: QueueItem[];
  emptyMessage: string;
  loading: boolean;
  selectedId?: string | null;
  onSelect: (item: QueueItem) => void;
  onPause: (id: string) => Promise<void> | void;
  onResume: (id: string) => Promise<void> | void;
  onCancel: (id: string) => Promise<void> | void;
};

function Section({
  title,
  items,
  emptyMessage,
  loading,
  selectedId,
  onSelect,
  onPause,
  onResume,
  onCancel
}: SectionProps) {
  return (
    <section className="space-y-3">
      <header className="flex items-center justify-between text-emerald">
        <h3 className="text-lg font-semibold text-ink">{title}</h3>
        {loading ? <span className="text-xs text-emerald/60">Actualisation...</span> : null}
      </header>
      {items.length === 0 ? (
        <p className="rounded-xl border border-dashed border-emerald/20 bg-mint/20 px-4 py-8 text-center text-sm text-emerald/70">
          {loading ? "Chargement..." : emptyMessage}
        </p>
      ) : (
        <div className="space-y-3">
          {items.map((item) => (
            <DownloadCard
              key={item.id}
              item={item}
              selected={item.id === selectedId}
              onSelect={() => onSelect(item)}
              onPause={() => handleAsync(() => onPause(item.id))}
              onResume={() => handleAsync(() => onResume(item.id))}
              onCancel={() => handleAsync(() => onCancel(item.id))}
            />
          ))}
        </div>
      )}
    </section>
  );
}

const handleAsync = async (fn: () => Promise<void> | void) => {
  try {
    await fn();
  } catch (error) {
    console.error(error);
  }
};
