import { useEffect, useRef, type RefObject } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import { usePhoneStreams } from '@/store/phoneStreams';

// The image element has no status code. Where WebView2 exposes resource
// timing, skip permanent failures and invalid data. Otherwise retry once.
function temporaryFailure(url: string) {
  const timing = performance.getEntriesByName(url, 'resource').at(-1) as
    PerformanceResourceTiming | undefined;
  const status = timing?.responseStatus;
  return !status || status === 408 || status === 429 || status >= 500;
}

// Thumbnails use the same phone connection as playback. Keep requests
// bounded independently of local FFmpeg jobs. Rust checks the live grant
// before consulting its private cache. Never retain a URL in this view.
let active = 0;
const waiting = new Set<() => void>();
function pump() {
  while (active < 2 && waiting.size) {
    const start = waiting.values().next().value!;
    waiting.delete(start);
    start();
  }
}

export function usePhoneArtwork(
  host: RefObject<HTMLSpanElement | null>,
  token: string | undefined,
  show: (url: string) => void
) {
  const release = useRef<((failedUrl?: string) => void) | null>(null);
  useEffect(() => {
    const node = host.current;
    if (!token || !node) return;
    let disposed = false;
    let retry = false;
    let timer: number | undefined;
    const resume = new MutationObserver(() => {
      resume.disconnect();
      schedule();
    });
    // The library remains mounted behind other pages while a track plays.
    const start = () => {
      if (disposed || !node.isConnected) return;
      const hidden = node.closest('[inert]');
      if (hidden) {
        resume.observe(hidden, {
          attributes: true,
          attributeFilter: ['inert']
        });
        return;
      }
      observer.disconnect();
      // A capability belongs to one active peer and one media version.
      if (
        retry &&
        !usePhoneStreams
          .getState()
          .items.some((item) => item.phoneStream?.artwork === token)
      )
        return;
      active++;
      release.current = (failedUrl) => {
        release.current = null;
        active--;
        if (!disposed && !retry && failedUrl && temporaryFailure(failedUrl)) {
          retry = true;
          observer.observe(node);
        }
        pump();
      };
      try {
        show(convertFileSrc(token, 'kavastream'));
      } catch {
        release.current();
      }
    };
    const schedule = () => {
      if (disposed) return;
      timer = window.setTimeout(
        () => {
          waiting.add(start);
          pump();
        },
        // Skip a fast scroll without penalizing images already on disk.
        retry ? 1200 : 40
      );
    };
    const reset = () => {
      resume.disconnect();
      window.clearTimeout(timer);
      waiting.delete(start);
    };
    const observer = new IntersectionObserver((entries) => {
      reset();
      if (entries.at(-1)?.isIntersecting) schedule();
    });
    observer.observe(node);
    return () => {
      disposed = true;
      reset();
      observer.disconnect();
      release.current?.();
    };
  }, [host, token, show]);
  return release;
}
