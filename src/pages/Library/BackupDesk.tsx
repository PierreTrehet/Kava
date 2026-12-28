import { useTranslation } from 'react-i18next';
import { useEffect, useRef, useState } from 'react';
import { ArchiveRestore, FileDown, FileUp, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { useDesk } from '@/store/deskStore';
import { usePlaylistStore } from '@/store/playlistStore';
import { usePlaybackPositions } from '@/store/playbackPositions';
import { useFavoriteStore } from '@/store/favoriteStore';
import { useOrganizer } from '@/store/organizerStore';
import {
  useLibraryStore,
  type LibraryEntry as Media
} from '@/store/libraryStore';
import { useQueueStore } from '@/store/queueStore';
import { readText, saveText } from '@/lib/textDocument';
import { invokeCommand } from '@/lib/invokeCommand';
import { isTauriApp } from '@/lib/tauri';
import { refreshLibrary } from '@/lib/onlineMedia';
import {
  makeBackup,
  parseBackup,
  importPlan,
  restoreSettings,
  type LibraryBackup
} from '@/lib/desktopBackup';
import { readDisplaySetting, saveDisplaySetting } from './libraryView';
import { fetchFavorites } from './ipc';
import {
  ConfirmChoice,
  ToolBody,
  ToolTabs,
  useOperation
} from './LibraryTools';
import { PortableDesk } from './PortableDesk';
import type { DeskTools } from './deskActions';

function pinnedPlaylists() {
  let pins: string[] = [];
  try {
    const all = JSON.parse(readDisplaySetting('pinnedPlaylists') ?? '[]');
    if (Array.isArray(all)) pins = all;
  } catch {
    /* Ignore obsolete pin preferences. */
  }
  return pins.filter((id) => typeof id === 'string');
}
function snapshot(hashes: Record<string, string> = {}) {
  return makeBackup({
    ...useDesk.getState(),
    items: useLibraryStore.getState().items,
    lists: usePlaylistStore.getState().playlists,
    details: useOrganizer.getState().details,
    favorites: [...useFavoriteStore.getState().ids],
    positions: usePlaybackPositions.getState().records,
    pins: pinnedPlaylists(),
    hashes
  });
}

async function restore(backup: LibraryBackup, t: import('i18next').TFunction) {
  const current = () =>
    restoreSettings(
      {
        ...useDesk.getState(),
        pins: pinnedPlaylists(),
        positions: usePlaybackPositions.getState().records
      },
      backup
    );
  const check = current();
  // A failed quota check must leave the native data intact.
  try {
    localStorage.setItem('kava.restore.reserve', JSON.stringify(check));
    localStorage.removeItem('kava.restore.reserve');
  } catch {
    throw new Error(t('desk.noPrefsSpace'));
  }
  const data = {
    favorites: backup.favorites,
    playlists: backup.playlists,
    details: backup.details
  };
  await invokeCommand<void>('archive_restore', { data }, async (m) => {
    m.mergeBrowserLibrary(data);
    const catalog = useOrganizer.getState();
    const edits = Object.entries(data.details).filter(
      ([id]) => !catalog.details[id]
    );
    if (edits.length) await catalog.apply(edits);
  });
  // Playback can advance while Rust restores the playlists. Merge against the latest state.
  const { pins, positions, ...patch } = current();
  useDesk.getState().set(patch);
  usePlaybackPositions.getState().restore(positions);
  saveDisplaySetting('pinnedPlaylists', JSON.stringify(pins));
  window.dispatchEvent(new Event('kava:pins'));
  try {
    const [favorites] = await Promise.all([
      fetchFavorites(),
      refreshLibrary(),
      useOrganizer.getState().refresh(),
      useQueueStore.getState().refresh()
    ]);
    useFavoriteStore.setState({ ids: new Set(favorites) });
  } catch {
    throw new Error(t('desk.restoredRefresh'));
  }
}
export function BackupDesk({ tools }: { tools: DeskTools }) {
  const { t } = useTranslation();
  const options = ['Bibliothèque', 'Playlists transportables'] as const;
  const [mode, select] = useState<(typeof options)[number]>('Bibliothèque');
  return (
    <ToolBody>
      <h3 className="k-subtitle">{t('desk.backups')}</h3>
      <ToolTabs options={options} active={mode} onChange={select} />
      {mode === 'Bibliothèque' ? (
        <MetadataBackup tools={tools} />
      ) : (
        <PortableDesk tools={tools} />
      )}
    </ToolBody>
  );
}

function MetadataBackup({ tools }: { tools: DeskTools }) {
  const { t, i18n } = useTranslation();
  const desk = useDesk();
  const [ask, confirm] = useState(false);
  const [show, preview] = useState<ReturnType<typeof importPlan>>();
  const [strong, toggle] = useState(false);
  const [status, notify] = useState('');
  const [result, setResult] = useState('');
  const { busy, error, run } = useOperation();
  const stopped = useRef(false);
  const { items, lists } = tools;
  const positions = usePlaybackPositions((s) => s.records);
  const favorites = useFavoriteStore((s) => s.ids);
  useEffect(
    () => () => {
      stopped.current = true;
    },
    []
  );
  const identify = async (files: Media[]) => {
    const local = files.filter((e) => !!e.path && !e.missing);
    const out: Record<string, string> = {};
    const step = 4;
    for (let i = 0; i < local.length; i += step) {
      if (stopped.current) throw new Error(t('desk.scanStopped'));
      notify(t('desk.identifying') + ' ' + i + ' / ' + local.length);
      const ids = local.slice(i, i + step).map((e) => e.id);
      Object.assign(
        out,
        await invokeCommand<Record<string, string>>(
          'archive_hashes',
          { ids },
          () => ({})
        )
      );
    }
    if (stopped.current) throw new Error(t('desk.stopped'));
    return out;
  };
  const handle = (action: 'save' | 'read') =>
    void run(async () => {
      confirm(false);
      preview(undefined);
      setResult('');
      notify('');
      stopped.current = false;
      try {
        if (action === 'save') {
          await useOrganizer.getState().refresh();
          const hashes = strong ? await identify(items) : {};
          if (stopped.current) return;
          const archive = snapshot(hashes);
          const stamp = new Date()
            .toISOString()
            .slice(0, 19)
            .replace(/:/g, '-');
          const doc = JSON.stringify(archive);
          if (new TextEncoder().encode(doc).length > 16 * 1024 * 1024)
            throw new Error(t('desk.largeBackup'));
          const path = await saveText('backup', 'Kava-' + stamp + '.json', doc);
          if (path)
            setResult(
              t('desk.saved', {
                lists: archive.playlists.length,
                stars: archive.favorites.length
              }) +
                (strong
                  ? ' · ' + t('desk.hashes', { n: Object.keys(hashes).length })
                  : '')
            );
        } else {
          const doc = await readText('backup');
          if (!doc || stopped.current) return;
          const archive = parseBackup(doc.content);
          const hashes = archive.media.some((e) => e.sha256)
            ? await identify(items)
            : {};
          if (!stopped.current)
            preview(
              importPlan(archive, useLibraryStore.getState().items, hashes)
            );
        }
      } finally {
        notify('');
      }
    });
  const accept = () =>
    void run(async () => {
      if (!show) return;
      await restore(show.backup, t);
      confirm(false);
      preview(undefined);
      setResult(t('desk.restored', { count: show.matched, n: show.matched }));
      toast.success(t('desk.complete'));
    });
  return (
    <>
      <ToolBody busy={busy} error={error}>
        <p>{t('desk.backupHelp')}</p>
        <div className="tools-box">
          <h3 className="k-minor">{t('desk.included')}</h3>
          <p>
            {t('desk.organization', {
              l: lists.length,
              f: favorites.size,
              p: positions.length,
              m: desk.marks.length,
              v: desk.views.length
            })}
          </p>
          <p className="k-muted">{t('desk.moreSaved')}</p>
          <h3 className="k-minor">{t('desk.excluded')}</h3>
          <p className="k-muted">{t('desk.stays')}</p>
          {isTauriApp() && (
            <label>
              <input
                type="checkbox"
                checked={strong}
                onChange={(e) => toggle(e.target.checked)}
              />
              <span>
                {t('desk.strong')}
                <small className="block k-muted">{t('desk.expensive')}</small>
              </span>
            </label>
          )}
          <button
            type="button"
            className="k-button primary self-start"
            disabled={desk.discreet}
            onClick={() => handle('save')}
          >
            <FileDown />
            {t('desk.exportLibrary')}
          </button>
          {desk.discreet && <p>{t('desk.exitPrivate')}</p>}
        </div>
        <div className="k-line">
          <strong>{t('desk.restoreFile')}</strong>
          <button
            type="button"
            className="k-button"
            onClick={() => handle('read')}
          >
            <FileUp />
            {t('desk.chooseBackup')}
          </button>
        </div>
        {show && (
          <section className="tools-box">
            <strong className="k-wrap">
              <ShieldCheck size={18} />
              {t('desk.dated')}{' '}
              {new Date(show.backup.createdAt).toLocaleString(i18n.language)}
            </strong>
            <p>
              {t('desk.previewSummary', {
                n: show.matched,
                l: show.backup.playlists.length,
                f: show.backup.favorites.length,
                p: show.backup.positions.length,
                m: show.backup.marks.length
              })}
            </p>
            {!!show.unresolved.length && (
              <p className="tools-error">
                {show.unresolved.length}{' '}
                {t('desk.unrecognized', { count: show.unresolved.length })}
              </p>
            )}
            <p>{t('desk.mergeHelp')}</p>
            <details>
              <summary>{t('desk.restoreLists')}</summary>
              <div className="tools-list">
                {show.backup.playlists.map((l) => (
                  <span key={l.id}>
                    {l.name} ·{' '}
                    {l.itemIds.length === 1
                      ? t('desk.oneItem')
                      : t('desk.numItems', { n: l.itemIds.length })}
                  </span>
                ))}
              </div>
            </details>
            <div className="k-wrap">
              <button
                type="button"
                className="k-button"
                onClick={() => {
                  confirm(false);
                  preview(undefined);
                }}
              >
                {t('desk.closePreview')}
              </button>
              <button
                type="button"
                className="k-button primary"
                disabled={ask}
                onClick={() => confirm(true)}
              >
                <ArchiveRestore />
                {t('desk.restore')}
              </button>
            </div>
            {ask && (
              <ConfirmChoice
                question={t('desk.mergePrompt')}
                action={t('desk.restoreConfirm')}
                accept={accept}
                cancel={() => confirm(false)}
              />
            )}
          </section>
        )}
        {result && (
          <p className="tools-box" role="status">
            {result}
          </p>
        )}
        {status && <p role="status">{status}</p>}
      </ToolBody>
      {busy && status && (
        <button
          className="k-button"
          onClick={() => {
            stopped.current = true;
          }}
        >
          {t('desk.stopScan')}
        </button>
      )}
    </>
  );
}
