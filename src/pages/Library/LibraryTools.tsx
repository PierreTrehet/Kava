import { useTranslation } from 'react-i18next';
import { useRef, useState, type ReactNode } from 'react';
import { Check, LoaderCircle } from 'lucide-react';
import { toast } from 'sonner';
import { MediaArtwork } from '@/components/media/MediaArtwork';
import { formatBytes, formatDuration } from '@/lib/mediaFormat';
import { messageOf } from '@/lib/onlineMedia';
import type { LibraryEntry } from '@/store/libraryStore';
import './tools.css';

export function useOperation() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  async function run(work: () => unknown | Promise<unknown>, notice?: string) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      await work();
      if (notice) toast.success(notice);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return { busy, error, run, clearError: () => setError('') };
}

// Tab IDs are stable across saved views and navigation requests.
export const deskLabels: Record<string, string> = {
  Bibliothèque: 'appShell.nav.library.label',
  'Playlists transportables': 'desk.portable',
  Sauvegardes: 'desk.backups',
  Reprendre: 'manager.resume',
  Stockage: 'desk.storage',
  'Hors connexion': 'desk.offlineMode',
  Index: 'desk.index',
  'Mes fichiers': 'desk.files',
  'Par poids': 'desk.bySize',
  'Fichiers absents': 'desk.missing',
  'Copies hors ligne': 'desk.copies',
  'Transferts interrompus': 'desk.interrupted',
  Rechercher: 'manager.searchShort',
  'Artistes et albums': 'desk.creators',
  'Mes sélections': 'desk.selections',
  Playlists: 'downloads.playlistManager.title',
  Ordre: 'desk.order',
  'File de lecture': 'manager.playQueue',
  Groupes: 'desk.groups',
  'Selon la durée': 'desk.byDuration',
  Comparer: 'desk.compare',
  Fusion: 'desk.merge',
  'En commun': 'desk.common',
  'Première seule': 'desk.onlyFirst',
  'Seconde seule': 'desk.onlySecond',
  Fiche: 'desk.entry',
  Corriger: 'desk.edit',
  Versions: 'desk.versions',
  Relier: 'desk.connectFile',
  Participations: 'desk.appearsOn',
  Créateurs: 'desk.artists',
  Tout: 'library.filters.kind.all',
  Albums: 'desk.albums',
  Vidéos: 'library.filters.kind.video'
};

export function ToolTabs<T extends string>({
  options,
  active,
  onChange,
  label
}: {
  options: readonly T[];
  active: T;
  onChange: (v: T) => void;
  label?: (id: T) => string;
}) {
  const { t } = useTranslation();
  return (
    <div className="tools-tabs" role="group" aria-label={t('desk.sections')}>
      {options.map((o) => (
        <button
          className="k-choice"
          type="button"
          key={o}
          onClick={() => onChange(o)}
          aria-pressed={active === o}
        >
          {label ? label(o) : deskLabels[o] ? t(deskLabels[o]) : o}
        </button>
      ))}
    </div>
  );
}

export function ToolBody({
  busy,
  error,
  children
}: {
  busy?: boolean;
  error?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <fieldset className="tools-body" disabled={busy}>
      {children}
      {busy && (
        <p role="status" className="k-wrap">
          <LoaderCircle className="animate-spin" size={17} /> {t('desk.busy')}
        </p>
      )}
      {error && (
        <p role="alert" className="tools-error">
          {error}
        </p>
      )}
    </fieldset>
  );
}

export function TitleCard({
  item,
  children,
  artwork
}: {
  item: LibraryEntry;
  children?: ReactNode;
  artwork?: string;
}) {
  const { t, i18n } = useTranslation();
  return (
    <div className="tools-item">
      <div className="tools-art">
        <MediaArtwork
          title={item.title}
          source={artwork || item.artworkPath}
          kind={item.kind}
          mediaPath={item.path}
          revision={item.sizeBytes}
        />
      </div>
      <div className="min-w-0 flex-1">
        <strong>{item.title}</strong>
        <p className="k-muted">
          {[
            item.uploader,
            item.kind === 'video'
              ? t('common.labels.video')
              : t('common.labels.audio'),
            formatDuration(item.durationSec),
            item.sizeBytes ? formatBytes(item.sizeBytes, i18n.language) : null,
            item.missing
              ? t('desk.copyMissing')
              : item.savedLink
                ? item.path
                  ? t('desk.both')
                  : t('desk.online')
                : t('library.sources.local')
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
        {children}
      </div>
    </div>
  );
}

export function ConfirmChoice({
  question,
  action,
  accept,
  cancel
}: {
  question: ReactNode;
  action: string;
  accept: () => void;
  cancel: () => void;
}) {
  const { t } = useTranslation();
  return (
    <section className="tools-confirm" role="alert">
      <p>{question}</p>
      <div className="k-wrap mt-3">
        <button type="button" className="k-button" onClick={cancel} autoFocus>
          {t('common.actions.cancel')}
        </button>
        <button type="button" className="k-button primary" onClick={accept}>
          <Check size={15} />
          {action}
        </button>
      </div>
    </section>
  );
}
