import { memo, useEffect, useRef, useState } from 'react';
import { Clapperboard, Disc3 } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { isTauriApp } from '@/lib/tauri';
import { resolveMediaAssetUrl } from '@/lib/mediaAssets';
import { cn } from '@/lib/cn';
import { usePhoneArtwork } from './usePhoneArtwork';

interface ArtworkProps {
  title: string;
  source?: string | null;
  phoneArtwork?: string;
  kind?: 'audio' | 'video';
  mediaPath?: string | null;
  revision?: string | number;
  className?: string;
  large?: boolean;
}

// Share simultaneous requests between the list, player and details. Store
// only local paths, never image bytes. Failed artwork can be retried later.
const pending = new Map<string, Promise<string | null>>();
const cache = new Map<string, { src: string | null; until: number }>();
const tasks = new Set<() => void>();
let active = 0;
const pump = () => {
  while (active < 2 && tasks.size) {
    const next = tasks.values().next().value!;
    tasks.delete(next);
    active++;
    next();
  }
};

function requestPreview(path: string, key: string) {
  const existing = pending.get(key);
  if (existing) return existing;
  const result = invoke<string | null>('media_thumbnail', { path })
    .then(resolveMediaAssetUrl)
    .catch(() => null)
    .then((src) => {
      if (cache.size >= 512) cache.delete(cache.keys().next().value!);
      cache.set(key, { src, until: Date.now() + (src ? 300_000 : 60_000) });
      pending.delete(key);
      return src;
    });
  pending.set(key, result);
  return result;
}

const colors = [
  ['#0f5346', '#65a486'],
  ['#c06647', '#e8ae5a'],
  ['#254655', '#5298a3'],
  ['#1d5047', '#94a84d'],
  ['#9b4957', '#e38a6a'],
  ['#404563', '#9c879e']
];

function ArtworkContent({
  title,
  kind = 'audio',
  source,
  phoneArtwork,
  className,
  mediaPath,
  revision,
  large
}: ArtworkProps) {
  const host = useRef<HTMLSpanElement>(null);
  const key = (mediaPath ?? '') + '|' + (revision ?? '');
  const [image, setImage] = useState(() => resolveMediaAssetUrl(source));
  const phoneLoad = usePhoneArtwork(host, phoneArtwork, setImage);
  const [unavailable, setUnavailable] = useState(false);
  const [shape, setShape] = useState<'square' | 'portrait' | 'wide'>();
  const hash = Array.from(title.slice(0, 24)).reduce((acc, char) => (acc * 31 + char.charCodeAt(0)) >>> 0, 7);
  const palette = colors[hash % colors.length];

  useEffect(() => {
    if (phoneArtwork || image || !mediaPath || !isTauriApp() || unavailable || !host.current) return;
    const cached = cache.get(key);
    if (cached && cached.until > Date.now()) {
      if (cached.src) setImage(cached.src);
      return;
    }
    // Wait for scrolling to settle. A recycled row must not start a new decoder.
    let mounted = true;
    const task = () => {
      void requestPreview(mediaPath, key)
        .then((src) => {
          if (mounted && src) setImage(src);
        })
        .finally(() => {
          active--;
          pump();
        });
    };
    let timer = 0;
    const observer = new IntersectionObserver((entries) => {
      clearTimeout(timer);
      tasks.delete(task);
      if (entries.some((entry) => entry.isIntersecting)) {
        timer = window.setTimeout(() => {
          observer.disconnect();
          tasks.add(task);
          pump();
        }, 120);
      }
    });
    observer.observe(host.current);
    return () => {
      mounted = false;
      tasks.delete(task);
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [image, key, mediaPath, unavailable, phoneArtwork]);

  return (
    <span
      ref={host}
      className={cn(
        'relative isolate flex h-full w-full items-center justify-center overflow-hidden',
        className
      )}
      data-artwork={image ? (shape ?? 'loading') : 'fallback'}
      style={{ background: 'linear-gradient(142deg,' + palette[0] + ',' + palette[1] + ')' }}
    >
      {image ? (
        <>
          {!phoneArtwork && shape && (large || kind === 'video' || shape !== 'square') && (
            <img
              alt=""
              aria-hidden="true"
              src={image}
              referrerPolicy="no-referrer"
              decoding="async"
              loading="lazy"
              className="absolute inset-0 h-full w-full scale-125 object-cover opacity-60 blur-md brightness-75"
            />
          )}
          <img
            key={image}
            alt={title}
            src={image}
            referrerPolicy="no-referrer"
            loading={phoneArtwork ? 'eager' : 'lazy'}
            decoding="async"
            draggable={false}
            style={phoneArtwork && !shape ? { opacity: 0 } : undefined}
            onLoad={(e) => {
              phoneLoad.current?.();
              const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
              if (w < 4 || h < 4) {
                if (cache.get(key)?.src === image) {
                  cache.delete(key);
                  setUnavailable(true);
                }
                setImage(null);
                setShape(undefined);
                return;
              }
              setShape(w > h * 1.1 ? 'wide' : h > w * 1.1 ? 'portrait' : 'square');
            }}
            onError={(e) => {
              phoneLoad.current?.(e.currentTarget.currentSrc || image);
              if (cache.get(key)?.src === image) {
                cache.delete(key);
                setUnavailable(true);
              }
              setImage(null);
              setShape(undefined);
            }}
            className="relative h-full w-full object-contain"
          />
        </>
      ) : (
        <>
          <span
            aria-hidden="true"
            className="absolute -bottom-1/3 -end-1/4 aspect-square w-[95%] rounded-full border border-white/25 bg-white/10"
          />
          {kind === 'video' ? (
            <Clapperboard className="h-[44%] w-[44%] text-white/90" strokeWidth={1.5} aria-label={title} />
          ) : (
            <Disc3 className="h-[52%] w-[52%] text-white/90" strokeWidth={1.4} aria-label={title} />
          )}
        </>
      )}
    </span>
  );
}

export const MediaArtwork = memo(function MediaArtwork(props: ArtworkProps) {
  const key = [props.mediaPath, props.source, props.revision, props.phoneArtwork].join('|');
  return <ArtworkContent key={key} {...props} />;
});
