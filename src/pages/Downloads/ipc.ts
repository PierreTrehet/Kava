import {
  analyzeUrl as invokeAnalyzeUrl,
  enqueueDownload as invokeEnqueueDownload,
  type EnqueueDownloadPayload
} from "@/lib/ipc";
import type { AnalyzeMeta, LicenseLabel } from "./types";
import { i18n } from "@/lib/i18n";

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
  const translate = (key: string, variables?: Record<string, unknown>) => i18n.t(key, variables);
  if (!reason) {
    return translate("downloads.analysis.errors.default");
  }
  const lower = reason.toLowerCase();
  if (lower.includes("not a valid url") || lower.includes("invalid url")) {
    return translate("downloads.analysis.errors.invalidUrl");
  }
  const withoutPrefix = reason.replace(/^ytdlp_error:\s*/i, "").trim();
  if (withoutPrefix.length === 0) {
    return translate("downloads.analysis.errors.ytdlpGeneric");
  }
  const errorCodePrefix = /^yt-?dlp (?:a retourné|a retourne|returned|has returned)\s*(?:un )?(?:code d'?erreur|error code)\s*:\s*/i;
  const generalIntro = /^yt-?dlp (?:a retourné|a retourne|returned|has returned)/i;
  const cleaned = withoutPrefix.replace(errorCodePrefix, "").trim();
  if (cleaned !== withoutPrefix) {
    return cleaned.length > 0
      ? translate("downloads.analysis.errors.ytdlpMessage", { message: cleaned })
      : translate("downloads.analysis.errors.ytdlpGeneric");
  }
  if (generalIntro.test(withoutPrefix)) {
    return translate("downloads.analysis.errors.ytdlpGeneric");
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
