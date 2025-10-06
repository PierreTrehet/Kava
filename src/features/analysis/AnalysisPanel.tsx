import { useCallback, useState } from "react";

import { useShortcut } from "@/hooks/useShortcut";
import { analyzeUrl, MediaMeta } from "@/lib/ipc";
import { cn } from "@/lib/cn";
import { useQueueStore } from "@/store/queueStore";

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

export function AnalysisPanel({ onShowLibrary }: { onShowLibrary: () => void }) {
  const [url, setUrl] = useState("");
  const [status, setStatus] = useState<AnalyzeStatus>("idle");
  const [meta, setMeta] = useState<MediaMeta | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [downloadStatus, setDownloadStatus] = useState<DownloadStatus>("idle");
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

  const handleDownload = async (target: "audio" | "video") => {
    if (!meta) {
      return;
    }

    setDownloadStatus("loading");
    try {
      console.log("[analysis] enqueue request", target, meta);
      await enqueue({
        url: meta.webpageUrl,
        source: meta.source,
        target,
        audioFmt: target === "audio" ? "mp3" : undefined,
        videoFmt: target === "video" ? "mp4" : undefined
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
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-base font-semibold">{meta.title}</span>
                <span className="rounded-full border border-white/10 px-3 py-1 text-xs uppercase text-white/70">
                  Source : {meta.source}
                </span>
                <span className="rounded-full border border-white/10 px-3 py-1 text-xs uppercase text-white/70">
                  Licence : {meta.licenseLabel ?? "Inconnue"}
                </span>
              </div>
              <p className="text-sm text-white/60">{meta.uploader}</p>
              <div className="flex flex-wrap gap-2 text-xs text-white/60">
                {meta.formats.map((format) => (
                  <span key={format} className="rounded border border-white/10 px-2 py-1">
                    {format}
                  </span>
                ))}
              </div>
              <div className="mt-3 flex flex-wrap gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => handleDownload("audio")}
                  className={cn(
                    "rounded border border-white/20 px-3 py-1 text-white/80 hover:bg-white/20",
                    downloadStatus === "loading" && "opacity-60"
                  )}
                  disabled={downloadStatus === "loading"}
                >
                  {downloadStatus === "loading" ? "Envoi en cours..." : "Telecharger audio MP3"}
                </button>
                <button
                  type="button"
                  onClick={() => handleDownload("video")}
                  className={cn(
                    "rounded border border-white/20 px-3 py-1 text-white/80 hover:bg-white/20",
                    downloadStatus === "loading" && "opacity-60"
                  )}
                  disabled={downloadStatus === "loading"}
                >
                  {downloadStatus === "loading" ? "Envoi en cours..." : "Telecharger video MP4"}
                </button>
                {downloadStatus === "success" ? (
                  <span className="self-center text-white/50">Job ajoute a la file.</span>
                ) : null}
                {downloadStatus === "error" ? (
                  <span className="self-center text-red-300">Echec de l'ajout a la file.</span>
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
