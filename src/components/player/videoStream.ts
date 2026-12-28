import { invoke } from '@tauri-apps/api/core';
import type { ConversionProbeStream } from '@/lib/ipc';

export type VideoInfo = {
  path: string;
  durationSec?: number;
  streams: Array<ConversionProbeStream & { label?: string; language?: string }>;
  chapters?: import('@/lib/playbackTools').Chapter[];
  gain?: import('@/lib/playbackTools').ReplayGain;
};

export function shouldAdapt(info: VideoInfo) {
  const audio = info.streams.find((track) => track.kind === 'audio');
  const video = info.streams.find((track) => track.kind === 'video');
  // A partly supported container can show a picture without its audio track.
  if (
    audio?.codec &&
    !['aac', 'opus', 'vorbis', 'mp3', 'flac'].includes(audio.codec)
  )
    return true;
  if (
    video?.codec &&
    !['h264', 'vp8', 'vp9', 'av1', 'hevc'].includes(video.codec)
  )
    return true;
  return /\.(avi|flv|wmv|ts|mpg|mpeg|3gp|ogv)$/i.test(info.path);
}

function eventOnce(target: EventTarget, type: string, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => onError(), 15_000);
    function cleanup() {
      clearTimeout(timer);
      target.removeEventListener(type, onDone);
      target.removeEventListener('error', onError);
      signal.removeEventListener('abort', onError);
    }
    function onDone() {
      cleanup();
      resolve();
    }
    function onError() {
      cleanup();
      reject(new Error('Stream closed'));
    }
    target.addEventListener(type, onDone);
    target.addEventListener('error', onError);
    signal.addEventListener('abort', onError);
    if (signal.aborted) onError();
  });
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function attachStream(
  element: HTMLVideoElement,
  info: VideoInfo,
  start: number,
  audio: number,
  signal: AbortSignal
) {
  const hasAudio = info.streams.some((track) => track.kind === 'audio');
  const mime = hasAudio
    ? 'video/mp4; codecs="avc1.640028, mp4a.40.2"'
    : 'video/mp4; codecs="avc1.640028"';
  if (typeof MediaSource === 'undefined' || !MediaSource.isTypeSupported(mime))
    throw new Error('MSE_UNAVAILABLE');
  const media = new MediaSource();
  const url = URL.createObjectURL(media);
  const opened = eventOnce(media, 'sourceopen', signal);
  element.src = url;
  let id: string | undefined;
  const close = () => {
    URL.revokeObjectURL(url);
    if (id) {
      void invoke('video_stream_close', { id }).catch(() => undefined);
      id = undefined;
    }
  };
  signal.addEventListener('abort', close, { once: true });
  try {
    await opened;
    if (signal.aborted) return;
    const buffer = media.addSourceBuffer(mime);
    id = await invoke<string>('video_stream_open', {
      path: info.path,
      start,
      audio
    });
    if (signal.aborted) return;
    while (!signal.aborted && media.readyState === 'open') {
      const ranges = buffer.buffered;
      const time = element.currentTime;
      // Bound both the visible playback buffer and the data sent over IPC.
      if (ranges.length && time - ranges.start(0) > 28) {
        buffer.remove(0, time - 12);
        await eventOnce(buffer, 'updateend', signal);
      }
      if (
        ranges.length &&
        ranges.end(ranges.length - 1) > time + (element.paused ? 5 : 24)
      ) {
        await delay(200);
        continue;
      }
      const bytes = await invoke<ArrayBuffer>('video_stream_next', { id });
      if (signal.aborted || media.readyState !== 'open') break;
      if (!bytes.byteLength) {
        media.endOfStream();
        break;
      }
      buffer.appendBuffer(bytes);
      await eventOnce(buffer, 'updateend', signal);
    }
  } finally {
    signal.removeEventListener('abort', close);
    close();
  }
}
