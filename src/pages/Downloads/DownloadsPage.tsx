import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { cn } from "@/lib/cn";
import { PasteBar } from "./PasteBar";
import { QueueList } from "./QueueList";
import { enqueueDownloadRequest, useDownloadsState } from "./state";
import type { QueueItem, AnalyzeMeta, AnalysisStatus } from "./types";
import { analyzeMedia } from "./ipc";
import { DetailPane } from "./DetailPane";
import { PlatformSupportModal } from "@/components/library/PlatformSupportModal";
import type { MediaFormat } from "@/lib/ipc";
import { FormatListSection, describeFormat } from "@/features/analysis/format-utils";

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

type FormatSelection =
  | { mode: "progressive"; formatId: string }
  | { mode: "video"; videoId: string; audioId: string | null }
  | { mode: "audio"; audioId: string };

type AudioConversionOption = "source" | "mp3" | "m4a" | "flac" | "opus" | "wav";
type VideoContainerOption = "auto" | "mp4" | "webm" | "mkv";

const AUDIO_CONVERSION_OPTIONS: { value: AudioConversionOption; label: string }[] = [
  { value: "source", label: "Sans conversion (original)" },
  { value: "mp3", label: "MP3" },
  { value: "m4a", label: "M4A / AAC" },
  { value: "flac", label: "FLAC" },
  { value: "opus", label: "Opus" },
  { value: "wav", label: "WAV" }
];

const VIDEO_CONTAINER_OPTIONS: { value: VideoContainerOption; label: string }[] = [
  { value: "mp4", label: "MP4" },
  { value: "webm", label: "WebM" },
  { value: "mkv", label: "MKV" },
  { value: "auto", label: "Automatique" }
];

