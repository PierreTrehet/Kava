import { DeliveryOptions, folderFor, type Delivery } from './DeliveryOptions';
import { ExpertDelivery, existingCopy } from './ExpertDelivery';
import {
  associate,
  CollectionOptions,
  useCollection
} from './CollectionOptions';
import { blockedEntry, collectionSources } from '@/lib/collections';
import {
  messageOf,
  findCopy,
  storeLink,
  type Link as SavedSource,
  checkSpace,
  cost
} from '@/lib/onlineMedia';
import { stablePage } from '@/lib/hybrid';
import {
  instagramLink,
  InstagramAccount,
  StoryScope
} from '@/components/InstagramAccount';
import { Select } from '@/components/ui/Select';
import { useQueueStore, type BatchAction } from '@/store/queueStore';
import { isTauriApp } from '@/lib/tauri';
import { useShallow } from 'zustand/react/shallow';

import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import {
  CircleCheck,
  ChevronRight,
  Globe2,
  ListMusic,
  ListPlus,
  Pause,
  Play,
  RotateCw,
  Search,
  X
} from 'lucide-react';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { PasteBar } from './PasteBar';
import { Subscriptions } from './Subscriptions';
import { TransferPlanner } from './TransferPlanner';
import { rememberQuality } from '@/lib/transferReport';
import {
  retryChoice,
  retryIntent,
  restoreRetry,
  type RetryIntent
} from '@/lib/intakeRetry';
import { QueueList, matchesFilter, type QueueFilter } from './QueueList';
import { enqueueDownloadRequest, useDownloadsState } from './state';
import type {
  QueueItem,
  AnalyzeMeta,
  AnalysisStatus,
  PlaylistEntrySummary,
  DownloadPlan,
  StandardChoice
} from './types';
import { playlistPlan } from './playlistPlan';
import {
  adaptivePlan,
  hasUnconfirmedAudio,
  streamSelection
} from './videoPlan';
import './downloads.css';
import { analyzeMedia } from './ipc';
import type { MediaFormat } from '@/lib/ipc';
import { describeFormat } from '@/features/analysis/format-utils';
import {
  useDownloadPaths,
  usePreferencesStore,
  type DownloadQuality
} from '@/store/preferencesStore';
import {
  createLibraryFolder,
  fetchLibraryFolders,
  previousSelection,
  setDownloadFolder,
  type LibraryFolder
} from '@/lib/ipc';
import { usePlaylistStore } from '@/store/playlistStore';
import { useFolderStore } from '@/store/folderStore';
import { useLibraryStore } from '@/store/libraryStore';
import type { TFunction } from 'i18next';

import { linkKey } from './links';
import { searchText } from '@/lib/mediaFormat';

const DetailPane = lazy(() => import('./DetailPane'));
const StandardDialog = lazy(() => import('./StandardDialog'));
const ExpertDialog = lazy(() => import('./ExpertDialog'));
const PlaylistDialog = lazy(() => import('./PlaylistDialog'));
const BatchDialog = lazy(() => import('./BatchDialog'));
const PlatformSignal = lazy(() =>
  import('@/components/library/PlatformSignal').then((m) => ({
    default: m.PlatformSignal
  }))
);
const PlatformSupportModal = lazy(() =>
  import('@/components/library/PlatformSupportModal').then((m) => ({
    default: m.PlatformSupportModal
  }))
);
const PlaylistAssociationDialog = lazy(() =>
  import('@/components/associations/PlaylistAssociationDialog').then((m) => ({
    default: m.PlaylistAssociationDialog
  }))
);
const FolderAssociationDialog = lazy(() =>
  import('@/components/associations/FolderAssociationDialog').then((m) => ({
    default: m.FolderAssociationDialog
  }))
);

type DownloadsPageProps = {
  onOpenTools: () => void;
  active: boolean;
  onOpenSettings: () => void;
};
// Unchanged rows retain object identity between progress events.
const queueText = new WeakMap<QueueItem, string>();
function searchQueueItem(item: QueueItem) {
  const cached = queueText.get(item);
  if (cached !== undefined) return cached;
  const text = searchText(
    [
      item.meta?.title,
      item.meta?.uploader,
      item.sourceLabel,
      item.format,
      item.url,
      item.folderName,
      item.playlistName
    ].join(' ')
  );
  queueText.set(item, text);
  return text;
}

const resolveContainer = (format: MediaFormat): string | undefined => {
  const ext = format.displayExt ?? format.containerExt;
  if (!ext) {
    return undefined;
  }
  const lower = ext.toLowerCase();
  if (lower === 'mp4' || lower === 'webm' || lower === 'mkv') {
    return lower;
  }
  if (lower === 'm4a') {
    return 'mp4';
  }
  return undefined;
};

const pickByQuality = <T,>(
  items: T[],
  quality: 'low' | 'medium' | 'high'
): T | undefined => {
  if (!items.length) {
    return undefined;
  }
  if (items.length === 1) {
    return items[0];
  }
  switch (quality) {
    case 'low':
      return items[items.length - 1];
    case 'medium': {
      const index = Math.min(
        items.length - 1,
        Math.max(0, Math.floor(items.length / 2))
      );
      return items[index];
    }
    default:
      return items[0];
  }
};

const getPlaylistEntryKey = (
  entry: PlaylistEntrySummary,
  fallbackIndex: number
) => {
  const base = entry.videoId || entry.url || 'entry';
  const suffix = entry.index ?? fallbackIndex;
  return `${base}#${suffix}`;
};

const QUALITY_BADGE_TOKEN_KEYS: Record<'low' | 'medium' | 'high', string> = {
  low: 'downloads.standard.qualityToken.low',
  medium: 'downloads.standard.qualityToken.medium',
  high: 'downloads.standard.qualityToken.high'
};

const getFormatExtension = (format: MediaFormat) =>
  (format.displayExt ?? format.containerExt ?? '').toLowerCase();

const createMp3ConversionPlan = (
  source: MediaFormat | null,
  t: TFunction
): DownloadPlan => {
  const reference = source
    ? describeFormat(source) || source.formatId
    : t('downloads.standard.bestAudioFallback');
  return {
    format: {
      formatId: `mp3-convert-${source?.formatId ?? 'fallback'}`,
      kind: 'audio',
      isDrm: false,
      displayExt: 'mp3',
      containerExt: 'mp3',
      audioCodec: 'mp3',
      abr: source?.abr ?? source?.tbr,
      tbr: source?.tbr,
      filesize: source?.filesize,
      filesizeApprox: source?.filesizeApprox,
      formatNote: t('downloads.standard.mp3ConversionNote', { reference })
    },
    formatSelector: source?.formatId ?? 'bestaudio/best',
    audioOutputFormat: 'mp3',
    isConversion: true
  };
};

