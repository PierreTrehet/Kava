import {
  memo,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode
} from 'react';
import { usePlaylistNames } from '@/store/playlistStore';
import { ArtistIndex } from './ArtistIndex';
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso';
import { useTranslation } from 'react-i18next';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  Film,
  Heart,
  Pause,
  Smartphone,
  Play
} from 'lucide-react';
import { formatBytes, formatDuration } from '@/lib/mediaFormat';
import { cn } from '@/lib/cn';
import { MediaArtwork } from '@/components/media/MediaArtwork';
import { SourceLabel, sourceText } from '@/components/icons/SourceLabel';
import { SourceIcon } from '@/components/icons/SourceIcon';
import type { LibraryEntry } from '@/store/libraryStore';
import { deriveMediaLabels } from './mediaDisplay';
import { resolveSourceLabel, UNKNOWN_SOURCE_LABEL } from '@/lib/sourceLabels';

type Actions = {
  onItemContextMenu: (
    entry: LibraryEntry,
    event: MouseEvent<HTMLElement>
  ) => void;
  onPlay: (entry: LibraryEntry, resume?: boolean) => void;
  onPause: () => void;
};
type RowActions = Actions & {
  onItemClick: (
    entry: LibraryEntry,
    event: MouseEvent<HTMLElement>,
    additive?: boolean
  ) => void;
  onFavorite: (id: string, next: boolean) => Promise<void>;
};
type Props = RowActions & {
  artistIndex: boolean;
  anchor?: string;
  grid: boolean;
  compact: boolean;
  positions: Map<string, number>;
  favorites: Set<string>;
  items: LibraryEntry[];
  selectedIds: string[];
  selectableCount: number;
  primarySelectedId?: string | null;
  activeId?: string | null;
  reveal?: { id: string };
  onRevealed: () => void;
  inPlaylist: boolean;
  isPlaying: boolean;
  header: ReactNode;
  choosing: boolean;
  onSelectAll: () => void;
};

function sourceName(entry: LibraryEntry) {
  return entry.source === 'unknown' && entry.sourceLabel
    ? entry.sourceLabel
    : resolveSourceLabel(entry.source, entry.webpageUrl);
}

function Artwork({
  entry,
  progress = 0
}: {
  entry: LibraryEntry;
  progress?: number;
}) {
  return (
    <>
      <MediaArtwork
        title={entry.title}
        kind={entry.kind}
        mediaPath={entry.path}
        source={entry.artworkPath}
        phoneArtwork={entry.phoneStream?.artwork}
        revision={entry.sizeBytes}
      />
      {progress > 0 && (
        <span className="media-progress">
          <span style={{ width: Math.min(100, progress * 100) + '%' }} />
        </span>
      )}
    </>
  );
}

function PlayIcon({ playing }: { playing: boolean }) {
  const Icon = playing ? Pause : Play;
  return (
    <span className="media-play-icon">
      <Icon fill="currentColor" aria-hidden="true" />
    </span>
  );
}

function More({
  entry,
  onItemContextMenu
}: Pick<Actions, 'onItemContextMenu'> & { entry: LibraryEntry }) {
  const { t } = useTranslation();
  return (
    <button
      className="k-icon media-more"
      type="button"
      title={t('manager.more')}
      aria-label={t('manager.more')}
      aria-haspopup="menu"
      onClick={(event) => onItemContextMenu(entry, event)}
    >
      <Ellipsis />
    </button>
  );
}

