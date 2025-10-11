import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { PasteBar } from "./PasteBar";
import { QueueList } from "./QueueList";
import { enqueueDownload, useDownloadsState } from "./state";
import type { QueueItem, DownloadFormat, AnalyzeMeta, AnalysisStatus } from "./types";
import { analyzeMedia } from "./ipc";
import { DetailPane } from "./DetailPane";
import { PlatformSupportModal } from "@/components/library/PlatformSupportModal";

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
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [draftUrl, setDraftUrl] = useState("");
  const [format, setFormat] = useState<DownloadFormat>("mp3");
  const [analysisStatus, setAnalysisStatus] = useState<AnalysisStatus>("idle");
  const [analysisMeta, setAnalysisMeta] = useState<AnalyzeMeta | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [pendingSelection, setPendingSelection] = useState<string | null>(null);
  const [showSupportModal, setShowSupportModal] = useState(false);
  const { queueItems, activeItems, completedItems, loading, error, actions } = useDownloadsState("createdAt");
  const lastEnqueuedRef = useRef<{ id: string; url: string } | null>(null);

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

  const latestAnalysisRef = useRef(0);

  useEffect(() => {
    const normalizedUrl = draftUrl.trim();
    if (!normalizedUrl) {
      if (pendingSelection) {
        return;
      }
      setAnalysisStatus("idle");
      setAnalysisMeta(null);
      setAnalysisError(null);
      notifyAnalysis({ status: "idle", meta: null, error: null, url: "" });
      return;
    }

    const requestId = Date.now();
    latestAnalysisRef.current = requestId;

    setAnalysisStatus("loading");
    setAnalysisMeta(null);
    setAnalysisError(null);
    notifyAnalysis({ status: "loading", meta: null, error: null, url: normalizedUrl });

    analyzeMedia(normalizedUrl)
      .then((meta) => {
        if (latestAnalysisRef.current !== requestId) {
          return;
        }
        setAnalysisStatus("success");
        setAnalysisMeta(meta);
        setAnalysisError(null);
        notifyAnalysis({ status: "success", meta, error: null, url: normalizedUrl });
      })
      .catch((err) => {
        if (latestAnalysisRef.current !== requestId) {
          return;
        }
        const message = err instanceof Error ? err.message : "Analyse impossible";
        setAnalysisStatus("error");
        setAnalysisMeta(null);
        setAnalysisError(message);
        notifyAnalysis({ status: "error", meta: null, error: message, url: normalizedUrl });
      });
  }, [draftUrl, notifyAnalysis, pendingSelection]);

  const handleDownload = async () => {
    const normalizedUrl = draftUrl.trim();
    if (!normalizedUrl) {
      toast.error("Collez une URL avant de lancer le téléchargement.");
      return;
    }

    const existing = [...queueItems, ...activeItems].find((item) => {
      const itemUrl = item.meta?.url ?? item.url;
      return itemUrl === normalizedUrl;
    });

    if (existing) {
      toast.info("Téléchargement déjà en file ou en cours.");
      return;
    }

    const lastEnqueued = lastEnqueuedRef.current;
    if (lastEnqueued && lastEnqueued.url === normalizedUrl) {
      toast.info("Téléchargement déjà ajouté récemment.");
      return;
    }

    try {
      setDownloadBusy(true);
      const { id, ids } = await enqueueDownload(normalizedUrl, format, analysisMeta ?? undefined);
      lastEnqueuedRef.current = { id, url: normalizedUrl };
      const meta = analysisMeta;
      const playlistCount = meta?.kind === "playlist" ? meta.playlist?.entries.length ?? 0 : 0;
      toast.success(
        meta?.kind === "playlist"
          ? `Playlist ajoutée (${playlistCount} éléments)`
          : "Téléchargement ajouté",
        {
          description: meta ? `${meta.title} • ${meta.uploader}` : normalizedUrl
        }
      );
      setPendingSelection(ids[0] ?? id);
      actions.refresh().catch((err) => {
        console.error("downloads: refresh after enqueue failed", err);
      });
      setDraftUrl("");
      setAnalysisStatus("idle");
      setAnalysisMeta(null);
      setAnalysisError(null);
      notifyAnalysis({ status: "idle", meta: null, error: null, url: "" });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Impossible de démarrer le téléchargement";
      toast.error(message);
    } finally {
      setDownloadBusy(false);
    }
  };

  useEffect(() => {
    const lastEnqueued = lastEnqueuedRef.current;
    if (!lastEnqueued) {
      return;
    }
    const stillPresent = [...queueItems, ...activeItems].some((item) => item.id === lastEnqueued.id);
    if (!stillPresent) {
      lastEnqueuedRef.current = null;
    }
  }, [queueItems, activeItems]);

  const handleSelect = (item: QueueItem) => {
    onSelectItem(item);
  };

  return (
    <div className="flex h-full flex-col gap-6">
      <header className="space-y-2">
        <p className="text-xs uppercase tracking-[0.3em] text-emerald/60">Manage</p>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-3xl font-semibold text-ink">Downloads</h2>
          <button
            type="button"
            onClick={() => setShowSupportModal(true)}
            className="rounded-full border border-emerald/20 px-3 py-2 text-xs font-semibold text-emerald transition hover:border-emerald/40 hover:bg-mint/20"
          >
            Plateformes prises en charge
          </button>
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
        downloadingItems={[...queueItems, ...activeItems]}
        completedItems={completedItems}
        loading={loading}
        selectedId={selectedItem?.id}
        onSelect={handleSelect}
        onPause={actions.pause}
        onResume={actions.resume}
        onCancel={actions.cancel}
        onClean={(id) => actions.remove(id)}
        onCleanAll={async () => {
          await Promise.all(completedItems.map((item) => actions.remove(item.id)));
          actions.refresh().catch((err) => {
            console.error("downloads: refresh after clean all failed", err);
          });
        }}
      />

      <div className="xl:hidden">
        <DetailPane
          item={selectedItem}
          analysis={{ status: analysisStatus, meta: analysisMeta, error: analysisError, url: draftUrl.trim() }}
        />
      </div>

      <PlatformSupportModal open={showSupportModal} onOpenChange={setShowSupportModal} />
    </div>
  );
}
