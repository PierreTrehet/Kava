import type { MediaFormat } from '@/lib/ipc';
import type { DownloadPlan } from './types';

function family(format: MediaFormat) {
  const ext = (format.displayExt ?? format.containerExt ?? '').toLowerCase();
  if (['mp4', 'm4v', 'm4a', 'aac'].includes(ext)) return 'mp4';
  if (['webm', 'opus', 'weba'].includes(ext)) return 'webm';
  return ext;
}

// A track can be present with an unknown codec. Prefer a compatible
// container, then the highest audio bitrate, as on X's HLS renditions.
export function adaptivePlan(
  video: MediaFormat,
  audio: readonly MediaFormat[],
  choice?: string
): DownloadPlan {
  const tracks = audio.filter(
    (track) => track.kind === 'audio' && !track.isDrm
  );
  const selected = tracks.find((track) => track.formatId === choice);
  if (selected) return { format: video, audioId: selected.formatId };
  const container = family(video);
  const compatible = tracks.filter(
    (track) => container && family(track) === container
  );
  const candidates = compatible.length ? compatible : tracks;
  if (!candidates.length) return { format: video, videoOnly: true };
  const best = candidates.reduce((best, track) => {
    const delta = (track.abr ?? track.tbr ?? 0) - (best.abr ?? best.tbr ?? 0);
    if (delta) return delta > 0 ? track : best;
    return (track.filesize ?? track.filesizeApprox ?? 0) >
      (best.filesize ?? best.filesizeApprox ?? 0)
      ? track
      : best;
  });
  return { format: video, audioId: best.formatId };
}

export function hasUnconfirmedAudio(format: MediaFormat) {
  return (
    format.kind === 'progressive' &&
    !format.audioCodec &&
    !(format.abr && format.abr > 0) &&
    !format.audioChannels
  );
}

export function streamSelection(plan: DownloadPlan) {
  const { format, audioId, videoOnly, formatSelector } = plan;
  if (format.isDrm || (format.kind === 'video' && !audioId && !videoOnly))
    return null;
  const base = formatSelector ?? format.formatId;
  if (
    audioId &&
    (format.kind === 'video' || format.kind === 'progressive') &&
    !base.includes('+')
  ) {
    return base + '+' + audioId;
  }
  return base;
}
