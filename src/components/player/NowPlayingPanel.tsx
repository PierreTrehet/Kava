import { showDesk } from '@/store/deskStore';
import { ListPlus as SaveQueue } from 'lucide-react';
import { openNearby } from '@/components/nearby/open';
import { Smartphone } from 'lucide-react';
import { canPlay } from '@/lib/hybrid';
import { PanelContent } from '@/components/dialogs/PanelContent';
import { useMemo, useRef, type MouseEvent } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  AudioLines,
  Clock3,
  ArrowLeft,
  Ellipsis,
  GripVertical,
  Heart,
  ListMusic,
  Pause,
  PictureInPicture2,
  Play,
  X
} from 'lucide-react';
import { Virtuoso } from 'react-virtuoso';
import { SourceLabel } from '@/components/icons/SourceLabel';
import { UNKNOWN_SOURCE_LABEL } from '@/lib/sourceLabels';
import { useTranslation } from 'react-i18next';
import type { LibraryEntry } from '@/store/libraryStore';
import { useQueueItems } from '@/components/conversion/dropPlayback';
import { useLibraryNavigation } from '@/store/libraryNavigation';
import { ListeningButton } from './ListeningPanel';
import { usePlayerStore } from '@/store/playerStore';
import { usePlaybackPositions } from '@/store/playbackPositions';
import { useFavoriteStore } from '@/store/favoriteStore';
import { formatBytes, formatDuration, formatTime } from '@/lib/mediaFormat';
import { pauseMedia, startMedia } from '@/store/videoStore';
import { MediaArtwork } from '@/components/media/MediaArtwork';
import { deriveMediaLabels } from '@/pages/Library/mediaDisplay';

function usePlayQueue() {
  const items = useQueueItems();
  const currentId = usePlayerStore((s) => s.currentId);
  const queue = usePlayerStore((s) => s.queue);
  const byId = useMemo(() => new Map(items.map((e) => [e.id, e])), [items]);
  const current = currentId ? byId.get(currentId) : undefined;
  const upcoming = useMemo(() => {
    const result: LibraryEntry[] = [];
    const start = currentId ? queue.indexOf(currentId) + 1 : 0;
    for (let i = start; i < queue.length; i++) {
      const item = byId.get(queue[i]);
      if (item && canPlay(item) && item.id !== currentId) result.push(item);
    }
    return result;
  }, [byId, currentId, queue]);
  const context = useMemo(() => {
    if (!current?.playlistId || !current.playlistName) return;
    const position = queue.indexOf(current.id);
    if (
      position < 0 ||
      !queue.every((id) => byId.get(id)?.playlistId === current.playlistId)
    )
      return;
    return current.playlistName + ' · ' + (position + 1) + ' / ' + queue.length;
  }, [current, queue, byId]);
  return { current, upcoming, context };
}