export function ResumeShelf({
  entries,
  positions,
  playingId,
  onPlay,
  onPause,
  onItemContextMenu,
  showAll
}: Actions & {
  entries: LibraryEntry[];
  positions: Map<string, number>;
  playingId: string | null;
  showAll: () => void;
}) {
  const { t } = useTranslation();
  const row = useRef<HTMLDivElement>(null);
  function move(direction: 1 | -1) {
    const strip = row.current;
    const first = strip?.firstElementChild;
    if (!strip || !first) return;
    const css = getComputedStyle(strip);
    const sign = css.direction === 'rtl' ? -1 : 1;
    const max = strip.scrollWidth - strip.clientWidth;
    const position = Math.abs(strip.scrollLeft);
    const step =
      first.getBoundingClientRect().width + parseFloat(css.columnGap);
    const next =
      direction > 0 && position >= max - 1
        ? 0
        : direction < 0 && position < 1
          ? max
          : position + direction * step;
    strip.scrollTo({
      left: sign * next,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 'instant'
        : 'smooth'
    });
  }
  if (!entries.length) return null;
  return (
    <section className="resume-shelf">
      <div className="k-line shelf-heading">
        <h2 className="k-subtitle">{t('manager.continueWatching')}</h2>
        {entries.length > 3 && (
          <button className="k-button quiet" onClick={showAll}>
            {t('manager.showMore')} ({entries.length})
          </button>
        )}
        {entries.length > 1 && (
          <div
            className="shelf-arrows"
            role="group"
            aria-label={t('manager.continueWatching')}
          >
            <button
              type="button"
              className="k-icon"
              aria-label={t('playbackBar.previous')}
              onClick={() => move(-1)}
            >
              <ChevronLeft />
            </button>
            <button
              type="button"
              className="k-icon"
              aria-label={t('playbackBar.next')}
              onClick={() => move(1)}
            >
              <ChevronRight />
            </button>
          </div>
        )}
      </div>
      <div className="resume-items" ref={row}>
        {entries.slice(0, 3).map((entry) => {
          const source = sourceName(entry);
          const active = entry.id === playingId;
          const toggle = () => (active ? onPause() : onPlay(entry, true));
          return (
            <div
              key={entry.id}
              className="resume-entry"
              role="article"
              aria-label={entry.title}
              onContextMenu={(e) => onItemContextMenu(entry, e)}
            >
              <button
                type="button"
                onClick={toggle}
                aria-label={t(
                  active ? 'library.actions.pause' : 'manager.resume'
                )}
                className="resume-cover"
                title={entry.title}
              >
                <Artwork entry={entry} progress={positions.get(entry.id)} />
                <PlayIcon playing={active} />
                {entry.durationSec && (
                  <small className="media-duration" dir="ltr">
                    {formatDuration(entry.durationSec)}
                  </small>
                )}
              </button>
              <div className="k-line media-name">
                <button
                  className="truncate text-start"
                  type="button"
                  onClick={toggle}
                  title={entry.title}
                >
                  {entry.title}
                </button>
                <More entry={entry} onItemContextMenu={onItemContextMenu} />
              </div>
              <p className="resume-source">
                <span className="truncate" title={entry.uploader}>
                  {entry.uploader}
                </span>
                {source !== UNKNOWN_SOURCE_LABEL && (
                  <>
                    {entry.uploader && <span aria-hidden="true">·</span>}
                    <SourceLabel source={source} />
                  </>
                )}
              </p>
            </div>
          );
        })}
      </div>
    </section>
  );
}

