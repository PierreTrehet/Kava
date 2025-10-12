import {
  analyzeUrl as invokeAnalyzeUrl,
  enqueueDownload as invokeEnqueueDownload,
  type EnqueueDownloadPayload
} from "@/lib/ipc";
import type { AnalyzeMeta, LicenseLabel } from "./types";

const LICENSE_MAP: Record<string, LicenseLabel> = {
  "creative commons": "Creative Commons",
  "cc": "Creative Commons",
  "standard": "Standard",
  "": "Unknown"
};

const normalizeLicense = (label?: string | null): LicenseLabel => {
  if (!label) {
    return "Unknown";
  }
  const key = label.trim().toLowerCase();
  return LICENSE_MAP[key] ?? "Standard";
};

const formatAnalyzeErrorMessage = (reason?: string) => {
  if (!reason) {
    return "Analyse impossible. Vérifiez le lien et réessayez.";
  }
  const lower = reason.toLowerCase();
  if (lower.includes("not a valid url") || lower.includes("invalid url")) {
    return "URL invalide. Vérifiez le lien puis réessayez.";
  }
  const withoutPrefix = reason.replace(/^ytdlp_error:\s*/i, "").trim();
  if (withoutPrefix.length === 0) {
    return "Analyse impossible : yt-dlp a retourné une erreur.";
  }
  if (/^yt-?dlp a (retourne|retourné)/i.test(withoutPrefix)) {
    const afterCode = withoutPrefix.replace(/^yt-?dlp a (retourne|retourné) un code d'erreur\s*:\s*/i, "").trim();
    return afterCode.length > 0 ? `Analyse impossible : ${afterCode}` : "Analyse impossible : yt-dlp a retourné une erreur.";
  }
  return withoutPrefix;
};

export async function analyzeMedia(url: string): Promise<AnalyzeMeta> {
  const response = await invokeAnalyzeUrl({ url });
  if (!response.ok || !response.meta) {
    throw new Error(formatAnalyzeErrorMessage(response.reason));
  }
  const meta = response.meta;
  const playlist = response.playlist;
  const normalizedPlaylist =
    playlist && playlist.entries.length > 0
      ? {
          id: playlist.id,
          title: playlist.title,
          source: playlist.source,
          count: playlist.count,
          uploader: playlist.uploader ?? undefined,
          thumbUrl: playlist.thumbUrl ?? undefined,
          entries: playlist.entries.map((entry) => ({
            videoId: entry.id,
            url: entry.url,
            title: entry.title,
            uploader: entry.uploader ?? undefined,
            duration: entry.durationSec ?? 0,
            thumbUrl: entry.thumbUrl ?? undefined,
            index: entry.index ?? undefined,
            license: "Unknown" as LicenseLabel
          }))
        }
      : undefined;

  return {
    kind: normalizedPlaylist ? "playlist" : "single",
    videoId: meta.id,
    source: meta.source,
    url: meta.webpageUrl ?? url,
    title: meta.title,
    uploader: meta.uploader,
    duration: meta.durationSec ?? 0,
    license: normalizeLicense(meta.licenseLabel),
    thumbUrl: meta.thumbUrl ?? undefined,
    playlist: normalizedPlaylist,
    formats: meta.formats ?? []
  };
}

export async function enqueueWithFormat(options: {
  url: string;
  formatSelector: string;
  target: "audio" | "video";
  audioFmt?: string;
  videoFmt?: string;
  meta?: AnalyzeMeta;
  source?: AnalyzeMeta["source"];
}) {
  const payload: EnqueueDownloadPayload = {
    url: options.url,
    target: options.target,
    formatId: options.formatSelector
  };

  if (options.audioFmt) {
    payload.audioFmt = options.audioFmt as EnqueueDownloadPayload["audioFmt"];
  }
  if (options.videoFmt) {
    payload.videoFmt = options.videoFmt as EnqueueDownloadPayload["videoFmt"];
  }

  const meta = options.meta;
  const inferredSource = options.source ?? meta?.source;
  if (inferredSource) {
    payload.source = inferredSource as EnqueueDownloadPayload["source"];
  }

  if (meta) {
    payload.meta = {
      videoId: meta.videoId,
      title: meta.title,
      uploader: meta.uploader,
      durationSec: meta.duration,
      licenseLabel: meta.license,
      thumbUrl: meta.thumbUrl
    };
    if (meta.kind === "playlist" && meta.playlist && meta.playlist.entries.length > 0) {
      payload.playlist = {
        id: meta.playlist.id,
        title: meta.playlist.title,
        uploader: meta.playlist.uploader ?? meta.uploader,
        thumbUrl: meta.playlist.thumbUrl ?? meta.thumbUrl,
        entries: meta.playlist.entries.map((entry) => ({
          videoId: entry.videoId,
          url: entry.url,
          title: entry.title,
          uploader: entry.uploader ?? null,
          durationSec: entry.duration,
          licenseLabel: entry.license ?? null,
          thumbUrl: entry.thumbUrl ?? null,
          index: entry.index ?? null
        }))
      };
    }
  }

  const { id, ids } = await invokeEnqueueDownload(payload);
  return { id, ids };
}
