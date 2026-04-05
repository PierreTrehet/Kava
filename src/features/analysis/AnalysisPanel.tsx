import { useCallback, useEffect, useMemo, useState } from "react";

import { useShortcut } from "@/hooks/useShortcut";
import { analyzeUrl, type MediaFormat, type MediaMeta } from "@/lib/ipc";
import { cn } from "@/lib/cn";
import { useQueueStore } from "@/store/queueStore";
import { FormatListSection, describeFormat } from "./format-utils";

type AnalyzeStatus = "idle" | "loading" | "success" | "error";

type DownloadStatus = "idle" | "loading" | "success" | "error";

const SUPPORTED_SOURCES = [
  "YouTube",
  "SoundCloud",
  "TikTok",
  "Twitch",
  "Instagram",
  "Twitter/X",
  "Podcast RSS"
];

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

export function AnalysisPanel({ onShowLibrary }: { onShowLibrary: () => void }) {
  const [url, setUrl] = useState("");
  const [status, setStatus] = useState<AnalyzeStatus>("idle");
  const [meta, setMeta] = useState<MediaMeta | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [downloadStatus, setDownloadStatus] = useState<DownloadStatus>("idle");
  const [formatSelection, setFormatSelection] = useState<FormatSelection | null>(null);
  const [audioConversion, setAudioConversion] = useState<AudioConversionOption>("mp3");
  const [videoContainer, setVideoContainer] = useState<VideoContainerOption>("mp4");
  const enqueue = useQueueStore((state) => state.enqueue);

  useShortcut("ctrl+v", () => {
    navigator.clipboard.readText().then(setUrl).catch(() => undefined);
  });

  const handleAnalyze = useCallback(async () => {
    if (!url.trim()) {
      return;
    }

    setStatus("loading");
    setDownloadStatus("idle");
    setError(null);

    try {
      console.log("[analysis] analyze request", url.trim());
      const response = await analyzeUrl({ url: url.trim() });
      console.log("[analysis] analyze response", response);
      if (response.ok && response.meta) {
        setMeta(response.meta);
        setStatus("success");
      } else {
        setMeta(null);
        setStatus("error");
        setError(response.reason ?? "Analyse impossible");
      }
    } catch (err) {
      console.error("[analysis] analyze failure", err);
      setMeta(null);
      setStatus("error");
      setError(err instanceof Error ? err.message : "Analyse impossible");
    }
  }, [url]);

  const formatMap = useMemo(() => {
    if (!meta) {
      return new Map<string, MediaFormat>();
    }
    return new Map(meta.formats.map((fmt) => [fmt.formatId, fmt]));
  }, [meta]);

  const progressiveFormats = useMemo(() => {
    if (!meta) {
      return [] as MediaFormat[];
    }
    return meta.formats
      .filter((fmt) => fmt.kind === "progressive" && !fmt.isDrm)
      .sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || (b.fps ?? 0) - (a.fps ?? 0));
  }, [meta]);

  const adaptiveVideoFormats = useMemo(() => {
    if (!meta) {
      return [] as MediaFormat[];
    }
    return meta.formats
      .filter((fmt) => fmt.kind === "video" && !fmt.isDrm)
      .sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || (b.tbr ?? 0) - (a.tbr ?? 0));
  }, [meta]);

  const audioFormats = useMemo(() => {
    if (!meta) {
      return [] as MediaFormat[];
    }
    return meta.formats
      .filter((fmt) => fmt.kind === "audio" && !fmt.isDrm)
      .sort((a, b) => (b.abr ?? b.tbr ?? 0) - (a.abr ?? a.tbr ?? 0));
  }, [meta]);

  const subtitleFormats = useMemo(() => {
    if (!meta) {
      return [] as MediaFormat[];
    }
    return meta.formats
      .filter((fmt) => fmt.kind === "subtitle" && !fmt.isDrm)
      .sort((a, b) => a.language?.localeCompare(b.language ?? "") ?? 0);
  }, [meta]);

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
      case "progressive": {
        const format = formatMap.get(formatSelection.formatId);
        return format ? `Vidéo progressive · ${describeFormat(format)}` : `Format ${formatSelection.formatId}`;
      }
      case "video": {
        const videoFormat = formatMap.get(formatSelection.videoId);
        const audioFormat = formatSelection.audioId ? formatMap.get(formatSelection.audioId) : undefined;
        const parts = [];
        if (videoFormat) {
          parts.push(`Vidéo : ${describeFormat(videoFormat)}`);
        }
        parts.push(
          audioFormat ? `Audio : ${describeFormat(audioFormat)}` : "Audio : sélection requise"
        );
        return parts.join(" • ");
      }
      case "audio": {
        const format = formatMap.get(formatSelection.audioId);
        return format ? `Audio : ${describeFormat(format)}` : `Format ${formatSelection.audioId}`;
      }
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

  const handleSelectProgressive = useCallback(
    (format: MediaFormat) => {
      setFormatSelection({ mode: "progressive", formatId: format.formatId });
    },
    []
  );

  const handleSelectVideo = useCallback(
    (format: MediaFormat) => {
      setFormatSelection((previous) => {
        const retainedAudio =
          previous && previous.mode === "video" && previous.audioId
            ? previous.audioId
            : audioFormats[0]?.formatId ?? null;
        return {
          mode: "video",
          videoId: format.formatId,
          audioId: retainedAudio
        };
      });
    },
    [audioFormats]
  );

  const handleSelectAudio = useCallback((format: MediaFormat) => {
    setFormatSelection((previous) => {
      if (previous && previous.mode === "video") {
        return {
          mode: "video",
          videoId: previous.videoId,
          audioId: format.formatId
        };
      }
      return { mode: "audio", audioId: format.formatId };
    });
  }, []);

  useEffect(() => {
    if (!meta) {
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
  }, [meta, progressiveFormats, adaptiveVideoFormats, audioFormats]);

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

  const handleEnqueue = async () => {
    if (!meta || !formatSelection || !formatSelector) {
      return;
    }

    setError(null);

    if (formatSelection.mode === "video" && !formatSelection.audioId && audioFormats.length === 0) {
      setError("Aucune piste audio n'est disponible pour cette vidéo.");
      return;
    }

    setDownloadStatus("loading");
    try {
      console.log("[analysis] enqueue request", {
        url: meta.webpageUrl,
        formatSelector,
        target,
        audioFmtPayload,
        videoFmtPayload
      });
      await enqueue({
        url: meta.webpageUrl,
        source: meta.source,
        target,
        formatId: formatSelector,
        audioFmt:
          audioFmtPayload === undefined
            ? undefined
            : audioFmtPayload === "m4a"
            ? "aac"
            : audioFmtPayload,
        videoFmt: videoFmtPayload === undefined ? undefined : videoFmtPayload
      });
      console.log("[analysis] enqueue success");
      setDownloadStatus("success");
    } catch (err) {
      console.error(err);
      setDownloadStatus("error");
    }
  };

  return (
    <section className="rounded-xl border border-white/5 bg-white/5 p-4 shadow-sm">
      <header className="mb-4 flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold">Analyse d'URL</h2>
          <p className="text-sm text-white/60">Collez une URL supportee pour recuperer les metadonnees.</p>
        </div>
        <div className="hidden gap-1 md:flex">
          {SUPPORTED_SOURCES.map((source) => (
            <span
              key={source}
              className="rounded-full border border-white/10 px-2 py-1 text-xs text-white/60"
            >
              {source}
            </span>
          ))}
        </div>
      </header>
      <div className="flex flex-col gap-3">
        <label className="space-y-2">
          <span className="text-xs uppercase tracking-wide text-white/50">URL a analyser</span>
          <input
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                handleAnalyze();
              }
            }}
            placeholder="https://..."
            className="w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white placeholder:text-white/30 focus:border-white/30"
          />
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={handleAnalyze}
            className="rounded-md bg-white/20 px-4 py-2 text-sm font-medium text-white hover:bg-white/30"
          >
            Analyser (Entree)
          </button>
          <button
            type="button"
            onClick={onShowLibrary}
            className="rounded-md border border-white/15 px-4 py-2 text-sm text-white/70 hover:bg-white/10"
          >
            Voir la bibliotheque
          </button>
          <span className="text-xs text-white/50">Statut : {status}</span>
        </div>
        {status === "error" && error ? (
          <div className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-200">
            Action impossible. Code : YTDLP_ERROR. Voir Diagnostics.
            <br />
            Details : {error}
          </div>
        ) : null}
        {meta ? (
          <div className="grid gap-4 rounded-lg border border-white/10 bg-black/30 p-4 md:grid-cols-[160px_minmax(0,1fr)]">
            <div className="flex items-center justify-center overflow-hidden rounded-lg border border-white/10 bg-black/40 text-sm text-white/50">
              {meta.thumbUrl ? (
                <img src={meta.thumbUrl} alt={meta.title} className="h-full w-full object-cover" />
              ) : (
                "Miniature"
              )}
            </div>
            <div className="space-y-4">
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="text-base font-semibold text-white">{meta.title}</span>
                  <span className="rounded-full border border-white/10 px-3 py-1 text-xs uppercase text-white/70">
                    Source : {meta.source}
                  </span>
                  <span className="rounded-full border border-white/10 px-3 py-1 text-xs uppercase text-white/70">
                    Licence : {meta.licenseLabel ?? "Inconnue"}
                  </span>
                </div>
                <p className="text-sm text-white/60">{meta.uploader}</p>
              </div>

              <div className="space-y-2 rounded-lg border border-white/10 bg-black/40 p-3 text-xs text-white/70">
                <div>
                  <span className="font-semibold text-white">Sélection :</span> {selectionSummary}
                </div>
                <div>
                  <span className="font-semibold text-white">Sortie :</span> {outputSummary}
                </div>
              </div>

              <FormatListSection
                title="Vidéo progressive"
                description="Flux vidéo avec audio intégré."
                formats={progressiveFormats}
                onSelect={handleSelectProgressive}
                isSelected={(format) =>
                  formatSelection?.mode === "progressive" && formatSelection.formatId === format.formatId
                }
              />

              <FormatListSection
                title="Vidéo adaptative"
                description="Sélectionnez une vidéo seule, puis associez une piste audio."
                formats={adaptiveVideoFormats}
                onSelect={handleSelectVideo}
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
                onSelect={handleSelectAudio}
                isSelected={(format) =>
                  (formatSelection?.mode === "audio" && formatSelection.audioId === format.formatId) ||
                  (formatSelection?.mode === "video" && formatSelection.audioId === format.formatId)
                }
              />

              {subtitleFormats.length > 0 ? (
                <div className="space-y-2 rounded-lg border border-dashed border-white/10 bg-black/20 p-3 text-xs text-white/60">
                  <p className="font-semibold text-white">Sous-titres détectés</p>
                  <ul className="list-inside list-disc space-y-1">
                    {subtitleFormats.map((format) => (
                      <li key={format.formatId}>
                        {format.language?.toUpperCase() ?? "Langue inconnue"} · {format.displayExt?.toUpperCase() ?? format.containerExt?.toUpperCase() ?? "SUB"}
                      </li>
                    ))}
                  </ul>
                  <p className="text-[11px] text-white/40">
                    Le téléchargement des sous-titres sera proposé dans une mise à jour ultérieure.
                  </p>
                </div>
              ) : null}

              <div className="space-y-3 rounded-lg border border-white/10 bg-black/20 p-3">
                {formatSelection?.mode === "audio" ? (
                  <label className="flex flex-col gap-1 text-xs text-white/70">
                    <span className="font-semibold text-white">Conversion audio</span>
                    <select
                      value={audioConversion}
                      onChange={(event) => setAudioConversion(event.target.value as AudioConversionOption)}
                      className="rounded-md border border-white/15 bg-black/40 px-3 py-2 text-sm text-white focus:border-emerald/60"
                    >
                      {AUDIO_CONVERSION_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <label className="flex flex-col gap-1 text-xs text-white/70">
                    <span className="font-semibold text-white">Conteneur de sortie</span>
                    <select
                      value={videoContainer}
                      onChange={(event) => setVideoContainer(event.target.value as VideoContainerOption)}
                      className="rounded-md border border-white/15 bg-black/40 px-3 py-2 text-sm text-white focus:border-emerald/60"
                    >
                      {VIDEO_CONTAINER_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <p className="text-[11px] text-white/40">
                  Les métadonnées et miniatures sont intégrées automatiquement lorsque c'est possible.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={handleEnqueue}
                  className={cn(
                    "rounded border border-emerald/40 bg-emerald/20 px-3 py-2 text-sm font-medium text-white hover:bg-emerald/30",
                    (!canEnqueue || downloadStatus === "loading") && "opacity-50"
                  )}
                  disabled={!canEnqueue || downloadStatus === "loading"}
                >
                  {downloadStatus === "loading" ? "Ajout en cours..." : "Ajouter à la file"}
                </button>
                {downloadStatus === "success" ? (
                  <span className="text-white/50">Job ajouté à la file.</span>
                ) : null}
                {downloadStatus === "error" ? (
                  <span className="text-red-300">Échec de l'ajout à la file.</span>
                ) : null}
              </div>
            </div>
          </div>
        ) : (
          <div className="rounded-lg border border-white/10 bg-black/30 p-4 text-sm text-white/60">
            En attente d'une URL. Les licences detectees seront affichees ici.
          </div>
        )}
      </div>
    </section>
  );
}