const MediaRow = memo(function MediaRow({
  entry,
  memberships,
  grid,
  current,
  playing,
  highlighted,
  inPlaylist,
  primary,
  selected,
  progress,
  favorite,
  choosing,
  onItemClick,
  onItemContextMenu,
  onPlay,
  onPause,
  onFavorite
}: RowActions & {
  entry: LibraryEntry;
  memberships?: string;
  grid: boolean;
  current: boolean;
  playing: boolean;
  highlighted: boolean;
  inPlaylist: boolean;
  primary: boolean;
  selected: boolean;
  progress: number;
  favorite: boolean;
  choosing: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { title, subtitle } = deriveMediaLabels(entry);
  const source = sourceName(entry);
  const phone = entry.phoneStream;
  const format = phone
    ? phone.webStream
      ? t('desk.online')
      : phone.format.toUpperCase()
    : entry.missing
      ? entry.savedLink
        ? t('desk.linkMissing')
        : t('desk.toRelink')
      : !entry.path && entry.savedLink
        ? t('desk.online')
        : [
            entry.path.split('.').pop()?.toUpperCase(),
            entry.savedLink ? 'Hors ligne' : ''
          ]
            .filter(Boolean)
            .join(' · ');
  const duration = formatDuration(entry.durationSec);
  const toggle = () => (playing ? onPause() : onPlay(entry));
  const favoriteLabel = t(favorite ? 'manager.unfavorite' : 'manager.favorite');
  const cover = (
    <button
      className="media-cover"
      type="button"
      aria-label={
        grid && choosing
          ? t('manager.select') + ' · ' + title
          : t(playing ? 'library.actions.pause' : 'library.actions.play')
      }
      aria-pressed={grid && choosing ? selected : undefined}
      onClick={(event) => {
        event.stopPropagation();
        if (
          event.shiftKey ||
          event.ctrlKey ||
          event.metaKey ||
          (grid && choosing)
        )
          onItemClick(entry, event, true);
        else toggle();
      }}
    >
      <Artwork entry={entry} progress={progress} />
      <PlayIcon playing={playing} />
      {grid && entry.kind === 'video' && (
        <small className="media-duration" dir="ltr">
          <Film size={14} />
          {duration}
        </small>
      )}
    </button>
  );
  const choose = phone ? (
    !grid && (
      <Smartphone className="phone-source" aria-label={t('link.phoneOnly')} />
    )
  ) : (
    <button
      type="button"
      role="checkbox"
      aria-checked={selected}
      className="media-check"
      aria-label={t('manager.select') + ' · ' + title}
      onClick={(event) => {
        event.stopPropagation();
        onItemClick(entry, event, true);
      }}
    >
      {selected && <Check aria-hidden="true" />}
    </button>
  );
  const heart = phone ? (
    !grid && <span aria-hidden="true" />
  ) : (
    <button
      className="k-icon media-heart"
      type="button"
      title={favoriteLabel}
      aria-label={favoriteLabel}
      aria-pressed={favorite}
      onClick={(e) => {
        e.stopPropagation();
        void onFavorite(entry.id, !favorite);
      }}
    >
      <Heart fill={favorite ? 'currentColor' : 'none'} />
    </button>
  );
  const playback = current && inPlaylist && (
    <span className="playlist-playing">
      {t(playing ? 'manager.active' : 'playlistBrowser.paused')} ·{' '}
    </span>
  );
  const more = <More entry={entry} onItemContextMenu={onItemContextMenu} />;
  return (
    <div
      role="group"
      aria-label={title}
      data-media-id={entry.id}
      data-phone-stream={phone ? 'true' : undefined}
      aria-current={primary || undefined}
      data-selected={selected}
      data-current={current}
      data-highlighted={highlighted || undefined}
      data-playing={playing}
      tabIndex={0}
      className={cn(
        grid ? 'media-tile' : 'media-table-row',
        choosing && 'is-choosing'
      )}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === ' ') {
          event.preventDefault();
          event.currentTarget
            .querySelector<HTMLButtonElement>('.media-check')
            ?.click();
        } else if (event.key === 'Enter') {
          event.preventDefault();
          toggle();
        } else if (
          event.key === 'ContextMenu' ||
          (event.key === 'F10' && event.shiftKey)
        ) {
          event.preventDefault();
          event.currentTarget
            .querySelector<HTMLButtonElement>('.media-more')
            ?.click();
        }
      }}
      onContextMenu={(event) => onItemContextMenu(entry, event)}
      onDoubleClick={(event) => {
        if (!(event.target as HTMLElement).closest('button')) toggle();
      }}
      onClick={(event) => onItemClick(entry, event, choosing)}
    >
      {grid ? (
        <>
          <div className="tile-art">
            {cover}
            {choose}
            {heart}
          </div>
          <div className="media-name">
            <h3 title={title} className="truncate">
              {title}
            </h3>
            {more}
          </div>
          <p
            className="truncate media-by"
            title={[subtitle, sourceText(source, t), format, duration]
              .filter(Boolean)
              .join(' · ')}
          >
            {phone ? (
              <>
                <Smartphone className="phone-source" />{' '}
                {phone.webStream && format + ' · '}
                <bdi>{source}</bdi>
                {subtitle && ' · '}
              </>
            ) : (
              <SourceIcon source={source} className="me-1.5" />
            )}
            {playback}
            {subtitle || (!phone && sourceText(source, t))}
          </p>
        </>
      ) : (
        <>
          {choose}
          <div className="table-media">
            {cover}
            <div className="min-w-0">
              <h3 className="truncate" title={title}>
                {title}
              </h3>
              <p className="truncate media-by" title={subtitle}>
                {phone && (
                  <span className="phone-by">
                    {phone.webStream && format + ' · '}
                    <bdi>{source}</bdi>
                    {subtitle && ' · '}
                  </span>
                )}
                {playback}
                {subtitle}
              </p>
            </div>
          </div>
          <span className="media-length" dir="ltr">
            {duration}
          </span>
          <span className="media-format truncate" title={format}>
            {format}
          </span>
          <span
            className="media-source truncate"
            title={phone ? source : undefined}
          >
            {phone ? <bdi>{source}</bdi> : <SourceLabel source={source} />}
          </span>
          <div className="media-location truncate">
            {phone ? (
              <span title={t('link.streaming')}>{t('link.streaming')}</span>
            ) : (
              <>
                <span title={memberships || entry.playlistName}>
                  {memberships ||
                    entry.playlistName ||
                    t('workspace.noPlaylist')}
                </span>
                <small title={entry.folderPath || entry.folderName}>
                  {entry.folderName || t('library.filters.folder.none')}
                </small>
              </>
            )}
          </div>
          <span className="media-size truncate">
            {entry.sizeBytes
              ? formatBytes(entry.sizeBytes, i18n.language)
              : '—'}
          </span>
          {heart}
          {more}
        </>
      )}
    </div>
  );
});

