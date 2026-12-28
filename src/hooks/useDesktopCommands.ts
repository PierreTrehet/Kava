import { i18n } from '@/lib/i18n';
import { useEffect, useEffectEvent } from 'react';
import { isTauriApp } from '@/lib/tauri';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { toast } from 'sonner';

type Controls = {
  active: boolean;
  playing: boolean;
  toggle: () => void;
  mute: () => void;
  next?: () => void;
  previous?: () => void;
};
export function useDesktopCommands(controls: Controls) {
  const state = controls.active ? (controls.playing ? 2 : 1) : 0;
  const run = useEffectEvent((action: string) => {
    if (action === 'transfer-error') {
      toast.error(i18n.t('listening.transferFailed'));
      return;
    }
    if (!controls.active) return;
    if (
      action === 'toggle' ||
      (action === 'pause' && controls.playing) ||
      (action === 'resume' && !controls.playing)
    )
      controls.toggle();
    if (action === 'next') controls.next?.();
    if (action === 'previous') controls.previous?.();
    if (action === 'mute') controls.mute();
  });
  useEffect(() => {
    if (!isTauriApp()) return;
    const pending = listen<string>('desktop-command', (event) =>
      run(event.payload)
    );
    return () => {
      void pending.then((stop) => stop());
    };
  }, []);
  useEffect(() => {
    if (isTauriApp())
      void invoke('desktop_player', { player: state }).catch(() => undefined);
  }, [state]);
}