function Cover({ entry }: { entry: LibraryEntry }) {
  return (
    <MediaArtwork
      source={entry.artworkPath}
      phoneArtwork={entry.phoneStream?.artwork}
      mediaPath={entry.path}
      revision={entry.sizeBytes}
      title={entry.title}
      kind={entry.kind}
    />
  );
}
function Track({
  entry,
  action,
  onShift
}: {
  entry: LibraryEntry;
  action: () => void;
  onShift?: (direction: -1 | 1) => void;
}) {
  const { title, subtitle } = deriveMediaLabels(entry);
  return (
    <button
      type="button"
      className="k-queue-track"
      onClick={action}
      aria-keyshortcuts={onShift ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
      onKeyDown={(event) => {
        if (!onShift || !event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
        event.preventDefault();
        event.stopPropagation();
        onShift(event.key === 'ArrowUp' ? -1 : 1);
      }}
      title={title}
    >
      <span className="k-queue-cover">
        <Cover entry={entry} />
      </span>
      <span className="min-w-0 flex-1">
        <strong className="block truncate">{title}</strong>
        <small className="block truncate k-muted">
          {entry.phoneStream && (
            <>
              <bdi>{entry.sourceLabel}</bdi> ·{' '}
            </>
          )}
          {subtitle}
        </small>
      </span>
    </button>
  );
}

// Only the small progress display subscribes to the playback clock.
function PlayingTime({ fallback }: { fallback?: number }) {
  const elapsed = usePlayerStore((s) => Math.floor(s.progressSec));
  const duration = usePlayerStore((s) => s.durationSec) || fallback;
  if (!duration || duration <= 0) return null;
  return (
    <div dir="ltr" className="queue-time">
      <span>{formatTime(elapsed)}</span>
      <progress
        max={duration}
        value={Math.min(elapsed, duration)}
        aria-hidden="true"
      />
      <span>{formatTime(duration)}</span>
    </div>
  );
}

function QueueSummary({ items }: { items: LibraryEntry[] }) {
  const { t } = useTranslation();
  const total = useMemo(
    () =>
      items.every((item) => item.durationSec && item.durationSec > 0)
        ? items.reduce((sum, item) => sum + (item.durationSec ?? 0), 0)
        : 0,
    [items]
  );
  return (
    <h3 className="k-minor k-wrap queue-summary">
      {t('manager.upNext')}
      <small className="k-queue-count">{items.length}</small>
      {total > 0 && (
        <small className="queue-duration" dir="ltr">
          <Clock3 aria-hidden />
          {formatTime(total)}
        </small>
      )}
    </h3>
  );
}

function Upcoming({
  items,
  manage = false
}: {
  items: LibraryEntry[];
  manage?: boolean;
}) {
  const { t } = useTranslation();
  const shift = usePlayerStore((s) => s.shiftUpcoming);
  const remove = usePlayerStore((s) => s.removeUpcoming);
  const move = usePlayerStore((s) => s.moveUpcoming);
  const dragged = useRef<string | null>(null);
  if (!items.length)
    return (
      <div className="k-empty">
        <ListMusic />
        <strong>{t('manager.emptyNext')}</strong>
        <p className="k-text max-w-64">{t('panels.queueHelp')}</p>
      </div>
    );
  return (
    <Virtuoso
      data={items}
      className="min-h-32 flex-1"
      computeItemKey={(_, item) => item.id}
      increaseViewportBy={160}
      itemContent={(index, entry) => (
        <div
          className="k-queue-item"
          onDragOver={(e) => {
            if (!manage || !dragged.current || dragged.current === entry.id)
              return;
            e.preventDefault();
            e.currentTarget.dataset.over = 'true';
          }}
          onDragLeave={(e) => {
            delete e.currentTarget.dataset.over;
          }}
          onDrop={(e) => {
            delete e.currentTarget.dataset.over;
            if (!manage || !dragged.current) return;
            e.preventDefault();
            move(dragged.current, entry.id);
            dragged.current = null;
          }}
        >
          {!manage && (
            <small className="queue-index">
              {String(index + 1).padStart(2, '0')}
            </small>
          )}
          {manage && (
            <span
              draggable
              className="k-grip"
              aria-hidden="true"
              onDragStart={(e) => {
                dragged.current = entry.id;
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', entry.title);
              }}
              onDragEnd={() => {
                dragged.current = null;
              }}
            >
              <GripVertical size={19} />
            </span>
          )}
          <Track
            entry={entry}
            onShift={
              manage ? (direction) => shift(entry.id, direction) : undefined
            }
            action={() =>
              void startMedia(entry, usePlayerStore.getState().queue)
            }
          />
          {manage ? (
            <>
              <small className="queue-item-duration" dir="ltr">
                {formatDuration(entry.durationSec)}
              </small>
              <button
                className="k-icon queue-remove"
                aria-label={t('manager.removeUpcoming')}
                title={t('manager.removeUpcoming')}
                onClick={() => remove(entry.id)}
              >
                <X />
              </button>
            </>
          ) : (
            <small dir="ltr">{formatDuration(entry.durationSec)}</small>
          )}
        </div>
      )}
    />
  );
}

export function QueueDrawer({
  onClose,
  onListen
}: {
  onClose: () => void;
  onListen: () => void;
}) {
  const { t } = useTranslation();
  const { current, upcoming, context } = usePlayQueue();
  const status = usePlayerStore((s) => s.status);
  const playing = status === 'playing';
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="k-shade subtle" />
        <PanelContent
          className="k-panel drawer k-queue"
          aria-describedby={undefined}
        >
          <header className="k-separator">
            <Dialog.Title className="k-subtitle">
              <ListMusic aria-hidden />
              {t('manager.playQueue')}
            </Dialog.Title>
            {current && !current.preview && (
              <button
                type="button"
                className="k-icon ms-auto"
                title={t('listening.savePlaylist')}
                aria-label={t('listening.savePlaylist')}
                onClick={() => {
                  onClose();
                  showDesk('Playlists', { queue: true });
                }}
              >
                <SaveQueue />
              </button>
            )}
            {current && <ListeningButton entry={current} />}
            {current && !current.preview && (
              <button
                type="button"
                className="k-icon"
                title={t('listening.handover')}
                aria-label={t('listening.handover')}
                onClick={() => {
                  onClose();
                  openNearby({ queue: true });
                }}
              >
                <Smartphone />
              </button>
            )}
            <Dialog.Close
              className="k-icon"
              aria-label={t('manager.hidePanel')}
            >
              <X />
            </Dialog.Close>
          </header>
          {current && (
            <section className="queue-feature">
              <h3>
                <AudioLines aria-hidden />
                <span className="truncate" title={context}>
                  {context || t('workspace.listening')}
                </span>
              </h3>
              <div className="k-queue-current">
                <Track entry={current} action={onListen} />
                <button
                  className="k-icon"
                  aria-label={t(
                    playing ? 'library.actions.pause' : 'library.actions.play'
                  )}
                  disabled={status === 'loading'}
                  onClick={() => {
                    if (playing) void pauseMedia();
                    else
                      void startMedia(current, usePlayerStore.getState().queue);
                  }}
                >
                  {playing ? (
                    <Pause fill="currentColor" />
                  ) : (
                    <Play fill="currentColor" />
                  )}
                </button>
              </div>
              <PlayingTime key={current.id} fallback={current.durationSec} />
            </section>
          )}
          <QueueSummary items={upcoming} />
          <Upcoming items={upcoming} manage />
        </PanelContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

type ListeningProps = {
  preview?: LibraryEntry;
  onRequestPlay: (entry: LibraryEntry, resume?: boolean) => void;
  onOpenQueue: () => void;
  onMiniPlayer: () => void;
  onMore: (entry: LibraryEntry, event: MouseEvent<HTMLElement>) => void;
};

export function NowPlayingPanel({
  preview,
  onRequestPlay,
  onOpenQueue,
  onMiniPlayer,
  onMore
}: ListeningProps) {
  const { t, i18n } = useTranslation();
  const { current, upcoming, context } = usePlayQueue();
  const entry = current ?? upcoming[0] ?? preview;
  const playing = usePlayerStore((s) => s.status === 'playing');
  const go = useLibraryNavigation((s) => s.go);
  const favorite = useFavoriteStore((s) => entry && s.ids.has(entry.id));
  const toggle = useFavoriteStore((s) => s.toggle);
  const bookmark = usePlaybackPositions((s) =>
    !current ? s.records.find((pos) => pos.id === entry?.id) : null
  );
  const details = entry
    ? [
        entry.phoneStream?.webStream
          ? t('link.savedLink')
          : (
              entry.phoneStream?.format ?? entry.path.split('.').pop()
            )?.toUpperCase(),
        formatDuration(entry.durationSec),
        entry.sizeBytes && formatBytes(entry.sizeBytes, i18n.language)
      ]
        .filter(Boolean)
        .join('  ·  ')
    : '';
  const pause = Boolean(current && playing);
  const action = () => {
    if (!entry) return;
    if (pause) void pauseMedia();
    else if (current || upcoming.length)
      void startMedia(
        entry,
        usePlayerStore.getState().queue,
        current ? undefined : bookmark?.position
      );
    else onRequestPlay(entry, Boolean(bookmark));
  };
  return (
    <div className="k-page listening-page">
      <header className="k-line k-separator">
        <h1 className="k-heading">{t('workspace.listening')}</h1>
        <button className="k-button" onClick={() => go({ type: 'back' })}>
          <ArrowLeft />
          {t('workspace.back')}
        </button>
      </header>
      <div className="k-listening k-scroll">
        {entry ? (
          <section className="k-listening-meta">
            <button
              className="k-listening-cover"
              onClick={action}
              aria-label={t(
                pause ? 'library.actions.pause' : 'library.actions.play'
              )}
            >
              <Cover entry={entry} />
              <span>{pause ? <Pause /> : <Play />}</span>
            </button>
            <div className="k-line">
              <h2
                className="k-subtitle line-clamp-2 wrap-anywhere"
                title={entry.title}
              >
                {entry.title}
              </h2>
              {!entry.preview && (
                <button
                  className="k-icon"
                  onClick={() => void toggle(entry.id, !favorite)}
                  aria-pressed={favorite}
                  aria-label={t(
                    favorite ? 'manager.unfavorite' : 'manager.favorite'
                  )}
                >
                  <Heart fill={favorite ? 'currentColor' : 'none'} />
                </button>
              )}
            </div>
            {context && (
              <p className="playlist-playing truncate" title={context}>
                {context}
              </p>
            )}
            <p className="k-minor k-muted truncate" title={entry.uploader}>
              {entry.uploader}
            </p>
            <div className="k-wrap k-muted k-text">
              {entry.sourceLabel !== UNKNOWN_SOURCE_LABEL && (
                <SourceLabel source={entry.sourceLabel} />
              )}
              <span dir="ltr">{details}</span>
            </div>
            <div className="k-wrap">
              {current && !current.preview && (
                <button
                  type="button"
                  className="k-button"
                  onClick={() => showDesk('Playlists', { queue: true })}
                >
                  <SaveQueue />
                  {t('listening.saveQueue')}
                </button>
              )}
              {current && !current.preview && (
                <button
                  className="k-button"
                  onClick={() => openNearby({ queue: true })}
                >
                  <Smartphone />
                  {t('listening.handoverShort')}
                </button>
              )}
              {bookmark && (
                <button className="k-button soft" onClick={action}>
                  <Play />
                  {t('manager.resume')} · {formatDuration(bookmark.position)}
                </button>
              )}
              <button
                className="k-button primary"
                onClick={
                  entry.kind === 'video'
                    ? () => startMedia(entry, usePlayerStore.getState().queue)
                    : onMiniPlayer
                }
              >
                <PictureInPicture2 />
                {t(
                  entry.kind === 'video'
                    ? 'workspace.video.return'
                    : 'workspace.mini'
                )}
              </button>
              {!entry.preview && (
                <button
                  className="k-button"
                  onClick={(event) => onMore(entry, event)}
                >
                  <Ellipsis />
                  {t('manager.more')}
                </button>
              )}
            </div>
          </section>
        ) : (
          <div className="k-empty">
            <ListMusic />
            {t('library.player.meta.noSelectionSubtitle')}
          </div>
        )}
        <section className="k-listening-queue">
          <header className="k-line">
            <QueueSummary items={upcoming} />
            <button className="k-button soft" onClick={onOpenQueue}>
              <ListMusic />
              {t('manager.playQueue')}
            </button>
          </header>
          <Upcoming items={upcoming} />
        </section>
      </div>
    </div>
  );
}