// The resume shelf scrolls with the grid. A stable header keeps Virtuoso's
// measurements, keyboard focus and scroll offset through playback updates.
function GridHeader({ context }: { context?: ReactNode }) {
  return <>{context}</>;
}
const gridParts = { Header: GridHeader };

export function LibraryList({
  artistIndex,
  anchor,
  grid,
  compact,
  items,
  positions,
  favorites,
  selectedIds,
  selectableCount,
  activeId,
  reveal,
  onRevealed,
  inPlaylist,
  isPlaying,
  primarySelectedId,
  header,
  choosing,
  onSelectAll,
  ...actions
}: Props) {
  const { t } = useTranslation();
  const host = useRef<HTMLDivElement>(null);
  const scroller = useRef<VirtuosoHandle>(null);
  const [columns, setColumns] = useState(0);
  const memberships = usePlaylistNames();
  const selected = useMemo(() => new Set(selectedIds), [selectedIds]);
  const [start] = useState(() =>
    anchor
      ? Math.max(
          0,
          items.findIndex((item) => item.id === anchor)
        )
      : 0
  );
  const pendingIndex = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!host.current || !grid) return;
    const element = host.current;
    let previous = 0;
    const measure = () => {
      const width = element.clientWidth;
      if (!width) return;
      // Include the gap in the stride and keep covers legible on short screens.
      const stride = Math.min(
        width >= 1060 ? 166 : width >= 560 ? 154 : 138,
        window.innerHeight < 720 ? 144 : 166
      );
      const next = Math.max(1, Math.floor((width + 12) / stride));
      if (next === previous) return;
      const list = element.querySelector<HTMLElement>(
        '[data-virtuoso-scroller]'
      );
      if (previous && list && list.scrollTop > 4) {
        const top = element.getBoundingClientRect().top;
        const row = Array.from(
          element.querySelectorAll<HTMLElement>('[data-row-start]')
        ).find((el) => el.getBoundingClientRect().bottom > top + 3);
        if (row)
          pendingIndex.current = Math.floor(
            Number(row.dataset.rowStart) / next
          );
      }
      previous = next;
      setColumns(next);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, [grid]);
  useLayoutEffect(() => {
    if (pendingIndex.current !== null && columns) {
      const index = pendingIndex.current;
      pendingIndex.current = null;
      const frame = requestAnimationFrame(() =>
        scroller.current?.scrollToIndex({ index, align: 'start' })
      );
      return () => cancelAnimationFrame(frame);
    }
  }, [columns]);
  const [highlight, setHighlight] = useState<{ id: string }>();
  useLayoutEffect(() => {
    if (!reveal || (grid && !columns)) return;
    const index = items.findIndex((item) => item.id === reveal.id);
    if (index < 0) return;
    const frame = requestAnimationFrame(() => {
      scroller.current?.scrollToIndex({
        index: grid ? Math.floor(index / columns) : index,
        align: 'center'
      });
      setHighlight(reveal);
      onRevealed();
    });
    return () => cancelAnimationFrame(frame);
  }, [reveal, items, grid, columns, onRevealed]);
  useLayoutEffect(() => {
    if (!highlight) return;
    const timeout = window.setTimeout(() => setHighlight(undefined), 2400);
    return () => window.clearTimeout(timeout);
  }, [highlight]);
  const row = (entry: LibraryEntry) => (
    <MediaRow
      key={entry.id}
      {...actions}
      entry={entry}
      memberships={memberships.get(entry.id)}
      grid={grid}
      choosing={choosing && !entry.phoneStream}
      current={entry.id === activeId}
      highlighted={entry.id === highlight?.id}
      inPlaylist={inPlaylist}
      playing={entry.id === activeId && isPlaying}
      primary={entry.id === primarySelectedId}
      selected={selected.has(entry.id)}
      progress={positions.get(entry.id) ?? 0}
      favorite={favorites.has(entry.id)}
    />
  );
  const indexRail = artistIndex && (
    <ArtistIndex
      items={items}
      onJump={(index) =>
        scroller.current?.scrollToIndex({
          index: grid ? Math.floor(index / Math.max(1, columns)) : index,
          align: 'start'
        })
      }
    />
  );
  const all = selected.size === selectableCount;
  const list = grid ? (
    <div className="library-grid h-full min-h-0" ref={host}>
      {columns > 0 && (
        <Virtuoso
          ref={scroller}
          style={{ height: '100%' }}
          context={header}
          components={gridParts}
          totalCount={Math.ceil(items.length / columns)}
          initialTopMostItemIndex={
            start ? Math.floor(start / columns) : undefined
          }
          computeItemKey={(index) =>
            columns + '-' + (items[index * columns]?.id ?? index)
          }
          increaseViewportBy={{ top: 180, bottom: 360 }}
          overscan={110}
          itemContent={(index) => {
            const first = index * columns;
            return (
              <div
                className="library-grid-row"
                data-row-start={first}
                style={{
                  gridTemplateColumns: 'repeat(' + columns + ',minmax(0,1fr))'
                }}
              >
                {items.slice(first, first + columns).map(row)}
              </div>
            );
          }}
        />
      )}
    </div>
  ) : (
    <div className={cn('media-table', compact && 'is-dense')}>
      {header}
      <div className="media-table-row media-table-head">
        {selectableCount ? (
          <button
            type="button"
            className="media-check"
            role="checkbox"
            aria-label={t('common.actions.selectAll')}
            aria-checked={all || (selected.size > 0 ? 'mixed' : false)}
            onClick={onSelectAll}
          >
            {all && <Check aria-hidden="true" />}
          </button>
        ) : (
          <span aria-hidden="true" />
        )}
        <span>{t('manager.media')}</span>
        <span>{t('manager.length')}</span>
        <span className="media-format">
          {t('library.filters.formatPlaceholder')}
        </span>
        <span className="media-source">{t('manager.source')}</span>
        <span className="media-location">
          {t('library.page.labels.playlist')} /{' '}
          {t('library.page.labels.folder')}
        </span>
        <span className="media-size">{t('manager.size')}</span>
      </div>
      <Virtuoso
        ref={scroller}
        className="min-h-0 flex-1"
        data={items}
        initialTopMostItemIndex={start}
        computeItemKey={(_, entry) => entry.id}
        increaseViewportBy={{ top: 180, bottom: 340 }}
        overscan={110}
        itemContent={(_, entry) => row(entry)}
      />
    </div>
  );
  return (
    <>
      {list}
      {indexRail}
    </>
  );
}
