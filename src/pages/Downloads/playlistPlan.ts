import type { DownloadQuality } from '@/store/preferencesStore';
import type { DownloadPlan } from './types';

// A flat playlist does not have its own playable formats. The source chooses a
// matching stream for each selected item, with a fallback for mixed catalogues.
export function playlistPlan(
  target: 'audio' | 'video',
  quality: DownloadQuality
): DownloadPlan {
  if (target === 'audio') {
    const selector = {
      high: 'bestaudio/best',
      medium: 'ba[abr<=160]/bestaudio/best',
      low: 'ba[abr<=96]/wa/bestaudio/best'
    }[quality];
    return {
      format: {
        kind: 'audio',
        formatId: 'mp3',
        displayExt: 'mp3',
        isDrm: false
      },
      audioOutputFormat: 'mp3',
      formatSelector: selector,
      isConversion: true
    };
  }
  const limit = { high: '', medium: '[height<=720]', low: '[height<=480]' }[
    quality
  ];
  const preferred =
    'bv*' +
    limit +
    '[ext=mp4]+ba[ext=m4a]/b' +
    limit +
    '[ext=mp4]/bv*' +
    limit +
    '+ba/b' +
    limit;
  return {
    format: {
      kind: 'progressive',
      formatId: 'mp4',
      displayExt: 'mp4',
      isDrm: false
    },
    formatSelector: preferred + (limit ? '/wv*+ba/w' : '')
  };
}
