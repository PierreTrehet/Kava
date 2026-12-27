import { invoke } from '@tauri-apps/api/core';
import { ListVideo, LogIn, LogOut, Film, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { isTauriApp } from '@/lib/tauri';

export function instagramLink(raw: string) {
  try {
    const u = new URL(raw.trim());
    if (
      u.protocol !== 'https:' ||
      u.username ||
      u.password ||
      u.port ||
      !['www.instagram.com', 'instagram.com'].includes(u.hostname)
    )
      return;
    const match = /^\/stories\/([\w.]+)(?:\/(\d+))?\/?$/.exec(u.pathname);
    if (match?.[1] === 'highlights' && match[2]) {
      return {
        collection:
          'https://www.instagram.com/stories/highlights/' + match[2] + '/'
      };
    }
    if (match && match[1] !== 'highlights') {
      const collection = 'https://www.instagram.com/stories/' + match[1] + '/';
      return {
        collection,
        single: match[2] ? collection + match[2] + '/' : undefined
      };
    }
    if (/^\/(?:p|tv|reel)\/[\w-]+\/?$/.test(u.pathname)) return {};
  } catch {
    // Unfinished paste or invalid URL.
  }
}

export function StoryScope({
  all,
  toggle,
  busy
}: {
  all: boolean;
  toggle: () => void;
  busy: boolean;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className="k-button quiet self-start"
      disabled={busy}
      onClick={toggle}
    >
      {all ? <Film /> : <ListVideo />}
      {t(all ? 'instagram.single' : 'instagram.all')}
    </button>
  );
}

export function InstagramAccount({ retry }: { retry?: () => void }) {
  const { t } = useTranslation();
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  useEffect(() => {
    if (!isTauriApp()) return;
    active.current = true;
    let cancelled = false;
    void invoke<boolean>('instagram_connected')
      .then((value) => {
        if (!cancelled) setConnected(value === true);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      active.current = false;
    };
  }, []);
  if (!isTauriApp()) return null;
  const logout = connected && !retry;
  async function change() {
    setBusy(true);
    try {
      if (logout) {
        await invoke('instagram_disconnect');
        setConnected(false);
      } else if (
        connected &&
        retry &&
        (await invoke<boolean>('instagram_connected'))
      ) {
        if (active.current) retry();
      } else {
        const ok = await invoke<boolean>('instagram_login');
        if (!active.current) return;
        setConnected(ok);
        if (ok) retry?.();
      }
    } catch {
      toast.error(t('instagram.error'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="k-wrap">
      <button
        type="button"
        disabled={busy}
        className="k-button"
        onClick={() => void change()}
      >
        {logout ? <LogOut /> : connected ? <RefreshCw /> : <LogIn />}
        {t(
          busy
            ? 'instagram.wait'
            : logout
              ? 'instagram.logout'
              : connected
                ? 'instagram.again'
                : 'instagram.login'
        )}
      </button>
      {!retry && <p className="k-text k-muted">{t('instagram.hint')}</p>}
    </div>
  );
}
