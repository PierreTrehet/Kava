import { useTranslation } from 'react-i18next';
import type { Playlist } from '@/store/playlistStore';

type Props = {
  others: Playlist[];
  busy: boolean;
  clearing?: boolean;
  moving: boolean;
  onMove: (move: boolean) => void;
};

// Show affected collections before any operation that can replace membership.
// Choosing another target or changing the selection resets "move" in the parent.
export function PlaylistScope({
  others,
  busy,
  clearing,
  moving,
  onMove
}: Props) {
  const { t } = useTranslation();
  return (
    <div className="association-scope">
      {!clearing && (
        <div className="k-wrap">
          <button
            type="button"
            className="k-button"
            aria-pressed={!moving}
            disabled={busy}
            onClick={() => onMove(false)}
          >
            {t('desk.alsoAdd')}
          </button>
          <button
            type="button"
            className="k-button"
            aria-pressed={moving}
            disabled={busy}
            onClick={() => onMove(true)}
          >
            {t('desk.moveInto')}
          </button>
        </div>
      )}
      <p
        className={!clearing && !moving ? 'k-muted' : 'pref-warning'}
        role="status"
      >
        {t(
          clearing
            ? 'desk.removeAllMembership'
            : moving
              ? 'desk.removeMembership'
              : 'desk.retainMembership'
        )}{' '}
        {others
          .slice(0, 3)
          .map((p) => p.name)
          .join(' · ')}
        {others.length > 3 ? ' +' + (others.length - 3) : ''}
      </p>
    </div>
  );
}
