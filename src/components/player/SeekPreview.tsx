import { useTranslation } from 'react-i18next';
import { useEffect, useState, type ReactNode } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { useListening } from '@/store/listeningStore';
import type { LibraryEntry } from '@/store/libraryStore';
import { isDiscreet } from '@/store/deskStore';
import { nextChapter, clockLabel } from '@/lib/playbackTools';
import { boundary, stopLoop } from './listeningControl';
import './listening.css';

const frames = new Map<string, string>();
let last = Promise.resolve();
function useFrame(entry: LibraryEntry | undefined, at?: number) {
  const second = at == null ? undefined : Math.floor(at);
  const [result, show] = useState<{ key: string; image: string }>();
  const local =
    isTauri() &&
    entry?.kind === 'video' &&
    entry.path &&
    !entry.missing &&
    !entry.preview;
  const key =
    local && second != null
      ? [entry.id, entry.sizeBytes, entry.createdAt, second].join('|')
      : '';
  useEffect(() => {
    if (!key || !entry || second === undefined) return;
    if (frames.has(key)) return;
    let live = true;
    const timeout = window.setTimeout(() => {
      last = last
        .then(async () => {
          if (!live) return;
          const image = await invoke<string>('listening_picture', {
            id: entry.id,
            at: second
          });
          if (!live) return;
          if (!isDiscreet(entry.id)) {
            frames.set(key, image);
            while (frames.size > 64) frames.delete(frames.keys().next().value!);
          }
          show({ key, image });
        })
        .catch(() => undefined);
    }, 160);
    return () => {
      live = false;
      clearTimeout(timeout);
    };
  }, [entry, second, key]);
  return (
    key && (frames.get(key) ?? (result?.key === key ? result.image : undefined))
  );
}

export function SeekPreview({
  entry,
  duration,
  children
}: {
  entry?: LibraryEntry | null;
  duration: number;
  children: ReactNode;
}) {
  const [hover, preview] = useState<number>();
  const at = hover !== undefined && duration > 0 ? duration * hover : undefined;
  const chapters = useListening((s) =>
    entry ? s.metadata[entry.id]?.chapters : undefined
  );
  const active = useListening((s) =>
    s.loop?.id === entry?.id ? s.loop : undefined
  );
  const chapter = chapters && at !== undefined && nextChapter(chapters, at);
  const frame = useFrame(entry ?? undefined, at);
  return (
    <div
      className="listen-seek"
      onPointerMove={(event) => {
        if (event.pointerType === 'touch') return;
        const box = event.currentTarget.getBoundingClientRect();
        if (box.width > 0) {
          const offset = event.currentTarget.matches(':dir(rtl)')
            ? box.right - event.clientX
            : event.clientX - box.left;
          preview(Math.max(0, Math.min(1, offset / box.width)));
        }
      }}
      onPointerLeave={() => preview(undefined)}
      onPointerCancel={() => preview(undefined)}
      onBlur={() => preview(undefined)}
    >
      {children}
      {!!duration &&
        chapters
          ?.slice(1, 201)
          .map((c, i) => (
            <i
              key={i}
              aria-hidden
              style={{
                insetInlineStart:
                  Math.min(100, (c.start / duration) * 100) + '%'
              }}
            />
          ))}
      {!!duration && active && (
        <b
          aria-hidden
          style={{
            insetInlineStart: (active.start / duration) * 100 + '%',
            width:
              Math.min(100, ((active.end - active.start) / duration) * 100) +
              '%'
          }}
        />
      )}
      {entry && at !== undefined && (
        <span
          className="listen-preview"
          role="tooltip"
          style={{
            insetInlineStart:
              'clamp(min(50%, 90px), ' +
              hover! * 100 +
              '%, max(50%, 100% - 90px))'
          }}
        >
          {frame && <img alt="" src={frame} />}
          {chapter && <span dir="auto">{chapter.title}</span>}
          <strong>{clockLabel(Math.floor(at))}</strong>
        </span>
      )}
    </div>
  );
}
export function QuickLoop({ entry }: { entry: LibraryEntry }) {
  const { t } = useTranslation();
  const active = useListening((s) => s.loop?.id === entry.id);
  const waiting = useListening((s) => s.anchor?.id === entry.id);
  const label = active
    ? t('listening.quitAb')
    : waiting
      ? t('listening.placeB')
      : t('listening.placeA');
  return (
    <button
      type="button"
      className="listen-ab"
      aria-label={label}
      title={label}
      aria-pressed={active}
      onClick={() => (active ? stopLoop() : boundary(entry, waiting))}
    >
      {active ? 'A–B' : waiting ? 'B' : 'A'}
    </button>
  );
}
