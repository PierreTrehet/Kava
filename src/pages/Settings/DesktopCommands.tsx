import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { isTauriApp } from '@/lib/tauri';
import { Keyboard } from 'lucide-react';
import { useEffect, useState } from 'react';

type Options = { preset: 'off' | 'letters' | 'function'; quick: boolean };
type Report = { options: Options; tray: boolean; conflict?: string };
const query = (options?: Options) =>
  invoke<Report>('desktop_options', { options: options ?? null });
export function DesktopCommands() {
  const { t } = useTranslation();
  const sets = {
    off: t('desk.keysOff'),
    letters: t('desk.letters'),
    function: t('desk.functionKeys')
  };
  const actions = [
    t('desk.toggle'),
    t('desk.prevItem'),
    t('desk.nextItem'),
    t('workspace.video.mute'),
    t('desk.toggleTransfers')
  ];
  const [data, show] = useState<Report>();
  const [busy, wait] = useState(false);
  const [error, fail] = useState(false);
  useEffect(() => {
    if (!isTauriApp()) return;
    let live = true;
    void query()
      .then((v) => {
        if (live) show(v);
      })
      .catch(() => {
        if (live) fail(true);
      });
    return () => {
      live = false;
    };
  }, []);
  if (!isTauriApp()) return null;
  const prefs = data?.options;
  const change = (patch: Partial<Options>) => {
    if (!prefs || busy) return;
    wait(true);
    fail(false);
    void query({ ...prefs, ...patch })
      .then(show)
      .catch(() => fail(true))
      .finally(() => wait(false));
  };
  const keys =
    prefs?.preset === 'letters'
      ? ['K', 'J', 'L', 'M', 'T']
      : ['F5', 'F6', 'F7', 'F8', 'F9'];
  return (
    <section className="space-y-3">
      <h2 className="k-subtitle k-wrap">
        <Keyboard size={20} />
        {t('desk.desktop')}
      </h2>
      <p className="k-muted">{t('desk.shortcutsHelp')}</p>
      {prefs && (
        <fieldset disabled={busy} className="min-w-0 space-y-3">
          <legend className="k-minor mb-2">{t('desk.shortcuts')}</legend>
          <div className="k-wrap">
            {(Object.keys(sets) as Array<Options['preset']>).map((preset) => (
              <button
                key={preset}
                type="button"
                className="k-choice"
                aria-pressed={prefs.preset === preset}
                onClick={() => change({ preset })}
              >
                {sets[preset]}
              </button>
            ))}
          </div>
          {prefs.preset !== 'off' && (
            <dl className="grid gap-2">
              {actions.map((name, i) => (
                <div className="k-line flex-wrap" key={name}>
                  <dt>{name}</dt>
                  <dd>
                    <kbd className="k-key" dir="ltr">
                      {t('desk.modifiers')} {keys[i]}
                    </kbd>
                  </dd>
                </div>
              ))}
            </dl>
          )}
          <label className="k-wrap">
            <input
              type="checkbox"
              checked={prefs.quick}
              onChange={(e) => change({ quick: e.target.checked })}
            />
            {t('desk.quick')}
          </label>
          <p className="k-muted">
            {data.tray ? t('desk.tray') : t('desk.noTray')}
          </p>
        </fieldset>
      )}
      {data?.conflict && (
        <p className="tools-error" role="alert">
          {t('desk.conflict')} <bdi>{data.conflict}</bdi>
          {t('desk.inactive')}
        </p>
      )}
      {error && (
        <p className="tools-error" role="alert">
          {t('desk.prefsFailed')}
        </p>
      )}
    </section>
  );
}
