import { useEffect, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useOperation } from '@/pages/Library/LibraryTools';

import { i18n } from '@/lib/i18n';

type Status = { token: string; label: string; done?: number; total?: number };

// Native passage commands and the standalone caption parser expose stable French notices.
// Translate known notices only, leaving paths and user-supplied text untouched.
const notices = [
  'copyTracks',
  'encodeClip',
  'verifyClip',
  'downloadEngine',
  'downloadModel',
  'verifyDigest',
  'verifyModel',
  'prepareAudio',
  'recognize',
  'cancelled',
  'invalidDocument',
  'noSpeech',
  'processError',
  'installError',
  'alreadyRunning',
  'expired',
  'newName',
  'badClip',
  'checkSpan',
  'clipSpace',
  'clipError',
  'toolsSpace',
  'toolsFolder',
  'chooseLanguage',
  'silent',
  'tempSpace',
  'tooLong',
  'badEncoding',
  'badSubtitles'
];
export function readerNotice(text: string) {
  if (!text || i18n.language === 'fr') return text;
  const message = notices.find(
    (key) => i18n.getResource('fr', 'translation', 'listening.' + key) === text
  );
  return message ? i18n.t('listening.' + message) : text;
}
export function usePassage() {
  const { run, busy, error } = useOperation();
  const [progress, setProgress] = useState<Status>();
  const [result, notify] = useState('');
  const token = useRef('');
  const stop = () => {
    const id = token.current;
    if (id) void invoke('passage_cancel', { token: id }).catch(() => undefined);
  };
  useEffect(() => {
    if (!isTauri()) return;
    const sub = listen<Status>('kava-passage', ({ payload }) => {
      if (payload.token === token.current) setProgress(payload);
    });
    return () => {
      stop();
      token.current = '';
      void sub.then((off) => off());
    };
  }, []);
  function work<T>(
    action: Record<string, unknown>,
    complete: (value: T) => Promise<string> | string
  ) {
    return run(async () => {
      const id = crypto.randomUUID();
      token.current = id;
      notify('');
      setProgress(undefined);
      try {
        const data = await invoke<T>('passage_work', { token: id, action });
        if (token.current === id) notify(await complete(data));
      } finally {
        token.current = '';
        setProgress(undefined);
      }
    });
  }
  return {
    busy,
    run,
    error: readerNotice(error),
    work,
    stop,
    result,
    progress: progress && { ...progress, label: readerNotice(progress.label) }
  };
}
