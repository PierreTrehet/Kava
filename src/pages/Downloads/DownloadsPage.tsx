
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { cn } from "@/lib/cn";
import { PasteBar } from "./PasteBar";
import { QueueList } from "./QueueList";
import { enqueueDownloadRequest, useDownloadsState } from "./state";
import type { QueueItem, AnalyzeMeta, AnalysisStatus, DownloadFormat } from "./types";
import { analyzeMedia } from "./ipc";
import { DetailPane } from "./DetailPane";
import { PlatformSupportModal } from "@/components/library/PlatformSupportModal";
import type { MediaFormat } from "@/lib/ipc";
import { describeFormat, formatResolution, humanizeBitrate, humanizeBytes } from "@/features/analysis/format-utils";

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

type DownloadPlan = {
  format: MediaFormat;
  audioId?: string | null;
};

const pickBestAudio = (video: MediaFormat, audios: MediaFormat[]): MediaFormat | undefined => {
  if (!audios.length) {
    return undefined;
  }
  const desiredExt = (video.displayExt ?? video.containerExt)?.toLowerCase();
  const sameExt = desiredExt
    ? audios.filter((audio) => (audio.displayExt ?? audio.containerExt)?.toLowerCase() === desiredExt)
    : [];
  const candidates = sameExt.length ? sameExt : audios;
  return candidates.reduce((best, current) => {
    const currentScore = current.abr ?? current.tbr ?? 0;
    const bestScore = best?.abr ?? best?.tbr ?? 0;
    if (currentScore === bestScore) {
      const currentSize = current.filesize ?? current.filesizeApprox ?? 0;
      const bestSize = best?.filesize ?? best?.filesizeApprox ?? 0;
      return currentSize > bestSize ? current : best;
    }
    return currentScore > bestScore ? current : best;
  });
};

const resolveContainer = (format: MediaFormat): string | undefined => {
  const ext = format.displayExt ?? format.containerExt;
  if (!ext) {
    return undefined;
  }
  const lower = ext.toLowerCase();
  if (lower === "mp4" || lower === "webm" || lower === "mkv") {
    return lower;
  }
  if (lower === "m4a") {
    return "mp4";
  }
  return undefined;
};

const formatTypeLabel = (format: MediaFormat) => {
  switch (format.kind) {
    case "progressive":
      return "Progressif";
    case "video":
      return "Vidéo";
    case "audio":
      return "Audio";
    case "subtitle":
      return "Sous-titre";
    default:
      return "Autre";
  }
};

