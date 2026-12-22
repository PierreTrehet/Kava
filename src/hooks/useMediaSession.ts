import { useEffect, useEffectEvent } from 'react';
import type { LibraryEntry } from '@/store/libraryStore';

type Session = {
  entry?: LibraryEntry | null;
  playing: boolean;
  duration: number;
  position: number;
  speed?: number;
  toggle: () => void;
  next?: () => void;
  previous?: () => void;
  seek: (position: number) => void;
};

// One active owner. Video takes over from the (paused) audio player. Ignore
// optional controls on WebView versions without support for those actions.
export function useMediaSession({
  entry,
  playing,
  duration,
  position,
  speed = 1,
  toggle,
  seek,
  previous,
  next
}: Session) {
  const active = Boolean(entry);
  const canNext = Boolean(next);
  const canPrevious = Boolean(previous);
  const handle = useEffectEvent((details: MediaSessionActionDetails) => {
    switch (details.action) {
      case 'play':
        if (!playing) toggle();
        break;
      case 'pause':
        if (playing) toggle();
        break;
      case 'previoustrack':
        previous?.();
        break;
      case 'nexttrack':
        next?.();
        break;
      case 'seekbackward':
        seek(Math.max(0, position - (details.seekOffset ?? 10)));
        break;
      case 'seekforward':
        seek(Math.min(duration, position + (details.seekOffset ?? 10)));
        break;
      case 'seekto':
        if (details.seekTime !== undefined) seek(Math.min(duration, details.seekTime));
        break;
    }
  });

  useEffect(() => {
    if (!entry || !navigator.mediaSession || !window.MediaMetadata) return;
    const session = navigator.mediaSession;
    const actions: MediaSessionAction[] = ['play', 'pause', 'seekto', 'seekforward', 'seekbackward'];
    if (canNext) actions.push('nexttrack');
    if (canPrevious) actions.push('previoustrack');
    // Keep source URLs and local file paths out of the system controls.
    session.metadata = new MediaMetadata({ title: entry.title, artist: entry.uploader });
    for (const action of actions) {
      try {
        session.setActionHandler(action, (details) => handle(details));
      } catch {
        /* unsupported */
      }
    }
    return () => {
      for (const action of actions) {
        try {
          session.setActionHandler(action, null);
        } catch {
          /* unsupported */
        }
      }
      session.playbackState = 'none';
      session.metadata = null;
      session.setPositionState?.();
    };
  }, [entry, canNext, canPrevious]);

  // Media Session advances its own clock while playing.
  const second = Math.floor(position);
  useEffect(() => {
    if (!active || !navigator.mediaSession) return;
    navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
    if (Number.isFinite(duration) && duration > 0 && Number.isFinite(second)) {
      navigator.mediaSession.setPositionState?.({
        duration,
        playbackRate: speed,
        position: Math.max(0, Math.min(duration, second))
      });
    }
  }, [active, entry, canNext, canPrevious, playing, second, duration, speed]);
}
