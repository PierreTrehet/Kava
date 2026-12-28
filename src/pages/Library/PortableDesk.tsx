import { useLinkLabels } from '@/components/nearby/labels';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Channel } from '@tauri-apps/api/core';
import {
  ArchiveRestore,
  CheckCircle2,
  FileArchive,
  Files,
  FolderOpen,
  HardDrive,
  ListMusic,
  LoaderCircle,
  Search,
  ShieldCheck,
  Square,
  X
} from 'lucide-react';
import { toast } from 'sonner';
import { invokeCommand } from '@/lib/invokeCommand';
import { searchText } from '@/lib/mediaFormat';
import { refreshLibrary } from '@/lib/onlineMedia';
import { useDesk } from '@/store/deskStore';
import { ToolTabs, useOperation } from './LibraryTools';
import type { DeskTools } from './deskActions';
import {
  type ArchiveReview,
  type ArchiveFormat,
  type ArchiveStatus,
  canPublishArchive,
  portableCounts,
  portableMode,
  partSizes,
  listPage,
  selectedLists
} from './portable';
import './portable.css';

type Step = { label: string; done: number; total: number };
type Receipt = { created: number; files: number; linked: number };
type SearchPage = { total: number; start: number };

const directions = ['export', 'import'] as const;
const formats = ['zip', 'folder', 'parts'] as const;
const limit = 36;

function Pager({
  page,
  move
}: {
  page: SearchPage;
  move: (offset: number) => void;
}) {
  const { t, number } = useLinkLabels();
  if (page.total <= limit) return null;
  return (
    <div className="k-line">
      <button
        type="button"
        className="k-button"
        disabled={!page.start}
        onClick={() => move(page.start - limit)}
      >
        {t('link.previous')}
      </button>
      <span>
        <bdi dir="ltr">
          {number(page.start + 1)}–
          {number(Math.min(page.start + limit, page.total))} /{' '}
          {number(page.total)}
        </bdi>
      </span>
      <button
        type="button"
        className="k-button"
        disabled={page.start + limit >= page.total}
        onClick={() => move(page.start + limit)}
      >
        {t('link.next')}
      </button>
    </div>
  );
}

function Choose({
  tools,
  selected,
  change
}: {
  tools: DeskTools;
  selected: string[];
  change: (next: string[]) => void;
}) {
  const { t, number, playlists, titles } = useLinkLabels();
  const [query, search] = useState('');
  const [offset, move] = useState(0);
  const matches = useMemo(() => {
    const term = searchText(query);
    return term
      ? tools.lists.filter((row) => searchText(row.name).includes(term))
      : tools.lists;
  }, [query, tools.lists]);
  const page = listPage(matches, '', offset, limit);
  const ids = new Set(selected);
  if (!tools.lists.length)
    return <p className="k-muted">{t('link.startArchive')}</p>;
  return (
    <>
      <div className="k-line">
        <strong role="status" aria-live="polite" aria-atomic="true">
          <ListMusic size={17} aria-hidden />{' '}
          {t('link.chosenLists', {
            selected: playlists(ids.size),
            total: number(tools.lists.length)
          })}
        </strong>
        <div className="k-wrap">
          <button
            type="button"
            className="k-button"
            disabled={!matches.length}
            onClick={() =>
              change([
                ...new Set([...selected, ...matches.map((row) => row.id)])
              ])
            }
          >
            {query ? t('link.addResults') : t('link.selectAll')}
          </button>
          <button
            type="button"
            className="k-button"
            disabled={!ids.size}
            onClick={() => change([])}
          >
            {t('link.clearSelection')}
          </button>
        </div>
      </div>
      {tools.lists.length > 6 && (
        <input
          type="search"
          aria-label={t('link.findToExport')}
          placeholder={t('link.searchPlaylist')}
          value={query}
          onChange={(event) => {
            search(event.target.value);
            move(0);
          }}
        />
      )}
      <div
        className="tools-list portable-options"
        aria-label={t('link.listsToExport')}
      >
        {page.items.map((list) => (
          <label key={list.id}>
            <input
              type="checkbox"
              checked={ids.has(list.id)}
              onChange={(event) =>
                change(
                  event.target.checked
                    ? [...selected, list.id]
                    : selected.filter((id) => id !== list.id)
                )
              }
            />
            <span dir="auto">{list.name}</span>
            <small>{titles(list.itemIds.length)}</small>
          </label>
        ))}
        {!page.total && <p className="k-muted">{t('link.noListResult')}</p>}
      </div>
      <Pager page={page} move={move} />
      {selected.length > 5000 && (
        <p className="tools-error">{t('link.limitLists')}</p>
      )}
    </>
  );
}

