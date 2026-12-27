import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { toast } from 'sonner';
import { i18n } from '@/lib/i18n';
import {
  isTauriApp,
  setMiniPlayerWindow,
  setWindowAlwaysOnTop
} from '@/lib/tauri';

const smallWindow = '(width < 640px), (height < 420px)';

export function useMiniPlayer(audioLoaded: boolean, videoOpen: boolean) {
  const native = isTauriApp();
  const [small, setSmall] = useState(
    () => window.matchMedia(smallWindow).matches
  );
  const [requested, setRequested] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [pinned, setPinned] = useState(false);

  useEffect(() => {
    const query = window.matchMedia(smallWindow);
    const update = () => {
      setSmall(query.matches);
      if (!query.matches) setDismissed(false);
      // Resizing a form must not collapse the desktop into the 82px player.
      // Keep this choice until the window grows or the user explicitly
      // requests the player. Only check on a breakpoint change.
      else if (
        document.querySelector(
          '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], .conversion-editor:not([inert] *)'
        )
      )
        setDismissed(true);
    };
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  const automatic = small && audioLoaded && !dismissed;
  useEffect(() => {
    if (videoOpen) setRequested(false);
  }, [videoOpen]);
  const active = !videoOpen && (requested || automatic);
  const useNativeFrame = native && active;

  const toggle = useCallback(() => {
    setRequested(!active);
    setDismissed(active && small);
  }, [active, small]);

  useLayoutEffect(() => {
    if (!useNativeFrame) return;
    const roots = [document.documentElement, document.body];
    for (const root of roots) root.classList.add('kava-mini-player');
    return () => {
      for (const root of roots) root.classList.remove('kava-mini-player');
    };
  }, [useNativeFrame]);

  useEffect(() => {
    if (!native) return;
    let current = true;
    void setMiniPlayerWindow(useNativeFrame).then((ok) => {
      if (!current || ok) return;
      setRequested(!useNativeFrame);
      setDismissed(useNativeFrame);
      toast.error(i18n.t('playbackBar.windowToggleFailed'));
    });
    return () => {
      current = false;
    };
  }, [native, useNativeFrame]);

  useEffect(() => {
    if (!native || !pinned) return;
    let current = true;
    void setWindowAlwaysOnTop(useNativeFrame).then((ok) => {
      if (!current || ok) return;
      setPinned(false);
      toast.error(i18n.t('playbackBar.pinToggleFailed'));
    });
    return () => {
      current = false;
    };
  }, [native, pinned, useNativeFrame]);

  const togglePin = useCallback(async () => {
    if (!pinned) setPinned(true);
    else if (await setWindowAlwaysOnTop(false)) setPinned(false);
    else toast.error(i18n.t('playbackBar.pinToggleFailed'));
  }, [pinned]);

  return {
    active,
    requested,
    useNativeFrame,
    toggle,
    pinned,
    togglePin: native ? togglePin : undefined
  };
}
