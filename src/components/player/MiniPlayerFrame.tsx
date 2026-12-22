import {
  useLayoutEffect,
  useRef,
  type ReactNode,
  type PointerEvent
} from 'react';
import { useTranslation } from 'react-i18next';
import { isTauriApp, MINI_PLAYER, startWindowDragging } from '@/lib/tauri';

type Rect = { left: number; top: number; width: number };
type Drag = Rect & {
  x: number;
  y: number;
  pointer: number;
  edge?: 'East' | 'West';
};
const clamp = (v: number, min: number, max: number) =>
  Math.max(min, Math.min(v, max));
const margin = 12;

// A browser tab cannot resize its host window. Keep the same controls and audio
// element, and move just the visible panel inside the bounds of the application.
function place(panel: HTMLDivElement, preferred?: Rect) {
  const bounds = panel.closest('.kava-shell')!.getBoundingClientRect();
  const max = Math.min(MINI_PLAYER.maxWidth, bounds.width - 2 * margin);
  const width = clamp(
    preferred?.width ?? MINI_PLAYER.width,
    Math.min(MINI_PLAYER.minWidth, max),
    max
  );
  const right = bounds.right - margin - width;
  const bottom = bounds.bottom - panel.offsetHeight - margin;
  panel.style.width = width + 'px';
  panel.style.left =
    clamp(preferred?.left ?? right, bounds.left + margin, right) + 'px';
  panel.style.top =
    clamp(preferred?.top ?? bottom, bounds.top + margin, bottom) + 'px';
}

type Props = { children: ReactNode; onRestore?: () => void };

export function MiniPlayerFrame({ children, onRestore }: Props) {
  const { t } = useTranslation();
  const native = isTauriApp();
  const frame = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);

  useLayoutEffect(() => {
    const panel = frame.current!;
    panel.focus({ preventScroll: true });
    if (native) return;
    place(panel);
    const resize = () => place(panel, panel.getBoundingClientRect());
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, [native]);

  function begin(event: PointerEvent<HTMLDivElement>) {
    if (
      event.button !== 0 ||
      !event.isPrimary ||
      (event.target as Element).closest(
        'button, input, a, select, textarea, [role="button"]'
      )
    )
      return;
    const panel = event.currentTarget;
    const { left, top, width, right } = panel.getBoundingClientRect();
    const edge =
      event.clientX - left <= 9
        ? 'West'
        : right - event.clientX <= 9
          ? 'East'
          : undefined;
    event.preventDefault();
    if (native) {
      void startWindowDragging(edge);
      return;
    }
    panel.setPointerCapture(event.pointerId);
    drag.current = {
      pointer: event.pointerId,
      left,
      top,
      width,
      x: event.clientX,
      y: event.clientY,
      edge
    };
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (!start || event.pointerId !== start.pointer) return;
    const dx = event.clientX - start.x;
    if (!start.edge) {
      place(event.currentTarget, {
        ...start,
        left: start.left + dx,
        top: start.top + event.clientY - start.y
      });
      return;
    }
    const leftEdge = start.edge === 'West';
    const limit = leftEdge
      ? start.left + start.width - margin
      : window.innerWidth - start.left - margin;
    const width = clamp(
      start.width + (leftEdge ? -dx : dx),
      MINI_PLAYER.minWidth,
      Math.min(limit, MINI_PLAYER.maxWidth)
    );
    place(event.currentTarget, {
      top: start.top,
      width,
      left: leftEdge ? start.left + start.width - width : start.left
    });
  }

  return (
    <div
      className={'k-player-mini ' + (native ? 'is-native' : 'is-floating')}
      ref={frame}
      tabIndex={0}
      role="group"
      aria-label={t('workspace.mini')}
      style={{ height: native ? '100%' : MINI_PLAYER.height }}
      onPointerDown={begin}
      onPointerMove={move}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          onRestore?.();
          return;
        }
        if (
          native ||
          event.target !== event.currentTarget ||
          !event.key.startsWith('Arrow')
        )
          return;
        event.preventDefault();
        const { left, top, width } =
          event.currentTarget.getBoundingClientRect();
        const dx =
          event.key === 'ArrowRight' ? 16 : event.key === 'ArrowLeft' ? -16 : 0;
        const dy =
          event.key === 'ArrowDown' ? 16 : event.key === 'ArrowUp' ? -16 : 0;
        place(event.currentTarget, {
          left: left + (event.shiftKey ? 0 : dx),
          top: top + dy,
          width: width + (event.shiftKey ? dx : 0)
        });
      }}
    >
      <div className="mini-content">{children}</div>
    </div>
  );
}
