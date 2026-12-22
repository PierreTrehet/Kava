import { useEffect } from 'react';

const normalize = (shortcut: string) =>
  shortcut.toLowerCase().replace(/\s+/g, '');

const matchEvent = (event: KeyboardEvent, shortcut: string) => {
  const normalized = normalize(shortcut);
  const parts = normalized.split('+');
  const ctrl = parts.includes('ctrl');
  const shift = parts.includes('shift');
  const alt = parts.includes('alt');
  const meta = parts.includes('meta');
  const key = parts[parts.length - 1];

  if (
    ctrl !== event.ctrlKey ||
    shift !== event.shiftKey ||
    alt !== event.altKey ||
    meta !== event.metaKey
  ) {
    return false;
  }

  return event.key.toLowerCase() === key;
};

type Shortcut = string | string[];

type Handler = () => void;

export function useShortcut(shortcut: Shortcut, handler: Handler) {
  useEffect(() => {
    const shortcuts = Array.isArray(shortcut) ? shortcut : [shortcut];
    const listener = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        document.querySelector(
          '[role="dialog"]:not([aria-modal="false"]),[role="alertdialog"]'
        )
      )
        return;
      if (shortcuts.some((item) => matchEvent(event, item))) {
        event.preventDefault();
        handler();
      }
    };

    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [shortcut, handler]);
}