export function DownloadsPage({ selectedItem, onSelectItem, onAnalysisMetaChange }: DownloadsPageProps) {
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [draftUrl, setDraftUrl] = useState("");
  const [analysisStatus, setAnalysisStatus] = useState<AnalysisStatus>("idle");
  const [analysisMeta, setAnalysisMeta] = useState<AnalyzeMeta | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [pendingSelection, setPendingSelection] = useState<string | null>(null);
  const [showSupportModal, setShowSupportModal] = useState(false);
  const [formatSelection, setFormatSelection] = useState<FormatSelection | null>(null);
  const [audioConversion, setAudioConversion] = useState<AudioConversionOption>("mp3");
  const [videoContainer, setVideoContainer] = useState<VideoContainerOption>("mp4");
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

  const formatMap = useMemo(() => {
    if (!analysisMeta) {
      return new Map<string, MediaFormat>();
    }
    return new Map(analysisMeta.formats.map((format) => [format.formatId, format]));
  }, [analysisMeta]);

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
    const normalizedUrl = draftUrl.trim();
    if (!normalizedUrl) {
      if (pendingSelection) {
        return;
      }
      setAnalysisStatus("idle");
      setAnalysisMeta(null);
      setAnalysisError(null);
      notifyAnalysis({ status: "idle", meta: null, error: null, url: "" });
      setFormatSelection(null);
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

  useEffect(() => {
    if (!analysisMeta) {
      setFormatSelection(null);
      return;
    }

    const containerFromExt = (ext?: string): VideoContainerOption => {
      const lower = ext?.toLowerCase();
      if (lower === "mp4") {
        return "mp4";
      }
      if (lower === "webm") {
        return "webm";
      }
      if (lower === "mkv") {
        return "mkv";
      }
      return "auto";
    };

    if (progressiveFormats.length > 0) {
      setFormatSelection({ mode: "progressive", formatId: progressiveFormats[0].formatId });
      setVideoContainer(containerFromExt(progressiveFormats[0].displayExt ?? progressiveFormats[0].containerExt));
      setAudioConversion("mp3");
      return;
    }

    if (adaptiveVideoFormats.length > 0) {
      const bestAudio = audioFormats[0];
      setFormatSelection({
        mode: "video",
        videoId: adaptiveVideoFormats[0].formatId,
        audioId: bestAudio?.formatId ?? null
      });
      setVideoContainer(containerFromExt(adaptiveVideoFormats[0].displayExt ?? adaptiveVideoFormats[0].containerExt));
      setAudioConversion("mp3");
      return;
    }

    if (audioFormats.length > 0) {
      setFormatSelection({ mode: "audio", audioId: audioFormats[0].formatId });
      setAudioConversion("mp3");
      return;
    }

    setFormatSelection(null);
  }, [analysisMeta, progressiveFormats, adaptiveVideoFormats, audioFormats]);

  useEffect(() => {
    if (formatSelection?.mode === "video" && !formatSelection.audioId) {
      const fallback = audioFormats[0];
      if (fallback) {
        setFormatSelection({
          mode: "video",
          videoId: formatSelection.videoId,
          audioId: fallback.formatId
        });
      }
    }
  }, [formatSelection, audioFormats]);

  const formatSelector = useMemo(() => {
    if (!formatSelection) {
      return null;
    }
    switch (formatSelection.mode) {
      case "progressive":
        return formatSelection.formatId;
      case "audio":
        return formatSelection.audioId;
      case "video": {
        if (formatSelection.audioId) {
          return `${formatSelection.videoId}+${formatSelection.audioId}`;
        }
        const fallback = audioFormats[0]?.formatId;
        return fallback ? `${formatSelection.videoId}+${fallback}` : null;
      }
    }
  }, [formatSelection, audioFormats]);

  const selectionSummary = useMemo(() => {
    if (!formatSelection) {
      return "Aucune sélection";
    }
    switch (formatSelection.mode) {
      case "progressive":
        return describeFormat(formatMap.get(formatSelection.formatId)) || formatSelection.formatId;
      case "video": {
        const videoFormat = formatMap.get(formatSelection.videoId);
        const audioFormat = formatSelection.audioId ? formatMap.get(formatSelection.audioId) : undefined;
        const parts = [];
        if (videoFormat) {
          parts.push(`Vidéo : ${describeFormat(videoFormat)}`);
        }
        parts.push(audioFormat ? `Audio : ${describeFormat(audioFormat)}` : "Audio : sélection requise");
        return parts.join(" • ");
      }
      case "audio":
        return describeFormat(formatMap.get(formatSelection.audioId)) || formatSelection.audioId;
    }
  }, [formatSelection, formatMap]);

  const target: "audio" | "video" = formatSelection?.mode === "audio" ? "audio" : "video";

  const audioFmtPayload: AudioConversionOption | undefined =
    formatSelection?.mode === "audio" && audioConversion !== "source" ? audioConversion : undefined;

  const videoFmtPayload: VideoContainerOption | undefined =
    target === "video" && videoContainer !== "auto" ? videoContainer : undefined;

  const outputSummary =
    target === "audio"
      ? audioFmtPayload
        ? `Conversion en ${audioFmtPayload.toUpperCase()}`
        : "Fichier audio original"
      : videoFmtPayload
      ? `Fusion en ${videoFmtPayload.toUpperCase()}`
      : "Conteneur vidéo automatique";

  const canEnqueue = Boolean(
    formatSelection &&
      formatSelector &&
      (formatSelection.mode !== "video" || formatSelection.audioId || audioFormats.length > 0)
  );

  const handleEnqueue = async () => {
    const normalizedUrl = draftUrl.trim();
    if (!normalizedUrl) {
      toast.error("Collez une URL avant de lancer le téléchargement.");
      return;
    }

    if (!analysisMeta || !formatSelection || !formatSelector) {
      toast.error("Analyse incomplète. Veuillez patienter.");
      return;
    }

    if (formatSelection.mode === "video" && !formatSelection.audioId && audioFormats.length === 0) {
      toast.error("Aucune piste audio disponible pour cette vidéo.");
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
      const { id, ids } = await enqueueDownloadRequest({
        url: normalizedUrl,
        formatSelector,
        target,
        audioFmt:
          audioFmtPayload === undefined
            ? undefined
            : audioFmtPayload === "m4a"
            ? "aac"
            : audioFmtPayload,
        videoFmt: videoFmtPayload,
        meta: analysisMeta
      });
      lastEnqueuedRef.current = { id, url: normalizedUrl };
      const meta = analysisMeta;
      const playlistCount = meta.kind === "playlist" ? meta.playlist?.entries.length ?? 0 : 0;
      toast.success(
        meta.kind === "playlist" ? `Playlist ajoutée (${playlistCount} éléments)` : "Téléchargement ajouté",
        {
          description: `${meta.title} • ${meta.uploader}`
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
      setFormatSelection(null);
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
      </header>

      <PasteBar
        value={draftUrl}
        format="mp3"
        analyzing={analysisStatus === "loading"}
        downloadBusy={downloadBusy}
        downloadDisabled={!draftUrl.trim()}
        onValueChange={setDraftUrl}
        onFormatChange={() => undefined}
        onDownload={() => undefined}
        showActions={false}
      />

      {analysisStatus === "success" && analysisMeta ? (
        <div className="grid gap-4 rounded-2xl border border-white/10 bg-white/70 p-4 shadow-soft md:grid-cols-[minmax(0,1fr)_240px]">
          <div className="space-y-4">
            <div className="space-y-2">
              <h3 className="text-lg font-semibold text-ink">Options de téléchargement</h3>
              <p className="text-xs text-ink/70">Choisissez un format disponible, puis ajustez le post-traitement.</p>
              <div className="rounded-lg border border-emerald/20 bg-mint/20 p-3 text-xs text-emerald/80">
                <p>{selectionSummary}</p>
                <p className="mt-1 text-[11px] text-emerald/60">Sortie : {outputSummary}</p>
              </div>
            </div>

            <div className="space-y-4">
              <FormatListSection
                title="Vidéo progressive"
                description="Flux vidéo avec audio intégré."
                formats={progressiveFormats}
                onSelect={(format) => setFormatSelection({ mode: "progressive", formatId: format.formatId })}
                isSelected={(format) =>
                  formatSelection?.mode === "progressive" && formatSelection.formatId === format.formatId
                }
              />

              <FormatListSection
                title="Vidéo adaptative"
                description="Sélectionnez une vidéo seule, puis associez une piste audio."
                formats={adaptiveVideoFormats}
                onSelect={(format) =>
                  setFormatSelection((previous) => {
                    const retainedAudio =
                      previous && previous.mode === "video" && previous.audioId
                        ? previous.audioId
                        : audioFormats[0]?.formatId ?? null;
                    return { mode: "video", videoId: format.formatId, audioId: retainedAudio };
                  })
                }
                isSelected={(format) =>
                  formatSelection?.mode === "video" && formatSelection.videoId === format.formatId
                }
              />

              <FormatListSection
                title="Pistes audio"
                description={
                  formatSelection?.mode === "video"
                    ? "Sélectionnez l'audio à associer à la vidéo."
                    : "Choisissez un flux audio pour le téléchargement."
                }
                formats={audioFormats}
                onSelect={(format) =>
                  setFormatSelection((previous) => {
                    if (previous && previous.mode === "video") {
                      return { mode: "video", videoId: previous.videoId, audioId: format.formatId };
                    }
                    return { mode: "audio", audioId: format.formatId };
                  })
                }
                isSelected={(format) =>
                  (formatSelection?.mode === "audio" && formatSelection.audioId === format.formatId) ||
                  (formatSelection?.mode === "video" && formatSelection.audioId === format.formatId)
                }
              />

              {subtitleFormats.length > 0 ? (
                <div className="space-y-2 rounded-lg border border-dashed border-emerald/20 bg-mint/10 p-3 text-xs text-emerald/70">
                  <p className="font-semibold text-emerald">Sous-titres détectés</p>
                  <ul className="list-inside list-disc space-y-1">
                    {subtitleFormats.map((format) => (
                      <li key={format.formatId}>
                        {format.language?.toUpperCase() ?? "Langue inconnue"} · {format.displayExt?.toUpperCase() ?? format.containerExt?.toUpperCase() ?? "SUB"}
                      </li>
                    ))}
                  </ul>
                  <p className="text-[11px] text-emerald/50">
                    Le téléchargement des sous-titres sera proposé dans une prochaine version.
                  </p>
                </div>
              ) : null}

              <div className="space-y-3 rounded-lg border border-white/10 bg-white/60 p-3">
                {formatSelection?.mode === "audio" ? (
                  <label className="flex flex-col gap-1 text-xs text-ink/70">
                    <span className="font-semibold text-ink">Conversion audio</span>
                    <select
                      value={audioConversion}
                      onChange={(event) => setAudioConversion(event.target.value as AudioConversionOption)}
                      className="rounded-md border border-emerald/20 bg-white px-3 py-2 text-sm text-ink focus:border-emerald/40 focus:outline-none focus:ring-2 focus:ring-emerald/20"
                    >
                      {AUDIO_CONVERSION_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <label className="flex flex-col gap-1 text-xs text-ink/70">
                    <span className="font-semibold text-ink">Conteneur de sortie</span>
                    <select
                      value={videoContainer}
                      onChange={(event) => setVideoContainer(event.target.value as VideoContainerOption)}
                      className="rounded-md border border-emerald/20 bg-white px-3 py-2 text-sm text-ink focus:border-emerald/40 focus:outline-none focus:ring-2 focus:ring-emerald/20"
                    >
                      {VIDEO_CONTAINER_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <p className="text-[11px] text-ink/50">
                  Les métadonnées et miniatures seront intégrées lorsque c&apos;est possible.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={handleEnqueue}
                  disabled={!canEnqueue || downloadBusy}
                  className={cn(
                    "inline-flex items-center justify-center gap-2 rounded-2xl bg-emerald px-4 py-2 text-sm font-semibold text-white transition",
                    "hover:bg-emerald/90",
                    (!canEnqueue || downloadBusy) && "cursor-not-allowed opacity-50"
                  )}
                >
                  {downloadBusy ? "Ajout en cours..." : "Ajouter à la file"}
                </button>
                {downloadBusy ? <span className="text-emerald/60">Lancement du téléchargement…</span> : null}
              </div>
            </div>
          </div>
          <div className="hidden flex-col gap-2 text-sm text-ink/70 md:flex">
            <p>
              • Sélectionnez un format vidéo progressif pour un fichier clé en main.
              <br />• Pour la meilleure qualité, choisissez une vidéo adaptative et une piste audio haute fidélité.
            </p>
            <p>
              Les conversions audio et remux sont facultatifs. Pour garantir la compatibilité maximale, sélectionnez MP4 + AAC.
            </p>
          </div>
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