function PartsSummary({
  parts
}: {
  parts: NonNullable<ArchiveReview['parts']>;
}) {
  const { t, number, bytes } = useLinkLabels();
  const { full, last, count } = partSizes(parts);
  const size = (value: number) =>
    value === 2 ** 30 ? t('link.partGib') : bytes(value);
  return (
    <div
      className="portable-parts"
      role="group"
      aria-label={t('link.splitZip')}
    >
      <strong>
        <Files size={16} aria-hidden /> {t('link.partsCount')} · {number(count)}
      </strong>
      <span>
        <bdi dir="ltr">
          {count === 1 ? (
            size(last)
          ) : last === parts.size ? (
            <>
              {number(count)} × {size(last)}
            </>
          ) : (
            <>
              {number(full)} × {size(parts.size)} + {size(last)}
            </>
          )}
        </bdi>
      </span>
      <span className="k-muted">
        {count === 1 ? (
          <bdi dir="ltr">kava.parts.json + kava.zip.0001</bdi>
        ) : (
          t('link.partsTogether')
        )}
      </span>
    </div>
  );
}

function Preview({
  plan,
  exporting,
  folder,
  back,
  accept,
  blocked
}: {
  plan: ArchiveReview;
  exporting: boolean;
  folder: boolean;
  back: () => void;
  accept: () => void;
  blocked: boolean;
}) {
  const { t, number, playlists, titles, files, bytes } = useLinkLabels();
  const [filter, setFilter] = useState<ArchiveStatus | 'all'>('all');
  const [query, search] = useState('');
  const [offset, move] = useState(0);
  const labels: Record<ArchiveStatus, string> = {
    ready: exporting ? t('link.toExport') : t('link.toImport'),
    present: t('link.onPc'),
    missing: t('link.missingFiles'),
    unsupported: t('link.unsupportedFiles')
  };
  const counts = useMemo(() => portableCounts(plan.entries), [plan]);
  const selected = useMemo(
    () =>
      filter === 'all'
        ? plan.entries
        : plan.entries.filter((item) => item.status === filter),
    [plan, filter]
  );
  const page = useMemo(
    () => listPage(selected, query, offset, limit),
    [selected, query, offset]
  );
  const enough = plan.volumes.every(
    (volume) => volume.available !== null && volume.available >= volume.required
  );
  const usable = canPublishArchive(plan, exporting, counts);
  return (
    <>
      <div className="k-line">
        <h4 className="k-wrap">
          <ShieldCheck size={18} /> <bdi>{plan.name}</bdi>
        </h4>
        <button type="button" className="k-button" onClick={back}>
          <X />
          {t('link.closePreview')}
        </button>
      </div>
      <p className="portable-volume">
        {files(counts.ready)} ·{' '}
        {t('link.toCopy', { size: bytes(counts.bytes) })}
      </p>
      {plan.parts && <PartsSummary parts={plan.parts} />}
      <details>
        <summary>
          {t(folder && !plan.parts ? 'link.inFolder' : 'link.inArchive', {
            lists: playlists(plan.groups.length)
          })}
        </summary>
        <div className="tools-list">
          {plan.groups.map((item, index) => (
            <div className="k-line" key={index}>
              <span dir="auto">{item.name}</span>
              <small>{titles(item.count)}</small>
            </div>
          ))}
        </div>
      </details>
      <div className="k-wrap" role="group" aria-label={t('link.filterFiles')}>
        <button
          className="k-choice"
          type="button"
          aria-pressed={filter === 'all'}
          onClick={() => {
            setFilter('all');
            move(0);
          }}
        >
          {t('link.all')} · {number(plan.entries.length)}
        </button>
        {(Object.keys(labels) as ArchiveStatus[]).map(
          (item) =>
            counts[item] > 0 && (
              <button
                key={item}
                type="button"
                className="k-choice"
                aria-pressed={filter === item}
                onClick={() => {
                  setFilter(item);
                  move(0);
                }}
              >
                {labels[item]} · {number(counts[item])}
              </button>
            )
        )}
      </div>
      {plan.entries.length > 8 && (
        <input
          type="search"
          value={query}
          placeholder={t('link.findTrack')}
          aria-label={t('link.findPreview')}
          onChange={(e) => {
            move(0);
            search(e.target.value);
          }}
        />
      )}
      {plan.entries.length > 0 && (
        <div className="tools-list portable-review">
          {page.items.map((item, index) => (
            <div className="k-line" key={index}>
              <span>
                <bdi>{item.title}</bdi>
                <small className="block k-muted">
                  {[
                    item.kind === 'audio'
                      ? t('link.audio')
                      : item.kind === 'video'
                        ? t('link.video')
                        : null,
                    item.bytes ? bytes(item.bytes) : null
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </span>
              <small data-state={item.status}>
                {item.status === 'missing'
                  ? t('link.missingFile')
                  : item.status === 'unsupported'
                    ? t('link.unsupportedFile')
                    : labels[item.status]}
              </small>
            </div>
          ))}
          {page.total === 0 && (
            <p className="k-muted">{t('link.noMatchingTitle')}</p>
          )}
        </div>
      )}
      <Pager page={page} move={move} />
      {counts.missing + counts.unsupported > 0 && (
        <p className="tools-error">
          {t('link.skipFiles')}
          {!exporting && ' ' + t('link.skipEmpty')}
        </p>
      )}
      {!exporting && <p>{t('link.reuse')}</p>}
      {plan.volumes.map((volume) => (
        <p
          key={volume.name}
          className={
            volume.available === null || volume.available < volume.required
              ? 'tools-error'
              : 'k-muted'
          }
        >
          <HardDrive size={15} /> <bdi>{volume.name}</bdi> ·{' '}
          {t('link.needed', { size: bytes(volume.required) })} ·{' '}
          {volume.available === null
            ? t('link.spaceUnknown')
            : t('link.spaceFree', { size: bytes(volume.available) })}
        </p>
      ))}
      {!enough && <p role="alert">{t('link.spaceCheck')}</p>}
      <div className="k-wrap portable-actions">
        <button type="button" className="k-button" onClick={back}>
          {t('link.back')}
        </button>
        <button
          type="button"
          className="k-button primary"
          disabled={!enough || !usable || blocked}
          onClick={accept}
        >
          {exporting ? (
            plan.parts ? (
              <Files />
            ) : folder ? (
              <FolderOpen />
            ) : (
              <FileArchive />
            )
          ) : (
            <ArchiveRestore />
          )}
          {exporting
            ? plan.parts
              ? t('link.createParts')
              : folder
                ? t('link.createFolder')
                : t('link.createZip')
            : t('link.importLibrary')}
        </button>
      </div>
    </>
  );
}

export function PortableDesk({ tools }: { tools: DeskTools }) {
  const { t, number, playlists, files, problem } = useLinkLabels();
  const [tab, chooseTab] = useState<(typeof directions)[number]>('export');
  const [format, chooseFormat] = useState<ArchiveFormat>('zip');
  const [checked, change] = useState<string[]>(() =>
    tools.request.id ? [tools.request.id] : []
  );
  const [plan, setPlan] = useState<ArchiveReview>();
  const [progress, show] = useState<Step>();
  const [result, finish] = useState('');
  const [stopping, setStopping] = useState(false);
  const id = useRef('');
  const { busy, error, run, clearError } = useOperation();
  const discreet = useDesk((state) => state.discreet);
  const exporting = tab === 'export';
  const folder = format !== 'zip';
  const selected = selectedLists(checked, tools.lists);
  const blocked = exporting && discreet;

  const stop = (key: string) =>
    void invokeCommand('portable_cancel', { id: key }).catch(() => undefined);
  useEffect(
    () => () => {
      if (id.current) stop(id.current);
    },
    []
  );
  const reset = () => {
    if (id.current) stop(id.current);
    id.current = '';
    clearError();
    finish('');
    show(undefined);
    setPlan(undefined);
    setStopping(false);
  };
  function channel(key: string) {
    const messages = new Channel<Step>();
    messages.onmessage = (step) => {
      if (id.current === key) show(step);
    };
    return messages;
  }
  const prepare = () =>
    void run(async () => {
      reset();
      const key = crypto.randomUUID();
      id.current = key;
      const mode = portableMode(tab, format);
      try {
        const review = await invokeCommand<ArchiveReview | null>(
          'portable_prepare',
          {
            id: key,
            request: exporting ? { mode, ids: selected } : { mode },
            labels: {
              title: t(
                exporting
                  ? folder
                    ? 'link.folderDialog'
                    : 'link.exportDialog'
                  : folder
                    ? 'link.manifestDialog'
                    : 'link.importDialog'
              ),
              filter: t('link.archiveFilter')
            },
            progress: channel(key)
          }
        );
        if (review) setPlan(review);
        else id.current = '';
      } catch (e) {
        id.current = '';
        throw e;
      } finally {
        show(undefined);
        setStopping(false);
      }
    });
  const apply = () =>
    void run(async () => {
      if (blocked || !plan || !id.current) return;
      const key = id.current;
      try {
        const receipt = await invokeCommand<Receipt>('portable_apply', {
          id: key,
          progress: channel(key)
        });
        if (!exporting) {
          await refreshLibrary().catch(() =>
            toast.info(t('link.importRefresh'))
          );
        }
        const message = exporting
          ? [
              plan.name,
              t('link.copyDone'),
              ...(plan.parts
                ? [
                    t('link.partsCount') +
                      ' · ' +
                      number(partSizes(plan.parts).count)
                  ]
                : []),
              playlists(receipt.created),
              files(receipt.files)
            ].join(' · ')
          : receipt.created || receipt.files || receipt.linked
            ? [
                t('link.importDone'),
                files(receipt.files),
                playlists(receipt.created),
                t('link.addedCount', { amount: number(receipt.linked) })
              ].join(' · ')
            : t('link.alreadyDone');
        finish(message);
        toast.success(exporting ? t('link.copyDone') : t('link.importDone'));
      } finally {
        id.current = '';
        setPlan(undefined);
        show(undefined);
        setStopping(false);
      }
    });

  return (
    <section
      className="tools-box portable-desk"
      aria-label={t('link.archiveName')}
    >
      <fieldset disabled={busy} className="tools-body">
        {plan ? (
          <Preview
            plan={plan}
            exporting={exporting}
            folder={folder}
            back={reset}
            accept={apply}
            blocked={blocked}
          />
        ) : (
          <>
            <div className="k-line portable-switches">
              <ToolTabs
                options={directions}
                label={(id) =>
                  t(id === 'import' ? 'link.import' : 'link.export')
                }
                active={tab}
                onChange={(next) => {
                  reset();
                  if (next === 'import' && format === 'parts')
                    chooseFormat('folder');
                  chooseTab(next);
                }}
              />
              <div
                className="k-wrap"
                role="group"
                aria-label={t('link.format')}
              >
                {formats
                  .filter((kind) => exporting || kind !== 'parts')
                  .map((kind) => (
                    <button
                      key={kind}
                      type="button"
                      className="k-button"
                      aria-pressed={format === kind}
                      onClick={() => {
                        reset();
                        chooseFormat(kind);
                      }}
                    >
                      {kind === 'parts' ? (
                        <Files />
                      ) : kind === 'folder' ? (
                        <FolderOpen />
                      ) : (
                        <FileArchive />
                      )}
                      {t(
                        kind === 'parts'
                          ? 'link.splitZip'
                          : kind === 'folder'
                            ? 'link.folder'
                            : 'link.zip'
                      )}
                    </button>
                  ))}
              </div>
            </div>
            <p>
              {exporting
                ? format === 'parts'
                  ? t('link.exportPartsHint')
                  : folder
                    ? t('link.exportFolderHint')
                    : t('link.exportZipHint')
                : folder
                  ? t('link.importFolderHint')
                  : t('link.importZipHint')}
            </p>
            {exporting && (
              <>
                <Choose
                  tools={tools}
                  selected={selected}
                  change={(next) => {
                    change(next);
                    finish('');
                  }}
                />
                <p className="k-muted">{t('link.copyRights')}</p>
              </>
            )}
            <div className="k-wrap portable-actions">
              <button
                type="button"
                className="k-button primary"
                disabled={
                  blocked ||
                  (exporting && (!selected.length || selected.length > 5000))
                }
                onClick={prepare}
              >
                {exporting ? <Search /> : <FolderOpen />}
                {exporting
                  ? t('link.chooseDestination')
                  : folder
                    ? t('link.chooseFolder')
                    : t('link.chooseZip')}
              </button>
            </div>
          </>
        )}
        {blocked && <p>{t('link.discreet')}</p>}
        {error && (
          <p role="alert" className="tools-error">
            {problem(error, 'link.archiveError')}
          </p>
        )}
      </fieldset>
      {busy && (
        <div className="portable-progress">
          <p>
            <LoaderCircle size={15} className="animate-spin" aria-hidden />{' '}
            <span role="status">
              {stopping
                ? t('link.stopping')
                : progress
                  ? problem(progress.label, 'link.preparing')
                  : t('link.preparing')}
            </span>
            {progress && !stopping && (
              <>
                {' '}
                ·{' '}
                <bdi dir="ltr">
                  {number(progress.done)} / {number(progress.total)}
                </bdi>
              </>
            )}
          </p>
          {progress && (
            <progress
              aria-label={t('link.progress')}
              value={progress.done}
              max={progress.total}
            />
          )}
          <button
            type="button"
            className="k-button"
            disabled={stopping}
            onClick={() => {
              setStopping(true);
              stop(id.current);
            }}
          >
            <Square />
            {t('link.stop')}
          </button>
        </div>
      )}
      {result && (
        <p role="status" className="k-wrap">
          <CheckCircle2 size={18} />
          {result}
        </p>
      )}
    </section>
  );
}
