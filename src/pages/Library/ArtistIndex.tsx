import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent
} from 'react';
import { useTranslation } from 'react-i18next';
import type { LibraryEntry } from '@/store/libraryStore';
import { artistStarts } from './libraryView';

export function ArtistIndex({
  items,
  onJump
}: {
  items: LibraryEntry[];
  onJump: (index: number) => void;
}) {
  const { t } = useTranslation();
  const starts = useMemo(() => artistStarts(items), [items]);
  return (
    <LetterIndex
      label={t('manager.artist') + ' A–Z'}
      starts={starts}
      onJump={onJump}
    />
  );
}

export function LetterIndex({
  starts,
  onJump,
  label
}: {
  starts: Map<string, number>;
  onJump: (index: number) => void;
  label: string;
}) {
  const available = [...starts.keys()];
  const [dragging, setDragging] = useState(false);
  const [active, setActive] = useState('');
  const [preview, setPreview] = useState('');
  const timer = useRef(0);
  const lastDrag = useRef('');
  useEffect(() => () => clearTimeout(timer.current), []);
  if (!available.length) return null;
  const selected = starts.has(active) ? active : available[0];
  const flash = (letter: string) => {
    clearTimeout(timer.current);
    setPreview(letter);
    timer.current = window.setTimeout(() => setPreview(''), 650);
  };
  const jump = (letter: string) => {
    const index = starts.get(letter);
    if (index === undefined) return;
    setActive(letter);
    flash(letter);
    onJump(index);
  };
  const move = (delta: number) =>
    jump(
      available[
        Math.max(
          0,
          Math.min(available.length - 1, available.indexOf(selected) + delta)
        )
      ]
    );
  const point = (event: PointerEvent<HTMLDivElement>) => {
    const { top, height } = event.currentTarget.getBoundingClientRect();
    const i = Math.max(
      0,
      Math.min(
        available.length - 1,
        Math.floor(((event.clientY - top) * available.length) / height)
      )
    );
    const letter = available[i];
    if (letter === lastDrag.current) return;
    lastDrag.current = letter;
    jump(letter);
  };
  return (
    <div className="artist-index" dir="ltr">
      <div
        className="artist-letters"
        data-dragging={dragging}
        style={{ '--letter-count': available.length } as CSSProperties}
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-orientation="vertical"
        aria-valuemin={1}
        aria-valuemax={available.length}
        aria-valuenow={available.indexOf(selected) + 1}
        aria-valuetext={selected}
        onKeyDown={(e) => {
          switch (e.key) {
            case 'ArrowUp':
            case 'ArrowLeft':
              move(-1);
              break;
            case 'ArrowDown':
            case 'ArrowRight':
              move(1);
              break;
            case 'Home':
              jump(available[0]);
              break;
            case 'End':
              jump(available[available.length - 1]);
              break;
            default:
              if (
                e.ctrlKey ||
                e.metaKey ||
                e.altKey ||
                !starts.has(e.key.toUpperCase())
              )
                return;
              jump(e.key.toUpperCase());
          }
          e.preventDefault();
          e.stopPropagation();
        }}
        onWheel={(e) => {
          if (e.deltaY) move(Math.sign(e.deltaY));
        }}
        onPointerDown={(e) => {
          if (e.button !== 0 || !e.isPrimary) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          setDragging(true);
          lastDrag.current = '';
          point(e);
        }}
        onLostPointerCapture={() => setDragging(false)}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) point(e);
        }}
      >
        {available.map((letter) => (
          <span
            key={letter}
            data-letter={letter}
            data-active={letter === selected}
            data-zoom={letter === (dragging ? selected : preview)}
          >
            {letter}
          </span>
        ))}
      </div>
    </div>
  );
}
