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
  const [allStories, setAllStories] = useState(false);
  const setDraftUrl = useCallback((value: string) => {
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
  const [batch, setBatch] = useState<string | null>(null);
  const [showSupportModal, setShowSupportModal] = useState(false);
  const [audioChoices, setAudioChoices] = useState<Record<string, string>>({});
  const [expertSelection, setExpertSelection] = useState<
    Record<string, boolean>
  >({});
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
    if (!text) return timelineItems;
    return timelineItems.filter((item) => searchQueueItem(item).includes(text));
  }, [query, timelineItems]);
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
        .then((meta) => {
          if (cancelled) {
            return;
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
            err instanceof Error
              ? err.message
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
  }, [analysisRefreshToken, effectiveUrl, t]);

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
  }, [standardChoices, preferredFormat, analysisMeta?.url]);

  const selectedStandardPlan = useMemo(() => {
    if (!selectedStandardChoice) {
      return null;
    }
    return (
      standardChoices.find((choice) => choice.id === selectedStandardChoice) ??
      null
    );
  }, [standardChoices, selectedStandardChoice]);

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
        .filter(({ entry }) => !entry.audioIssue)
        .map(({ key }) => key),
    [playlistEntriesWithKeys]
  );

  const selectedPlaylistCount = useMemo(
    () => allPlaylistKeys.filter((key) => playlistSelection[key]).length,
    [allPlaylistKeys, playlistSelection]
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
        const message = err instanceof Error ? err.message : fallback;
        toast.error(t('downloads.toasts.playlistCreateErrorTitle'), {
          description: message
        });
        throw err instanceof Error ? err : new Error(message);
      }
    },
    [editPlaylist, t]
  );

  const handlePlaylistAssociation = useCallback(
    async (playlistId: string | null) => {
      const item = playlistDialogItem;
      if (!item) {
        throw new Error(t('downloads.errors.noDownloadSelected'));
      }
      try {
        const label = await assignPlaylist([item.id], playlistId);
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
    [playlistDialogItem, assignPlaylist, t]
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
      options?: { allowSameUrl?: boolean }
    ) => {
      const allowSameUrl = options?.allowSameUrl ?? false;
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
      const videoFmt = isVideo ? resolveContainer(format) : undefined;
      const audioFmt = isAudio ? audioOutputFormat : undefined;

      try {
        setDownloadBusy(true);
        const { id, ids } = await enqueueDownloadRequest({
          url: normalizedUrl,
          formatSelector,
          target,
          audioFmt,
          videoFmt,
          meta: metaToUse,
          source: metaToUse.source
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
        toast.success(
          metaToUse.kind === 'playlist'
            ? t('downloads.toasts.playlistEnqueued', { count: playlistCount })
            : t('downloads.toasts.downloadEnqueued'),
          { description }
        );

        setQueueFilter('all');
        setQuery('');
        setFocusedId(ids[0] ?? id);
        if (!isTauriApp()) await actions.refresh();
        resetAnalysisState();
      } catch (err) {
        const fallback = t('downloads.errors.enqueueFailed');
        const message = err instanceof Error ? err.message : fallback;
        toast.error(message);
      } finally {
        setDownloadBusy(false);
      }
    },
    [
      actions,
      activeItems,
      analysisMeta,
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
    for (const formatId of selectedExpertIds) {
      const plan = expertFormatPlans[formatId];
      if (plan) {
        await handleDownloadFormat(plan, undefined, { allowSameUrl: true });
      }
    }
    setExpertSelection({});
  }, [
    selectedExpertIds,
    hasInvalidSelection,
    expertFormatPlans,
    handleDownloadFormat,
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

    const filteredEntries = playlistEntriesWithKeys
      .filter(({ key, entry }) => !entry.audioIssue && playlistSelection[key])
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

  const [detailsId, setDetailsId] = useState<string | null>(null);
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
        initialSelection[getPlaylistEntryKey(entry, index)] = !entry.audioIssue;
      });
      setPlaylistSelection(initialSelection);
      setDownloadMode('standard');
      const defaults = usePreferencesStore.getState();
      setPlaylistTarget(
        instagramLink(analysisMeta.url)?.collection ||
          defaults.audioDefault === 'video'
          ? 'video'
          : 'audio'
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
  const changeMode = (mode: 'standard' | 'expert') => {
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
        <div className="k-line flex-wrap">
          <h2 className="k-subtitle">{t('downloads.queue.heading')}</h2>
          <div className="k-wrap queue-tools">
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
                scope={storyScope}
                meta={analysisMeta}
                busy={downloadBusy}
                onClose={closeOptions}
                choices={standardChoices}
                current={selectedStandardPlan}
                onSelect={setSelectedStandardChoice}
                onDownload={handleStandardDownload}
                onExpert={() => changeMode('expert')}
                onSettings={() => {
                  closeOptions();
                  onOpenSettings();
                }}
              />
            ) : (
              <ExpertDialog
                scope={storyScope}
                meta={analysisMeta}
                busy={downloadBusy}
                onClose={closeOptions}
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
                onDownload={handleDownloadFormat}
                onDownloadAll={handleDownloadSelectedFormats}
              />
            ))}
          {ready && isPlaylist && showPlaylistModal && (
            <PlaylistDialog
              scope={storyScope}
              url={effectiveUrl}
              name={analysisMeta.playlist?.title || analysisMeta.title}
              busy={downloadBusy}
              entries={playlistEntriesWithKeys}
              available={allPlaylistKeys.length}
              target={playlistTarget}
              quality={playlistQuality}
              onTarget={setPlaylistTarget}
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
