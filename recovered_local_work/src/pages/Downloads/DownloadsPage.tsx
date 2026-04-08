import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { PasteBar } from "./PasteBar";
import { QueueList } from "./QueueList";
import { SortMenu } from "./SortMenu";
import { startDownload, useDownloadsState, type SortKey } from "./state";
import type { QueueItem, DownloadFormat } from "./types";
import { DetailPane } from "./DetailPane";

type DownloadsPageProps = {
  selectedItem: QueueItem | null;
  onSelectItem: (item: QueueItem | null) => void;
};

export function DownloadsPage({ selectedItem, onSelectItem }: DownloadsPageProps) {
  const [sortKey, setSortKey] = useState<SortKey>("title");
  const [submitting, setSubmitting] = useState(false);
  const [pendingSelection, setPendingSelection] = useState<string | null>(null);
  const { queueItems, activeItems, loading, error, actions } = useDownloadsState(sortKey);

  const allItems = useMemo(() => [...queueItems, ...activeItems], [queueItems, activeItems]);

  useEffect(() => {
    if (!selectedItem && allItems.length > 0) {
      onSelectItem(allItems[0]);
    }
  }, [selectedItem, allItems, onSelectItem]);

  useEffect(() => {
    if (!pendingSelection) {
      return;
    }
    const found = allItems.find((item) => item.id === pendingSelection);
    if (found) {
      onSelectItem(found);
      setPendingSelection(null);
    }
  }, [pendingSelection, allItems, onSelectItem]);

  useEffect(() => {
    if (!selectedItem) {
      return;
    }
    const stillExists = allItems.some((item) => item.id === selectedItem.id);
    if (!stillExists) {
      onSelectItem(null);
    }
  }, [selectedItem, allItems, onSelectItem]);

  const handleSubmit = async (url: string, format: DownloadFormat) => {
    try {
      setSubmitting(true);
      const { id, meta } = await startDownload(url, format);
      toast.success("Téléchargement ajouté", {
        description: `${meta.title} • ${meta.uploader}`
      });
      setPendingSelection(id);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Analyse impossible";
      toast.error(message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSelect = (item: QueueItem) => {
    onSelectItem(item);
  };

  return (
    <div className="flex h-full flex-col gap-6">
      <header className="space-y-2">
        <p className="text-xs uppercase tracking-[0.3em] text-emerald/60">Manage</p>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-3xl font-semibold text-ink">Downloads</h2>
          <SortMenu value={sortKey} onChange={setSortKey} />
        </div>
        <p className="text-sm text-ink/70">Collez une URL YouTube, SoundCloud, TikTok, Twitch, Instagram, Twitter ou un flux RSS.</p>
      </header>

      <PasteBar loading={submitting} onSubmit={handleSubmit} />

      {error ? (
        <div className="rounded-2xl border border-coral/40 bg-coral/10 px-4 py-3 text-sm text-coral">
          {error}
        </div>
      ) : null}

      <QueueList
        queueItems={queueItems}
        activeItems={activeItems}
        loading={loading}
        selectedId={selectedItem?.id}
        onSelect={handleSelect}
        onPause={actions.pause}
        onResume={actions.resume}
        onCancel={actions.cancel}
      />

      <div className="xl:hidden">
        <DetailPane item={selectedItem} />
      </div>
    </div>
  );
}
