import { i18n } from '@/lib/i18n';
import type { LibraryEntry } from '@/store/libraryStore';
import { languagesFor, useListening } from '@/store/listeningStore';
import { preferStream } from '@/lib/playbackTools';
import type { VideoInfo } from './videoStream';

const codecs = new Set(['subrip', 'ass', 'ssa', 'mov_text', 'webvtt', 'text']);
export const subtitlesFor = (streams: VideoInfo['streams']) =>
  streams
    .filter((s) => s.kind === 'subtitle')
    .map((s, track) => ({ ...s, track }))
    .filter((s) => codecs.has(s.codec ?? ''));
export const embedded = (n: number) => 'embedded.' + n;
export function selectedStreams(entry: LibraryEntry, info: VideoInfo) {
  const audio = info.streams.filter((s) => s.kind === 'audio');
  const subtitles = subtitlesFor(info.streams);
  const saved = useListening.getState().tracks[entry.id];
  const languages = languagesFor(entry);
  const result = preferStream(audio, languages.audio ?? '');
  const sound =
    saved?.audio !== undefined && audio[saved.audio]
      ? saved.audio
      : result.index;
  const text = preferStream(subtitles, languages.subtitle ?? '', -1);
  const pick = text.index >= 0 ? embedded(subtitles[text.index].track) : 'off';
  return {
    audio: sound,
    source: saved?.source ?? pick,
    missing: [
      !saved?.source &&
        text.missing &&
        i18n.t('listening.captions') + ' ' + languages.subtitle,
      saved?.audio === undefined &&
        result.missing &&
        audio.length > 0 &&
        i18n.t('listening.audio') + ' ' + languages.audio
    ]
      .filter(Boolean)
      .join(' · ')
  };
}
