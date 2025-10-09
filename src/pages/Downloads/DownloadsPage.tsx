import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { PasteBar } from "./PasteBar";
import { QueueList } from "./QueueList";
import { SortMenu } from "./SortMenu";
import { enqueueDownload, useDownloadsState, type SortKey } from "./state";
import type { QueueItem, DownloadFormat, AnalyzeMeta, AnalysisStatus } from "./types";
import { analyzeMedia } from "./ipc";
import { DetailPane } from "./DetailPane";

type DownloadsPageProps = {
  selectedItem: QueueItem | null;
  onSelectItem: (item: QueueItem | null) => void;
  onAnalysisMetaChange?: (payload: {
    status: AnalysisStatus;
    meta: AnalyzeMeta | null;
    error?: string | null;
    url: string;
  }) => void;
};

export function DownloadsPage({ selectedItem, onSelectItem, onAnalysisMetaChange }: DownloadsPageProps) {
  const [sortKey, setSortKey] = useState<SortKey>("title");
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [draftUrl, setDraftUrl] = useState("");
  const [format, setFormat] = useState<DownloadFormat>("mp3");
  const [analysisStatus, setAnalysisStatus] = useState<AnalysisStatus>("idle");
  const [analysisMeta, setAnalysisMeta] = useState<AnalyzeMeta | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [pendingSelection, setPendingSelection] = useState<string | null>(null);
  const { queueItems, activeItems, loading, error, actions } = useDownloadsState(sortKey);

  const allItems = useMemo(() => [...queueItems, ...activeItems], [queueItems, activeItems]);

  useEffect(() => {
    if (draftUrl.trim()) {
      return;
    }
    if (!selectedItem && allItems.length > 0) {
      onSelectItem(allItems[0]);
    }
  }, [draftUrl, selectedItem, allItems, onSelectItem]);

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

  useEffect(() => {
    if (draftUrl.trim()) {
      onSelectItem(null);
    }
  }, [draftUrl, onSelectItem]);

  const notifyAnalysis = useCallback(
    (payload: { status: AnalysisStatus; meta: AnalyzeMeta | null; error?: string | null; url: string }) => {
      onAnalysisMetaChange?.(payload);
    },
    [onAnalysisMetaChange]
  );

  useEffect(() => {
    if (!draftUrl.trim()) {
      setAnalysisStatus("idle");
      setAnalysisMeta(null);
      setAnalysisError(null);
      notifyAnalysis({ status: "idle", meta: null, error: null, url: "" });
      return;
    }

    let cancelled = false;
    const urlToAnalyze = draftUrl.trim();

    setAnalysisStatus("loading");
    setAnalysisError(null);
    notifyAnalysis({ status: "loading", meta: null, error: null, url: urlToAnalyze });

    const timeout = window.setTimeout(async () => {
      try {
        const meta = await analyzeMedia(urlToAnalyze);
        if (cancelled) {
          return;
        }
        setAnalysisStatus("success");
        setAnalysisMeta(meta);
        notifyAnalysis({ status: "success", meta, error: null, url: urlToAnalyze });
      } catch (err) {
        if (cancelled) {
          return;
        }
        const message = err instanceof Error ? err.message : "Analyse impossible";
        setAnalysisStatus("error");
        setAnalysisMeta(null);
        setAnalysisError(message);
        notifyAnalysis({ status: "error", meta: null, error: message, url: urlToAnalyze });
      }
    }, 450);

    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
    };
  }, [draftUrl, notifyAnalysis]);

  const handleDownload = async () => {
    if (!draftUrl.trim()) {
      toast.error("Collez une URL avant de lancer le téléchargement.");
      return;
    }

    try {
      setDownloadBusy(true);
      const id = await enqueueDownload(draftUrl.trim(), format);
      const meta = analysisMeta;
      toast.success("Téléchargement ajouté", {
        description: meta ? `${meta.title} • ${meta.uploader}` : draftUrl.trim()
      });
      setPendingSelection(id);
      actions.refresh().catch((err) => {
        console.error("downloads: refresh after enqueue failed", err);
      });
      setDraftUrl("");
    } catch (err) {
      const message = err instanceof Error ? err.message : "Impossible de démarrer le téléchargement";
      toast.error(message);
    } finally {
      setDownloadBusy(false);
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

      <PasteBar
        value={draftUrl}
        format={format}
        analyzing={analysisStatus === "loading"}
        downloadBusy={downloadBusy}
        downloadDisabled={!draftUrl.trim()}
        onValueChange={setDraftUrl}
        onFormatChange={setFormat}
        onDownload={handleDownload}
      />

      {analysisStatus === "error" && analysisError ? (
        <div className="rounded-2xl border border-coral/40 bg-coral/10 px-4 py-3 text-sm text-coral">
          {analysisError}
        </div>
      ) : null}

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
        <DetailPane
          item={selectedItem}
          analysis={{ status: analysisStatus, meta: analysisMeta, error: analysisError, url: draftUrl.trim() }}
        />
      </div>
    </div>
  );
}