export function DownloadsPage({ selectedItem, onSelectItem, onAnalysisMetaChange }: DownloadsPageProps) {
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [draftUrl, setDraftUrl] = useState("");
  const [selectedPasteFormat, setSelectedPasteFormat] = useState<DownloadFormat>("mp3");
  const [analysisStatus, setAnalysisStatus] = useState<AnalysisStatus>("idle");
  const [analysisMeta, setAnalysisMeta] = useState<AnalyzeMeta | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [pendingSelection, setPendingSelection] = useState<string | null>(null);
  const [showSupportModal, setShowSupportModal] = useState(false);
  const [audioChoices, setAudioChoices] = useState<Record<string, string>>({});
  const { queueItems, activeItems, completedItems, loading, error, actions } = useDownloadsState("createdAt");
  const lastEnqueuedRef = useRef<{ id: string; url: string } | null>(null);
  const latestAnalysisRef = useRef(0);

  const allItems = useMemo(() => [...queueItems, ...activeItems], [queueItems, activeItems]);

  const notifyAnalysis = useCallback(
    (payload: { status: AnalysisStatus; meta: AnalyzeMeta | null; error?: string | null; url: string }) => {
      onAnalysisMetaChange?.(payload);
    },
    [onAnalysisMetaChange]
  );

  useEffect(() => {
    if (draftUrl.trim()) {
      return;
    }
    if (!selectedItem && allItems.length > 0) {
      onSelectItem(allItems[0]);
    }
  }, [draftUrl, allItems, onSelectItem, selectedItem]);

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

  useEffect(() => {
    const normalizedUrl = draftUrl.trim();
    if (!normalizedUrl) {
      if (pendingSelection) {
        return;
      }
      setAnalysisStatus("idle");
      setAnalysisMeta(null);
      setAnalysisError(null);
      setAudioChoices({});
      notifyAnalysis({ status: "idle", meta: null, error: null, url: "" });
      return;
    }

    const requestId = Date.now();
    latestAnalysisRef.current = requestId;

    setAnalysisStatus("loading");
    setAnalysisMeta(null);
    setAnalysisError(null);
    setAudioChoices({});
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
        setAudioChoices({});
        notifyAnalysis({ status: "error", meta: null, error: message, url: normalizedUrl });
      });
  }, [draftUrl, notifyAnalysis, pendingSelection]);

  const progressiveFormats = useMemo(() => {
    if (!analysisMeta) {
      return [] as MediaFormat[];
    }
    return analysisMeta.formats
      .filter((format) => format.kind === "progressive" && !format.isDrm)
      .sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || (b.fps ?? 0) - (a.fps ?? 0));
  }, [analysisMeta]);

  const adaptiveVideoFormats = useMemo(() => {
    if (!analysisMeta) {
      return [] as MediaFormat[];
    }
    return analysisMeta.formats
      .filter((format) => format.kind === "video" && !format.isDrm)
      .sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || (b.tbr ?? 0) - (a.tbr ?? 0));
  }, [analysisMeta]);

  const audioFormats = useMemo(() => {
    if (!analysisMeta) {
      return [] as MediaFormat[];
    }
    return analysisMeta.formats
      .filter((format) => format.kind === "audio" && !format.isDrm)
      .sort((a, b) => (b.abr ?? b.tbr ?? 0) - (a.abr ?? a.tbr ?? 0));
  }, [analysisMeta]);

  const subtitleFormats = useMemo(() => {
    if (!analysisMeta) {
      return [] as MediaFormat[];
    }
    return analysisMeta.formats
      .filter((format) => format.kind === "subtitle" && !format.isDrm)
      .sort((a, b) => a.language?.localeCompare(b.language ?? "") ?? 0);
  }, [analysisMeta]);

  useEffect(() => {
    if (!analysisMeta) {
      setAudioChoices({});
      return;
    }
    const defaults: Record<string, string> = {};
    adaptiveVideoFormats.forEach((video) => {
      const best = pickBestAudio(video, audioFormats);
      if (best) {
        defaults[video.formatId] = best.formatId;
      }
    });
    setAudioChoices(defaults);
  }, [analysisMeta, adaptiveVideoFormats, audioFormats]);

  const resetAnalysisState = useCallback(() => {
    setDraftUrl("");
    setAnalysisStatus("idle");
    setAnalysisMeta(null);
    setAnalysisError(null);
    setAudioChoices({});
    notifyAnalysis({ status: "idle", meta: null, error: null, url: "" });
  }, [notifyAnalysis]);

  const handleDownloadFormat = useCallback(
    async (choice: DownloadPlan) => {
      const normalizedUrl = draftUrl.trim();
      if (!normalizedUrl) {
        toast.error("Collez une URL avant de lancer le téléchargement.");
        return;
      }
      if (!analysisMeta) {
        toast.error("Analyse en cours. Veuillez patienter.");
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

      const { format, audioId } = choice;
      const isVideo = format.kind === "video" || format.kind === "progressive";
      const isAudio = format.kind === "audio";

      if (format.kind === "video" && !audioId) {
        toast.error("Sélectionnez une piste audio pour cette vidéo.");
        return;
      }

      let formatSelector = format.formatId;
      if (format.kind === "video" && audioId) {
        formatSelector = `${format.formatId}+${audioId}`;
      }

      const target = isAudio ? "audio" : "video";
      const videoFmt = isVideo ? resolveContainer(format) : undefined;

      try {
        setDownloadBusy(true);
        const { id, ids } = await enqueueDownloadRequest({
          url: normalizedUrl,
          formatSelector,
          target,
          audioFmt: undefined,
          videoFmt,
          meta: analysisMeta
        });

        lastEnqueuedRef.current = { id, url: normalizedUrl };
        const playlistCount = analysisMeta.kind === "playlist" ? analysisMeta.playlist?.entries.length ?? 0 : 0;
        toast.success(
          analysisMeta.kind === "playlist" ? `Playlist ajoutée (${playlistCount} éléments)` : "Téléchargement ajouté",
          {
            description: `${analysisMeta.title} • ${analysisMeta.uploader}`
          }
        );

        setPendingSelection(ids[0] ?? id);
        actions.refresh().catch((err) => {
          console.error("downloads: refresh after enqueue failed", err);
        });
        resetAnalysisState();
      } catch (err) {
        const message = err instanceof Error ? err.message : "Impossible de démarrer le téléchargement";
        toast.error(message);
      } finally {
        setDownloadBusy(false);
      }
    },
    [actions, activeItems, analysisMeta, draftUrl, queueItems, resetAnalysisState]
  );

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

  const handleSelectQueueItem = (item: QueueItem) => {
    onSelectItem(item);
  };

  const getQuickChoice = useCallback((): DownloadPlan | null => {
    if (progressiveFormats.length > 0) {
      return { format: progressiveFormats[0] };
    }
    if (adaptiveVideoFormats.length > 0) {
      const video = adaptiveVideoFormats[0];
      const audioId = audioChoices[video.formatId] ?? pickBestAudio(video, audioFormats)?.formatId ?? null;
      return { format: video, audioId };
    }
    if (audioFormats.length > 0) {
      return { format: audioFormats[0] };
    }
    return null;
  }, [progressiveFormats, adaptiveVideoFormats, audioChoices, audioFormats]);

  const handleQuickDownload = useCallback(() => {
    const choice = getQuickChoice();
    if (!choice) {
      toast.error("Aucun format disponible pour cette URL.");
      return;
    }
    handleDownloadFormat(choice);
  }, [getQuickChoice, handleDownloadFormat]);

  const renderFormatsTable = () => {
    if (!analysisMeta || analysisStatus !== "success") {
      return null;
    }
    const nothingAvailable =
      progressiveFormats.length === 0 && adaptiveVideoFormats.length === 0 && audioFormats.length === 0;
    if (nothingAvailable) {
      return (
        <p className="rounded-2xl border border-dashed border-emerald/30 bg-mint/10 px-4 py-6 text-sm text-emerald/70">
          Aucun format exploitable n'a été détecté pour cette URL.
        </p>
      );
    }

    const renderRow = (format: MediaFormat, action: React.ReactNode, extra?: React.ReactNode) => (
      <tr key={format.formatId} className="border-t border-white/10 bg-white/5">
        <td className="px-3 py-2 text-sm text-ink/80">{formatTypeLabel(format)}</td>
        <td className="px-3 py-2">
          <p className="text-sm font-semibold text-ink">{describeFormat(format) || format.formatId}</p>
          <div className="text-xs text-ink/60 space-x-2">
            {formatResolution(format) ? <span>{formatResolution(format)}</span> : null}
            {format.videoCodec ? <span>{format.videoCodec.toUpperCase()}</span> : null}
            {format.audioCodec ? <span>{format.audioCodec.toUpperCase()}</span> : null}
            {format.dynamicRange ? <span>{format.dynamicRange.toUpperCase()}</span> : null}
          </div>
          {format.formatNote ? (
            <p className="text-[11px] text-ink/50">{format.formatNote}</p>
          ) : null}
          {extra}
        </td>
        <td className="px-3 py-2 text-sm text-ink/70">
          {humanizeBitrate(format.kind === "audio" ? format.abr ?? format.tbr : format.tbr) || "—"}
        </td>
        <td className="px-3 py-2 text-sm text-ink/70">
          {humanizeBytes(format.filesize ?? format.filesizeApprox) || "—"}
        </td>
        <td className="px-3 py-2 text-right">{action}</td>
      </tr>
    );

    const tables: React.ReactNode[] = [];

    if (progressiveFormats.length > 0) {
      tables.push(
        <section key="progressive" className="space-y-2">
          <header className="flex items-center justify-between">
            <h4 className="text-sm font-semibold text-ink">Vidéo progressive</h4>
            <span className="text-xs text-ink/60">Flux vidéo avec audio intégré.</span>
          </header>
          <div className="overflow-hidden rounded-2xl border border-white/10">
            <table className="min-w-full bg-white/5 text-sm text-ink">
              <thead className="bg-black/10 text-xs uppercase text-ink/60">
                <tr>
                  <th className="px-3 py-2 text-left">Type</th>
                  <th className="px-3 py-2 text-left">Détails</th>
                  <th className="px-3 py-2 text-left">Débit</th>
                  <th className="px-3 py-2 text-left">Taille</th>
                  <th className="px-3 py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {progressiveFormats.map((format) =>
                  renderRow(
                    format,
                    <button
                      type="button"
                      disabled={downloadBusy}
                      onClick={() => handleDownloadFormat({ format })}
                      className={cn(
                        "rounded-full bg-emerald px-3 py-1 text-xs font-semibold text-white transition",
                        downloadBusy && "opacity-50"
                      )}
                    >
                      {downloadBusy ? "En cours…" : "Télécharger"}
                    </button>
                  )
                )}
              </tbody>
            </table>
          </div>
        </section>
      );
    }

    if (adaptiveVideoFormats.length > 0) {
      tables.push(
        <section key="adaptive" className="space-y-2">
          <header className="flex items-center justify-between">
            <h4 className="text-sm font-semibold text-ink">Vidéo adaptative</h4>
            <span className="text-xs text-ink/60">Sélectionnez une piste audio compatible.</span>
          </header>
          <div className="overflow-hidden rounded-2xl border border-white/10">
            <table className="min-w-full bg-white/5 text-sm text-ink">
              <thead className="bg-black/10 text-xs uppercase text-ink/60">
                <tr>
                  <th className="px-3 py-2 text-left">Type</th>
                  <th className="px-3 py-2 text-left">Détails</th>
                  <th className="px-3 py-2 text-left">Débit</th>
                  <th className="px-3 py-2 text-left">Taille</th>
                  <th className="px-3 py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {adaptiveVideoFormats.map((format) => {
                  const audioId = audioChoices[format.formatId];
                  const hasAudioOptions = audioFormats.length > 0;
                  const audioSelect = hasAudioOptions ? (
                    <div className="mt-2 text-xs text-ink/70">
                      <label className="mr-2 font-semibold text-ink">Audio associé :</label>
                      <select
                        value={audioId ?? ""}
                        onChange={(event) =>
                          setAudioChoices((prev) => ({ ...prev, [format.formatId]: event.target.value }))
                        }
                        className="rounded-md border border-emerald/20 bg-white px-2 py-1 text-xs text-ink focus:border-emerald/40 focus:outline-none focus:ring-2 focus:ring-emerald/20"
                      >
                        {audioFormats.map((audio) => (
                          <option key={audio.formatId} value={audio.formatId}>
                            {describeFormat(audio) || audio.formatId}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <p className="mt-2 text-[11px] text-red-500">Aucune piste audio disponible.</p>
                  );

                  return renderRow(
                    format,
                    <button
                      type="button"
                      disabled={downloadBusy || !audioId}
                      onClick={() => handleDownloadFormat({ format, audioId })}
                      className={cn(
                        "rounded-full bg-emerald px-3 py-1 text-xs font-semibold text-white transition",
                        (downloadBusy || !audioId) && "opacity-50"
                      )}
                    >
                      {downloadBusy ? "En cours…" : "Télécharger"}
                    </button>,
                    audioSelect
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      );
    }

    if (audioFormats.length > 0) {
      tables.push(
        <section key="audio" className="space-y-2">
          <header className="flex items-center justify-between">
            <h4 className="text-sm font-semibold text-ink">Pistes audio</h4>
            <span className="text-xs text-ink/60">Téléchargez l'audio sans conversion.</span>
          </header>
          <div className="overflow-hidden rounded-2xl border border-white/10">
            <table className="min-w-full bg-white/5 text-sm text-ink">
              <thead className="bg-black/10 text-xs uppercase text-ink/60">
                <tr>
                  <th className="px-3 py-2 text-left">Type</th>
                  <th className="px-3 py-2 text-left">Détails</th>
                  <th className="px-3 py-2 text-left">Débit</th>
                  <th className="px-3 py-2 text-left">Taille</th>
                  <th className="px-3 py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {audioFormats.map((format) =>
                  renderRow(
                    format,
                    <button
                      type="button"
                      disabled={downloadBusy}
                      onClick={() => handleDownloadFormat({ format })}
                      className={cn(
                        "rounded-full bg-emerald px-3 py-1 text-xs font-semibold text-white transition",
                        downloadBusy && "opacity-50"
                      )}
                    >
                      {downloadBusy ? "En cours…" : "Télécharger"}
                    </button>
                  )
                )}
              </tbody>
            </table>
          </div>
        </section>
      );
    }

    if (subtitleFormats.length > 0) {
      tables.push(
        <section key="subtitles" className="space-y-1 rounded-2xl border border-dashed border-emerald/30 bg-mint/10 p-3 text-xs text-ink/70">
          <p className="font-semibold text-ink">Sous-titres détectés</p>
          <ul className="list-inside list-disc space-y-1">
            {subtitleFormats.map((format) => (
              <li key={format.formatId}>
                {format.language?.toUpperCase() ?? "Langue inconnue"} · {(format.displayExt ?? format.containerExt ?? "SUB").toUpperCase()}
              </li>
            ))}
          </ul>
          <p className="text-[11px] text-ink/50">Le téléchargement des sous-titres sera proposé dans une prochaine version.</p>
        </section>
      );
    }

    return <div className="space-y-5">{tables}</div>;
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
      </header>

      <PasteBar
        value={draftUrl}
        format={selectedPasteFormat}
        analyzing={analysisStatus === "loading"}
        downloadBusy={downloadBusy}
        downloadDisabled={!draftUrl.trim() || downloadBusy}
        onValueChange={setDraftUrl}
        onFormatChange={setSelectedPasteFormat}
        onDownload={handleQuickDownload}
        showActions={analysisStatus === "success" && !!analysisMeta}
      />

      {analysisStatus === "success" && analysisMeta ? (
        <div className="space-y-4 rounded-2xl border border-white/10 bg-white/70 p-4 shadow-soft">
          <div className="flex flex-wrap items-center gap-3">
            <div className="space-y-1">
              <h3 className="text-lg font-semibold text-ink">{analysisMeta.title}</h3>
              <p className="text-sm text-ink/70">{analysisMeta.uploader}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-ink/60">
              <span className="rounded-full border border-emerald/20 px-3 py-1 uppercase text-emerald">
                Source : {analysisMeta.kind === "playlist" ? "Playlist" : "Single"}
              </span>
              <span className="rounded-full border border-emerald/20 px-3 py-1 uppercase text-emerald">
                Licence : {analysisMeta.license}
              </span>
            </div>
          </div>
          {renderFormatsTable()}
        </div>
      ) : null}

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
        selectedId={selectedItem?.id ?? null}
        onSelect={handleSelectQueueItem}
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
