import {
  analyzeUrl as invokeAnalyzeUrl,
  enqueueDownload as invokeEnqueueDownload,
  type EnqueueDownloadPayload
} from "@/lib/ipc";
import type { AnalyzeMeta, DownloadFormat, LicenseLabel } from "./types";

const LICENSE_MAP: Record<string, LicenseLabel> = {
  "creative commons": "Creative Commons",
  "cc": "Creative Commons",
  "standard": "Standard",
  "": "Unknown"
};

const FORMAT_MAP: Record<DownloadFormat, { target: "audio" | "video"; audioFmt?: EnqueueDownloadPayload["audioFmt"]; videoFmt?: EnqueueDownloadPayload["videoFmt"]; }> = {
  mp3: { target: "audio", audioFmt: "mp3" },
  m4a: { target: "audio", audioFmt: "aac" },
  opus: { target: "audio", audioFmt: "ogg" },
  flac: { target: "audio", audioFmt: "flac" },
  aac: { target: "audio", audioFmt: "aac" },
  ogg: { target: "audio", audioFmt: "ogg" },
  wav: { target: "audio", audioFmt: "wav" },
  mp4: { target: "video", videoFmt: "mp4" }
};

const normalizeLicense = (label?: string | null): LicenseLabel => {
  if (!label) {
    return "Unknown";
  }
  const key = label.trim().toLowerCase();
  return LICENSE_MAP[key] ?? "Standard";
};

export async function analyzeMedia(url: string): Promise<AnalyzeMeta> {
  const response = await invokeAnalyzeUrl({ url });
  if (!response.ok || !response.meta) {
    throw new Error(response.reason ?? "Analyse impossible");
  }
  const meta = response.meta;
  const playlist = response.playlist;
  const normalizedPlaylist =
    playlist && playlist.entries.length > 0
      ? {
          id: playlist.id,
          title: playlist.title,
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
            license: "Unknown" as LicenseLabel
          }))
        }
      : undefined;

  return {
    kind: normalizedPlaylist ? "playlist" : "single",
    videoId: meta.id,
    url: meta.webpageUrl ?? url,
    title: meta.title,
    uploader: meta.uploader,
    duration: meta.durationSec ?? 0,
    license: normalizeLicense(meta.licenseLabel),
    thumbUrl: meta.thumbUrl ?? undefined,
    playlist: normalizedPlaylist
  };
}

export async function enqueueFromUrl(url: string, format: DownloadFormat, meta?: AnalyzeMeta) {
  const mapping = FORMAT_MAP[format] ?? FORMAT_MAP.mp3;
  const payload: EnqueueDownloadPayload = {
    url,
    target: mapping.target
  };

  if (mapping.target === "audio") {
    payload.audioFmt = mapping.audioFmt ?? "mp3";
  } else {
    payload.videoFmt = mapping.videoFmt ?? "mp4";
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
          thumbUrl: entry.thumbUrl ?? null
        }))
      };
    }
  }

  const { id, ids } = await invokeEnqueueDownload(payload);
  return { id, ids };
}
