import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  readDisplaySetting,
  saveDisplaySetting
} from '@/pages/Library/libraryView';

const MIN = 188;
const maximum = () => Math.min(400, Math.floor(window.innerWidth * 0.36));
const clamp = (value: number) =>
  Math.max(MIN, Math.min(Math.round(value), maximum()));
const widthKey = 'sidebarWidth';

export function initialRailWidth() {
  const raw = Number(readDisplaySetting(widthKey));
  return raw >= MIN && raw <= 400 ? raw : null;
}

export function RailResize({
  width,
  resize,
  collapse
}: {
  width: number | null;
  resize: (width: number | null) => void;
  collapse: () => void;
}) {
  const { t, i18n } = useTranslation();
  const rtl = i18n.dir() === 'rtl';
  const handle = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    from: number;
    value: number;
    prior: number | null;
    pointer: number;
  } | null>(null);
  const [limits, setLimits] = useState(() => ({
    max: maximum(),
    current: clamp(
      width ?? Math.min(242, Math.max(198, window.innerWidth * 0.17))
    )
  }));
  useLayoutEffect(() => {
    const panel = handle.current?.parentElement;
    if (!panel) return;
    const update = () =>
      setLimits({
        max: maximum(),
        current: Math.round(panel.getBoundingClientRect().width)
      });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(panel);
    window.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
    };
  }, []);
  function commit(value: number | null) {
    resize(value);
    saveDisplaySetting(widthKey, value === null ? '' : String(value));
  }
  function measured(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    return current.value + (event.clientX - current.from) * (rtl ? -1 : 1);
  }
  function cancel() {
    if (drag.current) resize(drag.current.prior);
    drag.current = null;
  }
  const label = t('workspace.resizeSidebar');
  return (
    <div
      className="rail-resize"
      role="separator"
      tabIndex={0}
      ref={handle}
      aria-label={label}
      title={label}
      aria-controls="main-navigation"
      aria-orientation="vertical"
      aria-valuemin={MIN}
      aria-valuemax={limits.max}
      aria-valuenow={limits.current}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          from: event.clientX,
          value: limits.current,
          prior: width,
          pointer: event.pointerId
        };
      }}
      onPointerMove={(event) => {
        const value = measured(event);
        if (
          value !== undefined &&
          Math.abs(event.clientX - (drag.current?.from ?? 0)) >= 2
        )
          resize(clamp(value));
      }}
      onPointerUp={(event) => {
        const value = measured(event);
        if (value === undefined || !drag.current) return;
        const { from, prior } = drag.current;
        drag.current = null;
        if (Math.abs(event.clientX - from) < 2) {
          resize(prior);
          return;
        }
        if (value < 145) {
          resize(prior);
          collapse();
          return;
        }
        commit(clamp(value));
      }}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
      onDoubleClick={() => commit(null)}
      onKeyDown={(event) => {
        const step = (event.shiftKey ? 48 : 12) * (rtl ? -1 : 1);
        switch (event.key) {
          case 'ArrowLeft':
            commit(clamp(limits.current - step));
            break;
          case 'ArrowRight':
            commit(clamp(limits.current + step));
            break;
          case 'Home':
            commit(MIN);
            break;
          case 'End':
            commit(maximum());
            break;
          case 'Enter':
            commit(null);
            break;
          case 'Escape':
            cancel();
            break;
          default:
            return;
        }
        event.preventDefault();
        event.stopPropagation();
      }}
    />
  );
}
