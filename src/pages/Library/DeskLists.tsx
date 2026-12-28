import { useTranslation } from 'react-i18next';
import type { AllDetails } from '@/lib/curation';
import { useState } from 'react';
import { Play, ListPlus, Ellipsis, ListMusic } from 'lucide-react';
import { usePlaylistStore } from '@/store/playlistStore';
import type { LibraryEntry as Media } from '@/store/libraryStore';
import { canPlay } from '@/lib/hybrid';
import { ToolBody, TitleCard, useOperation } from './LibraryTools';
import type { DeskTools } from './deskActions';
import { durationLabel } from './deskActions';

export function SaveList({
  ids,
  suggestion,
  after,
  caption
}: {
  ids: string[];
  suggestion?: string;
  after?: (id: string) => void;
  caption?: string;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(suggestion || '');
  const { busy, error, run } = useOperation();
  return (
    <form
      className="k-wrap"
      onSubmit={(e) => {
        e.preventDefault();
        if (!name.trim() || !ids.length) return;
        void run(async () => {
          const receipt = await usePlaylistStore
            .getState()
            .edit({ action: 'collect', name: name.trim(), ids });
          setName('');
          after?.(receipt.id);
        }, t('desk.listSaved'));
      }}
    >
      <input
        required
        placeholder={t('downloads.playlistManager.placeholder')}
        aria-label={t('downloads.playlistManager.placeholder')}
        className="flex-1"
        value={name}
        onChange={(e) => setName(e.target.value)}
        maxLength={180}
      />
      <button
        className="k-button"
        disabled={busy || !name.trim() || !ids.length}
      >
        <ListPlus />
        {caption ?? t('library.item.menu.create')}
      </button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
export function DeskList({
  rows,
  tools,
  limit = 15,
  noSummary = false,
  start = 0,
  save = false,
  info,
  onPage
}: {
  onPage?: (offset: number) => void;
  rows: Media[];
  info?: AllDetails;
  tools: DeskTools;
  limit?: number;
  noSummary?: boolean;
  start?: number;
  save?: boolean;
}) {
  const { t } = useTranslation();
  const [page, setPage] = useState(start);
  const changePage = (next: number) => {
    setPage(next);
    onPage?.(next);
  };
  const offset = Math.min(
    page,
    Math.max(0, Math.floor((rows.length - 1) / limit) * limit)
  );
  return (
    <ToolBody>
      {!noSummary && (
        <div className="k-line">
          <strong>{durationLabel(rows, t)}</strong>
          <div className="k-wrap">
            <button
              className="k-button primary"
              onClick={() => tools.play(rows)}
              disabled={!rows.some(canPlay)}
            >
              <Play />
              {t('desk.playSelection')}
            </button>
            <button
              className="k-button"
              disabled={!rows.length}
              onClick={() => tools.manage(rows.map((e) => e.id))}
            >
              <ListMusic />
              {t('common.actions.manage')}
            </button>
          </div>
        </div>
      )}
      {save && (
        <SaveList ids={rows.map((e) => e.id)} caption={t('desk.staticCopy')} />
      )}
      <div className="tools-list desk-results">
        {!rows.length && <p className="k-muted">{t('desk.emptyTitles')}</p>}
        {rows.slice(offset, offset + limit).map((e, i) => (
          <div key={e.id} className="k-line">
            <button
              className="desk-title"
              onClick={() => tools.reveal(e.id)}
              title={t('desk.reveal')}
            >
              <TitleCard item={e}>
                {info && (
                  <p className="k-muted">
                    {[
                      info[e.id]?.album,
                      info[e.id]?.disc
                        ? t('desk.disc') + ' ' + info[e.id].disc
                        : '',
                      info[e.id]?.track
                        ? t('desk.track') + ' ' + info[e.id].track
                        : ''
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                )}
              </TitleCard>
            </button>
            <div className="k-wrap">
              <button
                className="k-icon"
                disabled={!canPlay(e)}
                onClick={() => tools.play(rows.slice(offset + i))}
                title={t('desk.playFrom')}
                aria-label={t('library.actions.play') + ' · ' + e.title}
              >
                <Play />
              </button>
              <button
                className="k-icon"
                onClick={() => tools.manage([e.id])}
                title={t('desk.manageOne')}
                aria-label={t('common.actions.manage') + ' · ' + e.title}
              >
                <Ellipsis />
              </button>
            </div>
          </div>
        ))}
      </div>
      {rows.length > limit && (
        <div className="k-line">
          <button
            className="k-button"
            disabled={!offset}
            onClick={() => changePage(Math.max(0, offset - limit))}
          >
            {t('playbackBar.previous')}
          </button>
          <span>
            {offset + 1}–{Math.min(rows.length, offset + limit)} / {rows.length}
          </span>
          <button
            className="k-button"
            disabled={offset + limit >= rows.length}
            onClick={() => changePage(offset + limit)}
          >
            {t('playbackBar.next')}
          </button>
        </div>
      )}
    </ToolBody>
  );
}
