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
  return {
    videoId: meta.id,
    url: meta.webpageUrl ?? url,
    title: meta.title,
    uploader: meta.uploader,
    duration: meta.durationSec ?? 0,
    license: normalizeLicense(meta.licenseLabel),
    thumbUrl: meta.thumbUrl ?? undefined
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
  }

  const { id } = await invokeEnqueueDownload(payload);
  return id;
}