export function DownloadsPage({
  active,
  onOpenTools,
  onOpenSettings
}: DownloadsPageProps) {
  const { t } = useTranslation();
  const preferredFormat = usePreferencesStore((state) => state.audioDefault);
  const downloadQuality = usePreferencesStore((state) => state.downloadQuality);
  const qualityTokens = useMemo(
    () => ({
      low: t(QUALITY_BADGE_TOKEN_KEYS.low),
      medium: t(QUALITY_BADGE_TOKEN_KEYS.medium),
      high: t(QUALITY_BADGE_TOKEN_KEYS.high)
    }),
    [t]
  );
  const qualityKey: DownloadQuality =
    downloadQuality === 'low' ||
    downloadQuality === 'medium' ||
    downloadQuality === 'high'
      ? downloadQuality
      : 'high';
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [draftUrl, setDraft] = useState('');
  const [requestedRetry, setRequestedRetry] = useState<RetryIntent>();
  const [allStories, setAllStories] = useState(false);
  const setDraftUrl = useCallback((value: string) => {
    setRequestedRetry(undefined);
    setAllStories(false);
    setDraft(value);
  }, []);
  const instagram = instagramLink(draftUrl);
  const effectiveUrl =
    (allStories
      ? instagram?.collection
      : (instagram?.single ?? instagram?.collection)) ?? draftUrl.trim();
  const [downloadMode, setDownloadMode] = useState<'standard' | 'expert'>(
    'standard'
  );
  const [selectedStandardChoice, setSelectedStandardChoice] = useState<
    string | null
  >(null);
  const [expertSelection, setExpertSelection] = useState<
    Record<string, boolean>
  >({});
  const [showFormatModal, setShowFormatModal] = useState(false);
  const [showPlaylistModal, setShowPlaylistModal] = useState(false);
  const [playlistSelection, setPlaylistSelection] = useState<
    Record<string, boolean>
  >({});
  const [playlistTarget, setPlaylistTarget] = useState<'audio' | 'video'>(
    'audio'
  );
  const [playlistQuality, setPlaylistQuality] =
    useState<DownloadQuality>(qualityKey);
  const [analysisStatus, setAnalysisStatus] = useState<AnalysisStatus>('idle');
  const [analysisMeta, setAnalysisMeta] = useState<AnalyzeMeta | null>(null);
  const [delivery, setDelivery] = useState<Delivery>({});
  const [receipt, setReceipt] = useState<{
    id: string;
    jobIds: string[];
  } | null>(null);
  const retry =
    requestedRetry?.url === effectiveUrl ? requestedRetry : undefined;
  useEffect(() => {
    setDelivery(
      retry ? { folderId: retry.folderId, playlistId: retry.playlistId } : {}
    );
  }, [effectiveUrl, retry]);

  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [analysisRefreshToken, setAnalysisRefreshToken] = useState(0);
  const [query, setQuery] = useState('');
  const queueSearch = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const focus = (event: KeyboardEvent) => {
      const input = queueSearch.current;
      if (
        input?.offsetParent &&
        !input.closest('[inert]') &&
        !document.querySelector('[role="dialog"]') &&
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === 'f'
      ) {
        event.preventDefault();
        input.focus();
        input.select();
      }
    };
    window.addEventListener('keydown', focus);
    return () => window.removeEventListener('keydown', focus);
  }, []);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [queueFilter, setQueueFilter] = useState<QueueFilter>('all');
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [detailsId, setDetailsId] = useState<string | null>(null);
  useEffect(() => {
    const onLot = (event: Event) => {
      const lot = (event as CustomEvent<{ id: string; jobIds: string[] }>)
        .detail;
      if (!Array.isArray(lot?.jobIds)) return;
      setReceipt(lot);
      setQuery('');
      setQueueFilter('all');
      setFocusedId(lot.jobIds[0] ?? null);
    };
    const onRetry = (event: Event) => {
      const item = (event as CustomEvent<QueueItem>).detail;
      if (!item?.url) return;
      const request = retryIntent(item);
      setDraftUrl(request.url);
      setRequestedRetry(request);
      setSelectedStandardChoice(null);
      setExpertSelection({});
      setAnalysisRefreshToken((n) => n + 1);
      setDownloadMode('standard');
      setDetailsId(null);
      setReceipt(null);
    };
    const onSelection = (event: Event) => {
      const { id, url } = (event as CustomEvent<{ id?: string; url?: string }>)
        .detail;
      setReceipt(null);
      setDetailsId(id || null);
      if (id) {
        setQuery('');
        setQueueFilter('all');
        setFocusedId(id);
      }
      if (url) {
        setDelivery({});
        setDownloadMode('standard');
        setDraftUrl(url);
        setAnalysisRefreshToken((n) => n + 1);
      }
    };
    window.addEventListener('kava:selection', onSelection);
    window.addEventListener('kava:receipt', onLot);
    window.addEventListener('kava:retry', onRetry);
    return () => {
      window.removeEventListener('kava:selection', onSelection);
      window.removeEventListener('kava:receipt', onLot);
      window.removeEventListener('kava:retry', onRetry);
    };
  }, [setDraftUrl]);
  const [batch, setBatch] = useState<string | null>(null);
  const [showSupportModal, setShowSupportModal] = useState(false);
  const [audioChoices, setAudioChoices] = useState<Record<string, string>>({});
  const playlists = usePlaylistStore((s) => s.playlists);
  const hydratePlaylists = usePlaylistStore((s) => s.hydrate);
  const editPlaylist = usePlaylistStore((s) => s.edit);
  const assignPlaylist = usePlaylistStore((s) => s.assign);
  const {
    folders,
    setAll: setFolders,
    upsert: upsertFolder
  } = useFolderStore(
    useShallow((state) => ({
      folders: state.folders,
      setAll: state.setAll,
      upsert: state.upsert
    }))
  );
  const refreshLibrarySnapshot = useLibraryStore(
    (state) => state.refreshSnapshot
  );
  const [playlistDialogItem, setPlaylistDialogItem] =
    useState<QueueItem | null>(null);
  const [folderDialogItem, setFolderDialogItem] = useState<QueueItem | null>(
    null
  );
  const defaultPaths = useDownloadPaths();
  const { timelineItems, queueItems, activeItems, loading, error, actions } =
    useDownloadsState('createdAt');
  const lastEnqueuedRef = useRef<{
    id: string;
    url: string;
    format: string;
  } | null>(null);
  const isStandardMode = downloadMode === 'standard';
  const isPlaylist = analysisMeta?.kind === 'playlist';

  const matching = useMemo(() => {
    const text = searchText(query);
    const selection = receipt ? new Set(receipt.jobIds) : null;
    const scope = selection
      ? timelineItems.filter((item) => selection.has(item.id))
      : timelineItems;
    if (!text) return scope;
    return scope.filter((item) => searchQueueItem(item).includes(text));
  }, [query, timelineItems, receipt]);
  const visible = useMemo(
    () => matching.filter((item) => matchesFilter(item, queueFilter)),
    [matching, queueFilter]
  );
  const { pausable, paused, failed } = useMemo(() => {
    const pausable: QueueItem[] = [],
      paused: QueueItem[] = [],
      failed: QueueItem[] = [];
    for (const item of visible) {
      switch (item.state) {
        case 'queued':
        case 'analyzing':
        case 'ready':
        case 'downloading':
          pausable.push(item);
          break;
        case 'paused':
          paused.push(item);
          break;
        case 'error':
          failed.push(item);
          break;
      }
    }
    return { pausable, paused, failed };
  }, [visible]);

  const runBulk = async (items: QueueItem[], action: BatchAction) => {
    if (bulkBusy) return;
    setBulkBusy(true);
    try {
      await useQueueStore.getState().controlBatch(
        items.map((item) => item.id),
        action
      );
      setQueueFilter('all');
    } catch {
      toast.error(t('manager.saveFailed'));
    } finally {
      setBulkBusy(false);
    }
  };
  const queueFilters = useMemo(() => {
    const counts: Record<QueueFilter, number> = {
      all: matching.length,
      active: 0,
      paused: 0,
      completed: 0,
      error: 0,
      canceled: 0
    };
    for (const { state } of matching) {
      if (
        state === 'paused' ||
        state === 'completed' ||
        state === 'error' ||
        state === 'canceled'
      ) {
        counts[state]++;
      } else {
        counts.active++;
      }
    }
    return (Object.keys(counts) as QueueFilter[]).map((id) => ({
      id,
      label: t('downloads.queue.filters.' + id),
      count: counts[id]
    }));
  }, [matching, t]);

  const openPlaylistDialog = useCallback((item: QueueItem) => {
    setPlaylistDialogItem(item);
  }, []);

  const openFolderDialog = useCallback((item: QueueItem) => {
    setFolderDialogItem(item);
  }, []);

  useEffect(() => {
    void hydratePlaylists().catch((err) => {
      console.error('downloads: unable to load playlists', err);
      toast.error(t('manager.playlistLoad'));
    });
  }, [hydratePlaylists, t]);

  useEffect(() => {
    let cancelled = false;
    if (folders.length === 0) {
      fetchLibraryFolders()
        .then((records) => {
          if (!cancelled) {
            setFolders(records);
          }
        })
        .catch((err) => {
          console.error('downloads: unable to load folders', err);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [folders.length, setFolders]);

  useEffect(() => {
    if (playlistDialogItem) {
      const exists = timelineItems.some(
        (item) => item.id === playlistDialogItem.id
      );
      if (!exists) {
        setPlaylistDialogItem(null);
      }
    }
    if (folderDialogItem) {
      const exists = timelineItems.some(
        (item) => item.id === folderDialogItem.id
      );
      if (!exists) {
        setFolderDialogItem(null);
      }
    }
  }, [playlistDialogItem, folderDialogItem, timelineItems]);

  useEffect(() => {
    const normalizedUrl = effectiveUrl;
    let cancelled = false;
    if (!normalizedUrl) {
      setAnalysisStatus('idle');
      setAnalysisMeta(null);
      setAnalysisError(null);
      setAudioChoices({});

      setShowPlaylistModal(false);
      setPlaylistSelection({});

      return;
    }

    try {
      const parsed = new URL(normalizedUrl);
      if (
        !['http:', 'https:'].includes(parsed.protocol) ||
        parsed.username ||
        parsed.password
      ) {
        throw new Error();
      }
    } catch {
      setAnalysisMeta(null);
      setAnalysisStatus('error');
      setAnalysisError(t('downloads.analysis.errors.invalidUrl'));
      return;
    }

    setAnalysisStatus('loading');
    setAnalysisMeta(null);
    setAnalysisError(null);
    setAudioChoices({});

    const timer = window.setTimeout(() => {
      void analyzeMedia(normalizedUrl)
        .then(async (meta) => {
          if (cancelled) {
            return;
          }
          if (retry) {
            const previous =
              retry.scope === 'collection'
                ? await previousSelection(retry.job)
                : [];
            if (cancelled) return;
            const selected = restoreRetry(meta, retry, previous);
            if (!selected) throw new Error(t('intake.retryUnavailable'));
            meta = selected;
          }
          setAnalysisStatus('success');
          setAnalysisMeta(meta);
          setAnalysisError(null);
        })
        .catch((err) => {
          if (cancelled) {
            return;
          }
          const message =
            err instanceof Error || err === 'RETRY_UNAVAILABLE'
              ? messageOf(err)
              : t('downloads.errors.analysisFailed');
          setAnalysisStatus('error');
          setAnalysisMeta(null);
          setAnalysisError(message);
          setAudioChoices({});
        });
    }, 300);
    return () => {
      window.clearTimeout(timer);
      cancelled = true;
    };
  }, [analysisRefreshToken, effectiveUrl, retry, t]);

  const progressiveFormats = useMemo(() => {
    if (!analysisMeta) {
      return [] as MediaFormat[];
    }
    return analysisMeta.formats
      .filter((format) => format.kind === 'progressive' && !format.isDrm)
      .sort(
        (a, b) =>
          (b.height ?? 0) - (a.height ?? 0) || (b.fps ?? 0) - (a.fps ?? 0)
      );
  }, [analysisMeta]);

  const adaptiveVideoFormats = useMemo(() => {
    if (!analysisMeta) {
      return [] as MediaFormat[];
    }
    return analysisMeta.formats
      .filter((format) => format.kind === 'video' && !format.isDrm)
      .sort(
        (a, b) =>
          (b.height ?? 0) - (a.height ?? 0) || (b.tbr ?? 0) - (a.tbr ?? 0)
      );
  }, [analysisMeta]);

  const audioFormats = useMemo(() => {
    if (!analysisMeta) {
      return [] as MediaFormat[];
    }
    return analysisMeta.formats
      .filter((format) => format.kind === 'audio' && !format.isDrm)
      .sort((a, b) => (b.abr ?? b.tbr ?? 0) - (a.abr ?? a.tbr ?? 0));
  }, [analysisMeta]);

  const hasNativeMp3 = useMemo(
    () => audioFormats.some((format) => getFormatExtension(format) === 'mp3'),
    [audioFormats]
  );

  const mp3ConversionPlan = useMemo(
    () =>
      !hasNativeMp3 && (audioFormats.length || progressiveFormats.length)
        ? createMp3ConversionPlan(audioFormats[0] ?? null, t)
        : null,
    [audioFormats, progressiveFormats, hasNativeMp3, t]
  );

  const subtitleFormats = useMemo(() => {
    if (!analysisMeta) {
      return [] as MediaFormat[];
    }
    return analysisMeta.formats
      .filter((format) => format.kind === 'subtitle' && !format.isDrm)
      .sort((a, b) => a.language?.localeCompare(b.language ?? '') ?? 0);
  }, [analysisMeta]);

  useEffect(() => {
    setExpertSelection({});
  }, [analysisMeta?.videoId]);

  useEffect(() => {
    if (showFormatModal) {
      setExpertSelection({});
    }
  }, [showFormatModal]);

  const handleAnalyze = useCallback(() => {
    if (!draftUrl.trim()) {
      return;
    }
    setAnalysisRefreshToken((value) => value + 1);
  }, [draftUrl]);

  const expertFormatPlans = useMemo(() => {
    const map: Record<string, DownloadPlan | null> = Object.create(null);
    progressiveFormats.forEach((format) => {
      map[format.formatId] = { format };
    });
    adaptiveVideoFormats.forEach((format) => {
      map[format.formatId] = adaptivePlan(
        format,
        audioFormats,
        audioChoices[format.formatId]
      );
    });
    audioFormats.forEach((format) => {
      map[format.formatId] = { format };
    });
    if (mp3ConversionPlan) {
      map[mp3ConversionPlan.format.formatId] = mp3ConversionPlan;
    }
    return map;
  }, [
    progressiveFormats,
    adaptiveVideoFormats,
    audioFormats,
    audioChoices,
    mp3ConversionPlan
  ]);

  const selectedExpertIds = useMemo(
    () => Object.keys(expertSelection),
    [expertSelection]
  );

  const hasInvalidSelection = selectedExpertIds.some(
    (id) => !expertFormatPlans[id]
  );

  useEffect(() => {
    setExpertSelection((prev) => {
      let changed = false;
      const next: Record<string, boolean> = {};
      Object.keys(prev).forEach((id) => {
        if (expertFormatPlans[id]) {
          next[id] = true;
        } else {
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  }, [expertFormatPlans]);

  const toggleExpertFormat = useCallback((formatId: string, value: boolean) => {
    setExpertSelection((prev) => {
      if (value) {
        return { ...prev, [formatId]: true };
      }
      if (!prev[formatId]) {
        return prev;
      }
      const next = { ...prev };
      delete next[formatId];
      return next;
    });
  }, []);

  const selectAllFormats = useCallback(() => {
    const next: Record<string, boolean> = {};
    Object.entries(expertFormatPlans).forEach(([formatId, plan]) => {
      if (plan) {
        next[formatId] = true;
      }
    });
    setExpertSelection(next);
  }, [expertFormatPlans]);

  const deselectAllFormats = useCallback(() => {
    setExpertSelection({});
  }, []);

  const resetAnalysisState = useCallback(() => {
    setDraftUrl('');
    setAnalysisStatus('idle');
    setAnalysisMeta(null);
    setAnalysisError(null);
    setAudioChoices({});
    setSelectedStandardChoice(null);
  }, [setDraftUrl]);

  const standardChoices = useMemo(() => {
    if (!analysisMeta || analysisMeta.kind === 'playlist') {
      return [] as StandardChoice[];
    }
    const choices: StandardChoice[] = [];
    const quality = qualityKey;
    const qualityToken = qualityTokens[quality];
    const audioChoice = pickByQuality(audioFormats, quality);

    if (audioChoice) {
      const label =
        describeFormat(audioChoice) ??
        t('downloads.standard.audioFormatFallback', {
          ext: (
            audioChoice.displayExt ??
            audioChoice.containerExt ??
            ''
          ).toUpperCase()
        });
      choices.push({
        id: `audio-${audioChoice.formatId}`,
        label: t('downloads.standard.audioNativeLabel', {
          label,
          quality: qualityToken
        }),
        plan: { format: audioChoice, formatSelector: audioChoice.formatId },
        kind: 'audio'
      });
    }

    const conversionSource = audioChoice ?? audioFormats[0] ?? null;
    const mp3Plan = !hasNativeMp3
      ? createMp3ConversionPlan(conversionSource, t)
      : null;

    if (mp3Plan && (audioChoice || progressiveFormats.length)) {
      choices.push({
        id: 'audio-mp3-convert',
        label: t('downloads.standard.audioMp3ConversionLabel', {
          quality: qualityToken
        }),
        plan: mp3Plan,
        kind: 'audio'
      });
    }

    let videoChoice = pickByQuality(progressiveFormats, quality);
    let videoPlan: DownloadPlan | null = videoChoice
      ? { format: videoChoice }
      : null;
    // Keep a known soundtrack when the direct URL does not declare any audio metadata.
    const adaptiveChoice = pickByQuality(adaptiveVideoFormats, quality);
    if (
      adaptiveChoice &&
      (!videoChoice ||
        (hasUnconfirmedAudio(videoChoice) &&
          audioFormats.length &&
          (adaptiveChoice.height ?? 0) >= (videoChoice.height ?? 0)))
    ) {
      videoChoice = adaptiveChoice;
      videoPlan = adaptivePlan(adaptiveChoice, audioFormats);
    }

    if (videoChoice && videoPlan) {
      // The source can be MOV even when the final story is saved as MP4.
      if (instagramLink(analysisMeta.url)?.single) {
        videoChoice = { ...videoChoice, displayExt: 'mp4' };
        videoPlan = { ...videoPlan, format: videoChoice };
      }
      const label =
        describeFormat(videoChoice) ??
        t('downloads.standard.videoFormatFallback', {
          ext: (
            videoChoice.displayExt ??
            videoChoice.containerExt ??
            ''
          ).toUpperCase()
        });
      choices.push({
        id: `video-${videoChoice.formatId}-${videoPlan.audioId ?? 'solo'}`,
        label: t('downloads.standard.videoLabel', {
          label: videoPlan.videoOnly
            ? label + ' · ' + t('downloads.formats.audio.videoOnly')
            : label,
          quality: qualityToken
        }),
        plan: videoPlan,
        kind: 'video'
      });
    }

    return choices;
  }, [
    analysisMeta,
    audioFormats,
    progressiveFormats,
    adaptiveVideoFormats,
    hasNativeMp3,
    qualityKey,
    qualityTokens,
    t
  ]);

  useEffect(() => {
    if (standardChoices.length === 0) {
      setSelectedStandardChoice(null);
      return;
    }
    setSelectedStandardChoice((prev) => {
      if (prev && standardChoices.some((choice) => choice.id === prev)) {
        return prev;
      }
      if (retry) return retryChoice(standardChoices, retry);
      const preferred = standardChoices.find(({ kind, plan }) => {
        if (
          instagramLink(analysisMeta?.url ?? '')?.single ||
          preferredFormat === 'video'
        )
          return kind === 'video';
        if (preferredFormat === 'original')
          return kind === 'audio' && !plan.audioOutputFormat;
        return (
          plan.audioOutputFormat === 'mp3' ||
          getFormatExtension(plan.format) === 'mp3'
        );
      });
      return preferred?.id ?? standardChoices[0].id;
    });
  }, [standardChoices, preferredFormat, analysisMeta?.url, retry]);

  const selectedStandardPlan = useMemo(() => {
    if (delivery.override) return delivery.override;
    if (!selectedStandardChoice) {
      return null;
    }
    return (
      standardChoices.find((choice) => choice.id === selectedStandardChoice) ??
      null
    );
  }, [standardChoices, selectedStandardChoice, delivery.override]);

  const playlistEntries = useMemo(
    () => analysisMeta?.playlist?.entries ?? [],
    [analysisMeta]
  );
  const playlistEntriesWithKeys = useMemo(
    () =>
      playlistEntries.map((entry, index) => ({
        entry,
        key: getPlaylistEntryKey(entry, index)
      })),
    [playlistEntries]
  );
  const allPlaylistKeys = useMemo(
    () =>
      playlistEntriesWithKeys
        .filter(({ entry }) => !blockedEntry(entry))
        .map(({ key }) => key),
    [playlistEntriesWithKeys]
  );

  const selectedPlaylistCount = useMemo(
    () => allPlaylistKeys.filter((key) => playlistSelection[key]).length,
    [allPlaylistKeys, playlistSelection]
  );

  const collection = useCollection(
    effectiveUrl,
    isPlaylist && !analysisMeta?.retry?.part,
    playlistEntriesWithKeys,
    playlistSelection,
    playlistTarget,
    playlistQuality,
    delivery.folderId
  );
  const togglePlaylistEntry = useCallback((key: string, value: boolean) => {
    setPlaylistSelection((prev) => ({ ...prev, [key]: value }));
  }, []);

  const selectAllPlaylist = useCallback(() => {
    const next: Record<string, boolean> = {};
    allPlaylistKeys.forEach((key) => {
      next[key] = true;
    });
    setPlaylistSelection(next);
  }, [allPlaylistKeys]);

  const deselectAllPlaylist = useCallback(() => {
    const next: Record<string, boolean> = {};
    allPlaylistKeys.forEach((key) => {
      next[key] = false;
    });
    setPlaylistSelection(next);
  }, [allPlaylistKeys]);

  const handleCreatePlaylistQuick = useCallback(
    async (name: string) => {
      const trimmed = name.trim();
      if (!trimmed) {
        throw new Error(t('downloads.errors.playlistNameRequired'));
      }
      try {
        const created = await editPlaylist({
          action: 'create',
          name: trimmed,
          ids: []
        });
        toast.success(
          t('downloads.toasts.playlistCreated', { name: created.name })
        );
        return created;
      } catch (err) {
        const fallback = t('downloads.errors.playlistCreateFailed');
        const message = messageOf(err) || fallback;
        toast.error(t('downloads.toasts.playlistCreateErrorTitle'), {
          description: message
        });
        throw err instanceof Error ? err : new Error(message);
      }
    },
    [editPlaylist, t]
  );

  const handlePlaylistAssociation = useCallback(
    async (playlistId: string | null, keepOthers: boolean) => {
      const item = playlistDialogItem;
      if (!item) {
        throw new Error(t('downloads.errors.noDownloadSelected'));
      }
      try {
        const label =
          playlistId && keepOthers
            ? (
                await editPlaylist({
                  action: 'add',
                  id: playlistId,
                  ids: [item.id]
                })
              ).name
            : await assignPlaylist([item.id], playlistId);
        toast.success(
          playlistId
            ? t('downloads.toasts.playlistAssociationSuccess', {
                name: label ?? t('downloads.labels.playlist')
              })
            : t('downloads.toasts.playlistDissociated')
        );
      } catch (err) {
        console.error('downloads: association playlist failed', err);
        const fallback = t('downloads.errors.playlistAssociationFailed');
        const message = err instanceof Error ? err.message : fallback;
        toast.error(t('downloads.toasts.genericAssociationError'), {
          description: message
        });
        throw err instanceof Error ? err : new Error(message);
      }
    },
    [playlistDialogItem, assignPlaylist, editPlaylist, t]
  );

  const handleCreateFolder = useCallback(
    async ({
      name,
      kind,
      path
    }: {
      name: string;
      kind: 'audio' | 'video' | 'mixed';
      path: string;
    }) => {
      try {
        const record = await createLibraryFolder({ name, kind, path });
        upsertFolder(record);
        toast.success(
          t('downloads.toasts.folderCreated', { name: record.name })
        );
        return record;
      } catch (err) {
        console.error('downloads: folder creation failed', err);
        const fallback = t('downloads.errors.folderCreateFailed');
        const message = err instanceof Error ? err.message : fallback;
        toast.error(t('downloads.toasts.folderCreateErrorTitle'), {
          description: message
        });
        throw err instanceof Error ? err : new Error(message);
      }
    },
    [t, upsertFolder]
  );

  const handleFolderAssociation = useCallback(
    async (folderId: string | null) => {
      const item = folderDialogItem;
      if (!item) {
        throw new Error(t('downloads.errors.noDownloadSelected'));
      }
      try {
        const response = await setDownloadFolder({
          id: item.id,
          folderId: folderId ?? null,
          path: item.outPath ?? null,
          kind: item.kind
        });
        if (response.folderId && response.folderName) {
          const rawKind = response.folderKind ?? 'mixed';
          const resolvedKind: LibraryFolder['kind'] =
            rawKind === 'audio' || rawKind === 'video' || rawKind === 'mixed'
              ? rawKind
              : 'mixed';
          const timestamp = new Date().toISOString();
          toast.success(
            t('downloads.toasts.folderAssociationSuccess', {
              name: response.folderName
            })
          );
          upsertFolder({
            id: response.folderId,
            name: response.folderName,
            path: response.folderPath ?? '',
            kind: resolvedKind,
            createdAt: response.folderCreatedAt ?? timestamp,
            updatedAt: response.folderUpdatedAt ?? timestamp
          });
        } else {
          toast.success(t('downloads.toasts.folderDissociated'));
        }
        void refreshLibrarySnapshot();
      } catch (err) {
        console.error('downloads: association folder failed', err);
        const fallback = t('downloads.errors.folderAssociationFailed');
        const message = err instanceof Error ? err.message : fallback;
        toast.error(t('downloads.toasts.genericAssociationError'), {
          description: message
        });
        throw err instanceof Error ? err : new Error(message);
      }
    },
    [folderDialogItem, refreshLibrarySnapshot, t, upsertFolder]
  );

  const handleDownloadFormat = useCallback(
    async (
      choice: DownloadPlan,
      metaOverride?: AnalyzeMeta,
      options?: { allowSameUrl?: boolean; combined?: boolean }
    ) => {
      const allowSameUrl =
        options?.allowSameUrl ||
        delivery.allowVersion ||
        !!(collection.current && isPlaylist) ||
        false;
      const normalizedUrl = effectiveUrl;
      if (!normalizedUrl) {
        toast.error(t('downloads.errors.urlRequired'));
        return;
      }
      const metaToUse = metaOverride ?? analysisMeta;
      if (!metaToUse) {
        toast.error(t('downloads.errors.analysisInProgress'));
        return;
      }

      if (!allowSameUrl) {
        const newKey = linkKey(normalizedUrl);
        const existing = [...queueItems, ...activeItems].find((item) => {
          const itemUrl = item.meta?.url ?? item.url;
          return (
            item.state !== 'error' &&
            item.state !== 'canceled' &&
            (!metaToUse.retry?.part ||
              item.meta?.videoId === metaToUse.videoId) &&
            (itemUrl === normalizedUrl ||
              (newKey !== null && linkKey(itemUrl) === newKey)) &&
            item.kind ===
              (choice.format.kind === 'audio' ? 'audio' : 'video') &&
            item.format ===
              (choice.audioOutputFormat ?? getFormatExtension(choice.format))
          );
        });
        if (existing) {
          toast.info(t('downloads.toasts.alreadyQueued'));
          return;
        }

        const lastEnqueued = lastEnqueuedRef.current;
        if (
          lastEnqueued &&
          !metaToUse.retry?.part &&
          lastEnqueued.url === normalizedUrl &&
          lastEnqueued.format === choice.format.formatId
        ) {
          toast.info(t('downloads.toasts.recentlyAdded'));
          return;
        }
      }

      const { format, audioOutputFormat } = choice;
      const isVideo = format.kind === 'video' || format.kind === 'progressive';
      const isAudio = format.kind === 'audio';
      const formatSelector = streamSelection(choice);
      if (!formatSelector) {
        toast.error(t('downloads.errors.noFormatSelected'));
        return;
      }

      const target = isAudio ? 'audio' : 'video';
      const folderId = folderFor(delivery, target);
      const videoFmt = isVideo ? resolveContainer(format) : undefined;
      const audioFmt = isAudio ? audioOutputFormat : undefined;

      try {
        if (!options?.combined) setDownloadBusy(true);
        const collectionJob = metaToUse.kind === 'playlist';
        const space = await checkSpace(
          target,
          folderId,
          collectionJob ? collection.size.bytes : cost(metaToUse, choice).bytes,
          collectionJob
            ? collection.size.merging
            : !!choice.audioId || !!choice.isConversion
        );
        if (space?.available != null && space.required > space.available)
          throw new Error(
            t(collectionJob ? 'intake.shortMany' : 'intake.short')
          );
        const { id, ids } = await enqueueDownloadRequest({
          url: normalizedUrl,
          playlistId: delivery.playlistId,
          folderId,
          formatSelector,
          target,
          audioFmt,
          videoFmt,
          meta: metaToUse,
          source: metaToUse.source
        });

        for (const key of ids.length ? ids : [id])
          rememberQuality(key, {
            target: collectionJob
              ? collection.size.target
              : (delivery.profile?.height ?? delivery.profile?.bitrate),
            source: isVideo
              ? format.height
              : Math.round(format.abr || format.tbr || 0) || undefined,
            silent: choice.videoOnly,
            selector: format.formatId
          });
        lastEnqueuedRef.current = {
          id,
          url: normalizedUrl,
          format: choice.format.formatId
        };
        const playlistCount =
          metaToUse.kind === 'playlist'
            ? (metaToUse.playlist?.entries.length ?? 0)
            : 0;
        const description = t('downloads.toasts.enqueueDescription', {
          title: metaToUse.title ?? t('downloads.labels.untitled'),
          uploader: metaToUse.uploader ?? t('downloads.labels.unknown')
        });
        if (!options?.combined)
          toast.success(
            metaToUse.kind === 'playlist'
              ? t('downloads.toasts.playlistEnqueued', { count: playlistCount })
              : t('downloads.toasts.downloadEnqueued'),
            { description }
          );

        setQueueFilter('all');
        setQuery('');
        setFocusedId(ids[0] ?? id);
        setReceipt(null);
        if (!isTauriApp() && !options?.combined) await actions.refresh();
        if (!options?.combined) resetAnalysisState();
        return true;
      } catch (err) {
        const fallback = t('downloads.errors.enqueueFailed');
        const message =
          err instanceof Error || typeof err === 'string'
            ? messageOf(err)
            : fallback;
        toast.error(message);
      } finally {
        if (!options?.combined) setDownloadBusy(false);
      }
    },
    [
      actions,
      activeItems,
      analysisMeta,
      collection,
      isPlaylist,
      delivery,
      effectiveUrl,
      queueItems,
      resetAnalysisState,
      t
    ]
  );

  const handleDownloadSelectedFormats = useCallback(async () => {
    if (selectedExpertIds.length === 0) {
      toast.error(t('downloads.errors.noFormatSelected'));
      return;
    }
    if (hasInvalidSelection) {
      toast.error(t('downloads.errors.noFormatSelected'));
      return;
    }
    const failed: Record<string, boolean> = {};
    setDownloadBusy(true);
    try {
      for (const formatId of selectedExpertIds) {
        const plan = expertFormatPlans[formatId];
        if (
          !plan ||
          !(await handleDownloadFormat(plan, undefined, {
            allowSameUrl: true,
            combined: true
          }))
        ) {
          failed[formatId] = true;
        }
      }
      setExpertSelection(failed);
      const remaining = Object.keys(failed).length;
      if (!remaining) {
        toast.success(t('intake.sent') + ' · ' + selectedExpertIds.length);
        resetAnalysisState();
      } else if (remaining < selectedExpertIds.length)
        toast.error(t('intake.retryRemain', { n: remaining }));
      if (!isTauriApp()) await actions.refresh();
    } finally {
      setDownloadBusy(false);
    }
  }, [
    selectedExpertIds,
    hasInvalidSelection,
    expertFormatPlans,
    handleDownloadFormat,
    actions,
    resetAnalysisState,
    t
  ]);

  const handleStandardDownload = useCallback(() => {
    if (!selectedStandardPlan) {
      toast.error(t('downloads.errors.noFormatSelected'));
      return;
    }
    handleDownloadFormat(selectedStandardPlan.plan);
  }, [handleDownloadFormat, selectedStandardPlan, t]);

  const handlePlaylistDownload = useCallback(() => {
    if (!analysisMeta || analysisMeta.kind !== 'playlist') {
      toast.error(t('downloads.errors.playlistAnalysisMissing'));
      return;
    }
    if (selectedPlaylistCount === 0) {
      toast.error(t('downloads.errors.playlistSelectionRequired'));
      return;
    }

    const filteredEntries = collectionSources(
      effectiveUrl,
      playlistEntriesWithKeys
    )
      .filter(
        ({ key, entry }) => !blockedEntry(entry) && playlistSelection[key]
      )
      .map(({ entry }) => entry);

    if (filteredEntries.length === 0) {
      toast.error(t('downloads.errors.playlistSelectionRequired'));
      return;
    }

    const filteredMeta: AnalyzeMeta = {
      ...analysisMeta,
      duration: filteredEntries.reduce((sum, entry) => sum + entry.duration, 0),
      playlist: analysisMeta.playlist
        ? {
            ...analysisMeta.playlist,
            entries: filteredEntries,
            count: filteredEntries.length
          }
        : undefined
    };

    void handleDownloadFormat(
      playlistPlan(playlistTarget, playlistQuality),
      filteredMeta
    );
  }, [
    analysisMeta,
    playlistTarget,
    playlistQuality,
    handleDownloadFormat,
    effectiveUrl,
    playlistEntriesWithKeys,
    playlistSelection,
    selectedPlaylistCount,
    t
  ]);

  useEffect(() => {
    const lastEnqueued = lastEnqueuedRef.current;
    if (!lastEnqueued) {
      return;
    }
    const stillPresent = [...queueItems, ...activeItems].some(
      (item) =>
        item.id === lastEnqueued.id &&
        item.state !== 'canceled' &&
        item.state !== 'error'
    );
    if (!stillPresent) {
      lastEnqueuedRef.current = null;
    }
  }, [queueItems, activeItems]);

  const details = detailsId
    ? timelineItems.find((item) => item.id === detailsId)
    : null;
  const selectTransfer = useCallback((item: QueueItem) => {
    setFocusedId(item.id);
    setDetailsId(item.id);
  }, []);
  const { pause, resume, cancel } = actions;
  const controls = useMemo(
    () => ({
      onClean: actions.remove,
      onPlaylist: openPlaylistDialog,
      onFolder: openFolderDialog,
      onOpenTools,
      onPause: pause,
      onCancel: cancel,
      onResume: async (id: string) => {
        await resume(id);
        setQueueFilter('all');
      }
    }),
    [
      pause,
      resume,
      cancel,
      actions.remove,
      openPlaylistDialog,
      openFolderDialog,
      onOpenTools
    ]
  );
  const storyScope = instagram?.single ? (
    <StoryScope
      busy={downloadBusy}
      all={allStories}
      toggle={() => setAllStories((value) => !value)}
    />
  ) : null;
  const retryInfo = analysisMeta?.retry;
  const retryTargetMissing =
    retry &&
    ((retry.folderId && !folders.some((f) => f.id === retry.folderId)) ||
      (retry.playlistId && !playlists.some((p) => p.id === retry.playlistId)));
  const optionsScope = retryInfo ? (
    <>
      {storyScope}
      <div className="k-info retry-summary">
        <p>
          {t('intake.retryPrevious', {
            choice:
              t('common.labels.' + retryInfo.kind) +
              ' ' +
              retryInfo.format.toUpperCase()
          })}
        </p>
        {retryTargetMissing && <p role="alert">{t('intake.retryTargets')}</p>}
        {!!retryInfo.missing && (
          <p role="alert">
            {t('intake.retryMissing', { n: retryInfo.missing })}
          </p>
        )}
        {retryInfo.selection &&
          !retryInfo.selection.some(Boolean) &&
          !retryInfo.missing && <p role="alert">{t('intake.retryManual')}</p>}
        {!isPlaylist && !retryChoice(standardChoices, retryInfo) && (
          <p role="alert">{t('intake.retryChanged')}</p>
        )}
      </div>
    </>
  ) : (
    storyScope
  );
  const ready = analysisStatus === 'success' && !!analysisMeta;
  useEffect(() => {
    if (!analysisMeta) {
      setShowFormatModal(false);
      setShowPlaylistModal(false);
      setPlaylistSelection({});
      return;
    }
    if (analysisMeta.playlist) {
      const initialSelection: Record<string, boolean> = {};
      analysisMeta.playlist.entries.forEach((entry, index) => {
        initialSelection[getPlaylistEntryKey(entry, index)] =
          !blockedEntry(entry) &&
          (analysisMeta.retry?.selection?.[index] ?? true);
      });
      setPlaylistSelection(initialSelection);
      setDownloadMode('standard');
      const defaults = usePreferencesStore.getState();
      setPlaylistTarget(
        analysisMeta.retry?.kind ??
          (instagramLink(analysisMeta.url)?.collection ||
          defaults.audioDefault === 'video'
            ? 'video'
            : 'audio')
      );
      setPlaylistQuality(defaults.downloadQuality);
      setShowPlaylistModal(true);
    } else {
      setShowFormatModal(true);
    }
  }, [analysisMeta]);
  function showAnalysis() {
    if (!ready) handleAnalyze();
    else if (isPlaylist) setShowPlaylistModal(true);
    else setShowFormatModal(true);
  }
  const closeOptions = () => {
    if (!downloadBusy) {
      setShowFormatModal(false);
      setShowPlaylistModal(false);
    }
  };
  const [playlistHint, setPlaylistHint] = useState(false);
  async function keepCollection() {
    if (!analysisMeta?.playlist || !selectedPlaylistCount) return;
    setDownloadBusy(true);
    const saved: string[] = [];
    const failed: string[] = [];
    try {
      const selection = collectionSources(
        effectiveUrl,
        playlistEntriesWithKeys
      ).filter(
        ({ key, entry }) => playlistSelection[key] && !blockedEntry(entry)
      );
      for (const { key, entry } of selection) {
        try {
          const url = analysisMeta.retry?.part
            ? stablePage(effectiveUrl)
            : (stablePage(entry.url) ?? stablePage(effectiveUrl));
          if (!url || (url === stablePage(effectiveUrl) && !entry.index))
            throw new Error(t('intake.temporary'));
          const link: SavedSource = {
            url,
            title: entry.title,
            uploader: entry.uploader || analysisMeta.uploader,
            kind: playlistTarget,
            videoId: entry.videoId,
            durationSec: entry.duration,
            artworkPath: entry.thumbUrl,
            part: url === stablePage(effectiveUrl) ? entry.index : undefined
          };
          const copy = findCopy(link);
          const result = copy?.savedLink
            ? copy
            : await storeLink(link, undefined, copy?.id, false);
          saved.push(result.id);
        } catch {
          failed.push(key);
        }
      }
      if (saved.length) {
        const previous = delivery.playlistId || collection.current?.id;
        if (previous || !analysisMeta.retry?.part) {
          const receipt = previous
            ? await editPlaylist({ action: 'add', id: previous, ids: saved })
            : await editPlaylist({
                action: 'collect',
                name: analysisMeta.playlist.title || analysisMeta.title,
                ids: saved
              });
          if (!delivery.playlistId && stablePage(effectiveUrl))
            await associate(effectiveUrl, receipt.id, saved);
        }
        await refreshLibrarySnapshot();
        toast.success(t('intake.savedLinks', { n: saved.length }));
      }
      if (failed.length) {
        setPlaylistSelection(Object.fromEntries(failed.map((k) => [k, true])));
        toast.error(t('intake.checkAddresses', { n: failed.length }));
      } else resetAnalysisState();
    } catch (e) {
      toast.error(messageOf(e));
    } finally {
      setDownloadBusy(false);
    }
  }
  const changeMode = (mode: 'standard' | 'expert') => {
    if (mode !== downloadMode) {
      const kind = selectedStandardPlan?.kind ?? 'video';
      setDelivery((d) =>
        mode === 'expert'
          ? { playlistId: d.playlistId, folders: { [kind]: d.folderId } }
          : { playlistId: d.playlistId, folderId: folderFor(d, kind) }
      );
    }
    setDownloadMode(mode);
    if (ready && !isPlaylist) setShowFormatModal(true);
  };
  return (
    <div className="k-page transfers-page">
      <section className="transfer-import k-separator">
        <div className="k-line flex-wrap">
          <h1 className="k-heading">{t('downloads.page.title')}</h1>
          <div
            className="k-choices"
            role="group"
            aria-label={t('downloads.page.mode.badge')}
          >
            <button
              type="button"
              className="k-choice"
              aria-pressed={isStandardMode}
              onClick={() => changeMode('standard')}
            >
              {t('downloads.page.mode.standard')}
            </button>
            <button
              type="button"
              className="k-choice"
              aria-pressed={!isStandardMode}
              disabled={isPlaylist}
              title={
                isPlaylist ? t('downloads.page.mode.playlistHint') : undefined
              }
              onClick={() => changeMode('expert')}
            >
              {t('downloads.page.mode.expert')}
            </button>
          </div>
        </div>
        <div className="transfer-entry">
          <PasteBar
            value={draftUrl}
            analyzing={analysisStatus === 'loading'}
            downloadBusy={downloadBusy}
            onValueChange={(value) => {
              setDraftUrl(value);
              setPlaylistHint(false);
            }}
            onBatch={setBatch}
            onAnalyze={showAnalysis}
            action={
              ready
                ? isPlaylist
                  ? t('downloads.pasteBar.managePlaylist')
                  : isStandardMode
                    ? t('transfer.choose')
                    : t('downloads.pasteBar.openFormats')
                : undefined
            }
          />
          <div className="k-wrap transfer-extras">
            <button
              type="button"
              className="k-button"
              onClick={() => setBatch('')}
            >
              <ListPlus />
              {t('manager.batch')}
            </button>
            <Subscriptions
              initial={draftUrl}
              analyze={(url) => {
                setDraftUrl(url);
                setAnalysisRefreshToken((n) => n + 1);
              }}
            />
            <button
              type="button"
              className="k-button quiet"
              onClick={() => setShowSupportModal(true)}
              aria-label={t('downloads.page.supportButton')}
              title={t('downloads.page.supportButton')}
            >
              <Globe2 />
              <span>{t('downloads.page.supportButton')}</span>
            </button>
            <button
              type="button"
              className="k-button quiet ms-auto"
              aria-expanded={playlistHint}
              onClick={() => {
                if (isPlaylist) setShowPlaylistModal(true);
                else {
                  setPlaylistHint(!playlistHint);
                  document.getElementById('media-link')?.focus();
                }
              }}
              aria-label={t('transfer.playlistLink')}
              title={t('transfer.playlistLink')}
            >
              <ListMusic />
              <span>{t('transfer.playlistLink')}</span>
            </button>
          </div>
        </div>
        {draftUrl.trim() && (
          <Suspense fallback={null}>
            <PlatformSignal
              url={draftUrl.trim()}
              showUnknown={
                analysisStatus === 'loading' || analysisStatus === 'error'
              }
            />
          </Suspense>
        )}
        {storyScope}
        {playlistHint && !ready && (
          <div className="k-info">
            <ListMusic />
            {t('transfer.playlistHelp')}
          </div>
        )}
        {ready && (
          <button
            type="button"
            className="transfer-ready"
            onClick={showAnalysis}
          >
            <CircleCheck />
            <span className="truncate">{analysisMeta.title}</span>
            <ChevronRight />
          </button>
        )}
        {analysisStatus === 'error' && analysisError && (
          <div role="alert" className="transfer-error">
            {analysisError}
            {instagram &&
              ![t('instagram.noSound'), t('instagram.musicNotice')].includes(
                analysisError
              ) && (
                <InstagramAccount key={effectiveUrl} retry={handleAnalyze} />
              )}
          </div>
        )}
        {error && (
          <div role="alert" className="transfer-error">
            {error}
          </div>
        )}
      </section>

      <section className="transfer-queue">
        {receipt && (
          <div className="transfer-receipt">
            <strong>{t('intake.fromChrome')}</strong>
            <span role="status" aria-atomic="true">
              {t('intake.completed', {
                done: matching.filter((i) => i.state === 'completed').length,
                total: receipt.jobIds.length
              })}
            </span>
            <button className="k-button quiet" onClick={() => setReceipt(null)}>
              {t('intake.seeAll')}
            </button>
          </div>
        )}
        <div className="k-line flex-wrap">
          <h2 className="k-subtitle">{t('downloads.queue.heading')}</h2>
          <div className="k-wrap queue-tools">
            <TransferPlanner items={timelineItems} />
            {!!pausable.length && (
              <button
                type="button"
                className="k-button soft"
                disabled={bulkBusy}
                onClick={() => void runBulk(pausable, 'pause')}
                aria-label={t('manager.pauseAll')}
                title={t('manager.pauseAll')}
              >
                <Pause />
                <span>{t('manager.pauseAll')}</span>
              </button>
            )}
            {!!paused.length && (
              <button
                type="button"
                className="k-button soft"
                disabled={bulkBusy}
                onClick={() => void runBulk(paused, 'resume')}
                aria-label={t('manager.resumeAll')}
                title={t('manager.resumeAll')}
              >
                <Play />
                <span>{t('manager.resumeAll')}</span>
              </button>
            )}
            {!!failed.length && (
              <button
                type="button"
                className="k-button soft"
                disabled={bulkBusy}
                onClick={() => void runBulk(failed, 'retry')}
                aria-label={t('manager.retryAll')}
                title={t('manager.retryAll')}
              >
                <RotateCw />
                <span>{t('manager.retryAll')}</span>
              </button>
            )}
            <div className="k-search">
              <Search aria-hidden />
              <input
                type="search"
                ref={queueSearch}
                value={query}
                aria-label={t('manager.queueSearch')}
                placeholder={t('manager.queueSearch')}
                title="Ctrl+F"
                onChange={(e) => setQuery(e.target.value)}
              />
              {query && (
                <button
                  type="button"
                  className="k-icon"
                  aria-label={t('workspace.clearSearch')}
                  onClick={() => {
                    setQuery('');
                    queueSearch.current?.focus();
                  }}
                >
                  <X />
                </button>
              )}
            </div>
          </div>
        </div>
        <label className="k-field queue-filter-select">
          <Select
            aria-label={t('workspace.filters')}
            value={queueFilter}
            onChange={(e) => setQueueFilter(e.target.value as QueueFilter)}
          >
            {queueFilters.map((filter) => (
              <option key={filter.id} value={filter.id}>
                {filter.label} ({filter.count})
              </option>
            ))}
          </Select>
        </label>
        <div
          className="k-wrap queue-filters"
          role="group"
          aria-label={t('workspace.filters')}
        >
          {queueFilters.map((filter) => (
            <button
              type="button"
              key={filter.id}
              aria-pressed={queueFilter === filter.id}
              className={
                'k-button' + (queueFilter === filter.id ? ' primary' : '')
              }
              onClick={() => setQueueFilter(filter.id)}
            >
              {filter.label}
              <span>{filter.count}</span>
            </button>
          ))}
          {queueFilter !== 'all' && (
            <button
              type="button"
              className="k-button quiet"
              onClick={() => {
                setQueueFilter('all');
                setQuery('');
              }}
            >
              <X />
              {t('manager.clear')}
            </button>
          )}
        </div>
        <QueueList
          items={visible}
          loading={loading}
          ready={ready}
          filtered={queueFilter !== 'all' || !!query}
          focusedId={focusedId}
          actions={controls}
          onSelect={selectTransfer}
          onOpenTools={onOpenTools}
          busy={bulkBusy}
          onCleanAll={() =>
            runBulk(
              visible.filter((item) => item.state === 'completed'),
              'clear'
            )
          }
        />
      </section>

      {active && (
        <Suspense
          fallback={
            <div role="status" className="sr-only">
              {t('common.states.loading')}
            </div>
          }
        >
          {details && (
            <DetailPane
              item={details}
              onClose={() => setDetailsId(null)}
              actions={controls}
            />
          )}
          {ready &&
            !isPlaylist &&
            showFormatModal &&
            (isStandardMode ? (
              <StandardDialog
                scope={optionsScope}
                meta={analysisMeta}
                busy={downloadBusy}
                onClose={closeOptions}
                choices={standardChoices}
                current={selectedStandardPlan}
                options={
                  selectedStandardPlan && (
                    <DeliveryOptions
                      meta={analysisMeta}
                      url={effectiveUrl}
                      choice={selectedStandardPlan}
                      value={delivery}
                      change={setDelivery}
                      disabled={downloadBusy}
                      onFinish={resetAnalysisState}
                    />
                  )
                }
                blocked={!!delivery.blocked}
                onSelect={(choice) => {
                  setSelectedStandardChoice(choice);
                  setDelivery((d) => ({
                    playlistId: d.playlistId,
                    folderId: d.folderId
                  }));
                }}
                onDownload={handleStandardDownload}
                onExpert={() => changeMode('expert')}
                onSettings={() => {
                  closeOptions();
                  onOpenSettings();
                }}
              />
            ) : (
              <ExpertDialog
                blocked={!!delivery.blocked}
                scope={optionsScope}
                meta={analysisMeta}
                busy={downloadBusy}
                onClose={closeOptions}
                options={
                  <ExpertDelivery
                    url={effectiveUrl}
                    meta={analysisMeta}
                    plans={expertFormatPlans}
                    selected={selectedExpertIds}
                    value={delivery}
                    change={setDelivery}
                    disabled={downloadBusy}
                    onFinish={resetAnalysisState}
                  />
                }
                audio={audioFormats}
                adaptive={adaptiveVideoFormats}
                progressive={progressiveFormats}
                subtitles={subtitleFormats}
                conversion={mp3ConversionPlan}
                plans={expertFormatPlans}
                selected={expertSelection}
                onToggle={toggleExpertFormat}
                onSelectAll={selectAllFormats}
                onClear={deselectAllFormats}
                onAudio={(id, audioId) =>
                  setAudioChoices((prev) => ({ ...prev, [id]: audioId }))
                }
                onDownload={(plan) => {
                  const kind = plan.format.kind === 'audio' ? 'audio' : 'video';
                  if (
                    !delivery.allowVersion &&
                    existingCopy(analysisMeta, effectiveUrl, kind)
                  ) {
                    setExpertSelection({ [plan.format.formatId]: true });
                    toast.info(t('intake.knownCopy'));
                    return;
                  }
                  void handleDownloadFormat(plan);
                }}
                onDownloadAll={handleDownloadSelectedFormats}
              />
            ))}
          {ready && isPlaylist && showPlaylistModal && (
            <PlaylistDialog
              scope={optionsScope}
              url={effectiveUrl}
              blocked={collection.blocked}
              options={
                <CollectionOptions
                  report={collection}
                  kind={playlistTarget}
                  destination={delivery}
                  count={selectedPlaylistCount}
                  single={!!analysisMeta.retry?.part}
                  selection={(keys) =>
                    setPlaylistSelection(
                      Object.fromEntries(keys.map((k) => [k, true]))
                    )
                  }
                  onChange={(d) => setDelivery(d)}
                  busy={downloadBusy}
                  save={() => void keepCollection()}
                />
              }
              name={analysisMeta.playlist?.title || analysisMeta.title}
              busy={downloadBusy}
              entries={playlistEntriesWithKeys}
              available={allPlaylistKeys.length}
              target={playlistTarget}
              quality={playlistQuality}
              onTarget={(value) => {
                setPlaylistTarget(value);
                setDelivery((d) => ({ playlistId: d.playlistId }));
              }}
              onQuality={setPlaylistQuality}
              selected={playlistSelection}
              count={selectedPlaylistCount}
              onToggle={togglePlaylistEntry}
              onSelectAll={selectAllPlaylist}
              onClear={deselectAllPlaylist}
              onClose={closeOptions}
              onDownload={handlePlaylistDownload}
            />
          )}
          {batch !== null && (
            <BatchDialog
              initialText={batch}
              items={timelineItems}
              preferVideo={preferredFormat === 'video'}
              onClose={() => setBatch(null)}
              onAdded={(id) => {
                setQueueFilter('all');
                setQuery('');
                setFocusedId(id);
                setDraftUrl('');
              }}
            />
          )}
          {showSupportModal && (
            <PlatformSupportModal
              open
              onOpenChange={setShowSupportModal}
              onUseLink={(url) => {
                setShowSupportModal(false);
                setPlaylistHint(false);
                if (url === draftUrl.trim()) showAnalysis();
                else setDraftUrl(url);
              }}
            />
          )}

          {playlistDialogItem && (
            <PlaylistAssociationDialog
              open
              onOpenChange={(value) => {
                if (!value) {
                  setPlaylistDialogItem(null);
                }
              }}
              playlists={playlists}
              mediaIds={[playlistDialogItem.id]}
              currentPlaylistId={playlistDialogItem?.playlistId ?? null}
              itemTitle={
                playlistDialogItem?.meta?.title ?? playlistDialogItem?.url
              }
              onConfirm={handlePlaylistAssociation}
              onCreate={handleCreatePlaylistQuick}
            />
          )}

          {folderDialogItem && (
            <FolderAssociationDialog
              open
              onOpenChange={(value) => {
                if (!value) {
                  setFolderDialogItem(null);
                }
              }}
              folders={folders}
              currentFolderId={folderDialogItem?.folderId ?? null}
              itemTitle={folderDialogItem?.meta?.title ?? folderDialogItem?.url}
              itemKind={folderDialogItem.kind}
              files={[
                {
                  id: folderDialogItem.id,
                  kind: folderDialogItem.kind,
                  title: folderDialogItem.meta?.title || folderDialogItem.url,
                  path: folderDialogItem.outPath,
                  artworkPath: folderDialogItem.meta?.thumbUrl,
                  sizeBytes: folderDialogItem.sizeBytes
                }
              ]}
              defaultPaths={defaultPaths}
              onConfirm={handleFolderAssociation}
              onCreate={handleCreateFolder}
            />
          )}
        </Suspense>
      )}
    </div>
  );
}
