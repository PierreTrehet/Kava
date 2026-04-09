
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { AlertTriangle, Check, X } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/cn";
import { useTranslation } from "react-i18next";
import { PasteBar } from "./PasteBar";
import { QueueList, type QueueFilter } from "./QueueList";
import { enqueueDownloadRequest, useDownloadsState } from "./state";
import type { QueueItem, AnalyzeMeta, AnalysisStatus, PlaylistEntrySummary } from "./types";
import { analyzeMedia } from "./ipc";
import { DetailPane } from "./DetailPane";
import { PlatformSupportModal } from "@/components/library/PlatformSupportModal";
import type { MediaFormat } from "@/lib/ipc";
import { describeFormat, formatResolution, humanizeBitrate, humanizeBytes } from "@/features/analysis/format-utils";
import { usePreferencesStore, type DownloadQuality } from "@/store/preferencesStore";
import { PlaylistAssociationDialog } from "@/components/associations/PlaylistAssociationDialog";
import { FolderAssociationDialog } from "@/components/associations/FolderAssociationDialog";
import {
  createLibraryFolder,
  fetchLibraryFolders,
  getDefaultDownloadPaths,
  setDownloadFolder,
  setDownloadPlaylist,
  type DefaultDownloadPaths,
  type LibraryFolder
} from "@/lib/ipc";
import { fetchLibraryPlaylists, saveLibraryPlaylists, type LibraryPlaylistDTO } from "../Library/ipc";
import { usePlaylistStore } from "@/store/playlistStore";
import { useFolderStore } from "@/store/folderStore";
import { useLibraryStore } from "@/store/libraryStore";
import type { TFunction } from "i18next";

type DownloadsPageProps = {
  selectedItem: QueueItem | null;
  onSelectItem: (item: QueueItem | null) => void;
  onAnalysisMetaChange?: (payload: {
    status: AnalysisStatus;
    meta: AnalyzeMeta | null;
    error?: string | null;
    url: string;
  }) => void;
};

type DownloadPlan = {
  format: MediaFormat;
  audioId?: string | null;
  formatSelector?: string;
  audioOutputFormat?: "mp3" | "flac" | "aac" | "ogg" | "wav" | "opus";
  isConversion?: boolean;
};

type StandardChoice = {
  id: string;
  label: string;
  plan: DownloadPlan;
  kind: "audio" | "video";
};

const mapPlaylistDtoToEntry = (playlist: LibraryPlaylistDTO) => ({
  id: playlist.id,
  name: playlist.name,
  itemIds: playlist.itemIds,
  createdAt: playlist.createdAt,
  updatedAt: playlist.updatedAt
});

const pickBestAudio = (video: MediaFormat, audios: MediaFormat[]): MediaFormat | undefined => {
  if (!audios.length) {
    return undefined;
  }
  const desiredExt = (video.displayExt ?? video.containerExt)?.toLowerCase();
  const sameExt = desiredExt
    ? audios.filter((audio) => (audio.displayExt ?? audio.containerExt)?.toLowerCase() === desiredExt)
    : [];
  const candidates = sameExt.length ? sameExt : audios;
  return candidates.reduce((best, current) => {
    const currentScore = current.abr ?? current.tbr ?? 0;
    const bestScore = best?.abr ?? best?.tbr ?? 0;
    if (currentScore === bestScore) {
      const currentSize = current.filesize ?? current.filesizeApprox ?? 0;
      const bestSize = best?.filesize ?? best?.filesizeApprox ?? 0;
      return currentSize > bestSize ? current : best;
    }
    return currentScore > bestScore ? current : best;
  });
};

const resolveContainer = (format: MediaFormat): string | undefined => {
  const ext = format.displayExt ?? format.containerExt;
  if (!ext) {
    return undefined;
  }
  const lower = ext.toLowerCase();
  if (lower === "mp4" || lower === "webm" || lower === "mkv") {
    return lower;
  }
  if (lower === "m4a") {
    return "mp4";
  }
  return undefined;
};

const pickByQuality = <T,>(items: T[], quality: "low" | "medium" | "high"): T | undefined => {
  if (!items.length) {
    return undefined;
  }
  if (items.length === 1) {
    return items[0];
  }
  switch (quality) {
    case "low":
      return items[items.length - 1];
    case "medium": {
      const index = Math.min(items.length - 1, Math.max(0, Math.floor(items.length / 2)));
      return items[index];
    }
    default:
      return items[0];
  }
};

const getPlaylistEntryKey = (entry: PlaylistEntrySummary, fallbackIndex: number) => {
  const base = entry.videoId || entry.url || "entry";
  const suffix = entry.index ?? fallbackIndex;
  return `${base}#${suffix}`;
};

const QUALITY_BADGE_LABEL_KEYS: Record<"low" | "medium" | "high", string> = {
  low: "common.quality.low",
  medium: "common.quality.medium",
  high: "common.quality.high"
};

const QUALITY_BADGE_TOKEN_KEYS: Record<"low" | "medium" | "high", string> = {
  low: "downloads.standard.qualityToken.low",
  medium: "downloads.standard.qualityToken.medium",
  high: "downloads.standard.qualityToken.high"
};

const FORMAT_KIND_KEYS: Record<string, string> = {
  progressive: "common.formats.progressive",
  video: "common.formats.video",
  audio: "common.formats.audio",
  subtitle: "common.formats.subtitle",
  other: "common.formats.other"
};

const getFormatExtension = (format: MediaFormat) =>
  (format.displayExt ?? format.containerExt ?? "").toLowerCase();

const createMp3ConversionPlan = (source: MediaFormat | null, t: TFunction): DownloadPlan => {
  const reference = source ? describeFormat(source) || source.formatId : t("downloads.standard.bestAudioFallback");
  return {
    format: {
      formatId: `mp3-convert-${source?.formatId ?? "fallback"}`,
      kind: "audio",
      isDrm: false,
      displayExt: "mp3",
      containerExt: "mp3",
      audioCodec: "mp3",
      abr: source?.abr ?? source?.tbr,
      tbr: source?.tbr,
      filesize: source?.filesize,
      filesizeApprox: source?.filesizeApprox,
      formatNote: t("downloads.standard.mp3ConversionNote", { reference })
    },
    formatSelector: source?.formatId ?? "bestaudio/best",
    audioOutputFormat: "mp3",
    isConversion: true
  };
};

export function DownloadsPage({ selectedItem, onSelectItem, onAnalysisMetaChange }: DownloadsPageProps) {
  const { t } = useTranslation();
  const downloadQuality = usePreferencesStore((state) => state.downloadQuality);
  const qualityLabels = useMemo(
    () => ({
      low: t(QUALITY_BADGE_LABEL_KEYS.low),
      medium: t(QUALITY_BADGE_LABEL_KEYS.medium),
      high: t(QUALITY_BADGE_LABEL_KEYS.high)
    }),
    [t]
  );
  const qualityTokens = useMemo(
    () => ({
      low: t(QUALITY_BADGE_TOKEN_KEYS.low),
      medium: t(QUALITY_BADGE_TOKEN_KEYS.medium),
      high: t(QUALITY_BADGE_TOKEN_KEYS.high)
    }),
    [t]
  );
  const qualityKey: DownloadQuality =
    downloadQuality === "low" || downloadQuality === "medium" || downloadQuality === "high"
      ? downloadQuality
      : "high";
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [draftUrl, setDraftUrl] = useState("");
  const [downloadMode, setDownloadMode] = useState<"standard" | "expert">("standard");
  const [selectedStandardChoice, setSelectedStandardChoice] = useState<string | null>(null);
  const [showFormatModal, setShowFormatModal] = useState(false);
  const [showPlaylistModal, setShowPlaylistModal] = useState(false);
  const [playlistSelection, setPlaylistSelection] = useState<Record<string, boolean>>({});
  const [playlistTarget, setPlaylistTarget] = useState<"audio" | "video">("audio");
  const [playlistQuality, setPlaylistQuality] = useState<DownloadQuality>(qualityKey);
  const [analysisStatus, setAnalysisStatus] = useState<AnalysisStatus>("idle");
  const [analysisMeta, setAnalysisMeta] = useState<AnalyzeMeta | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [manualAnalyzeFeedback, setManualAnalyzeFeedback] = useState(false);
  const [analysisRefreshToken, setAnalysisRefreshToken] = useState(0);
  const [queueFilter, setQueueFilter] = useState<QueueFilter>("all");
  const [pendingSelection, setPendingSelection] = useState<string | null>(null);
  const [showSupportModal, setShowSupportModal] = useState(false);
  const [audioChoices, setAudioChoices] = useState<Record<string, string>>({});
  const [expertSelection, setExpertSelection] = useState<Record<string, boolean>>({});
  const {
    playlists,
    setAll: setPlaylists,
    create: createPlaylist,
    remove: removePlaylist
  } = usePlaylistStore((state) => ({
    playlists: state.playlists,
    setAll: state.setAll,
    create: state.create,
    remove: state.remove
  }));
  const { folders, setAll: setFolders, upsert: upsertFolder } = useFolderStore((state) => ({
    folders: state.folders,
    setAll: state.setAll,
    upsert: state.upsert
  }));
  const rescanLibraryInBackground = useLibraryStore(
    (state) => state.rescanInBackground
  );
  const [playlistDialogItem, setPlaylistDialogItem] = useState<QueueItem | null>(null);
  const [folderDialogItem, setFolderDialogItem] = useState<QueueItem | null>(null);
  const [defaultPaths, setDefaultPaths] = useState<DefaultDownloadPaths | null>(null);
  const { queueItems, activeItems, completedItems, loading, error, actions } = useDownloadsState("createdAt");
  const lastEnqueuedRef = useRef<{ id: string; url: string } | null>(null);
  const latestAnalysisRef = useRef(0);
  const lastModalMetaRef = useRef<string | null>(null);
  const isStandardMode = downloadMode === "standard";
  const isPlaylist = analysisMeta?.kind === "playlist";

  const allItems = useMemo(
    () => [...queueItems, ...activeItems, ...completedItems],
    [activeItems, completedItems, queueItems]
  );
  const timelineItems = useMemo(
    () => [...allItems].sort((a, b) => b.createdAt - a.createdAt),
    [allItems]
  );
  const queueCounts = useMemo(
    () => ({
      all: timelineItems.length,
      active: timelineItems.filter((item) =>
        ["queued", "analyzing", "ready", "downloading", "postprocessing"].includes(item.state)
      ).length,
      paused: timelineItems.filter((item) => item.state === "paused").length,
      completed: timelineItems.filter((item) =>
        ["completed", "canceled", "error"].includes(item.state)
      ).length
    }),
    [timelineItems]
  );
  const queueFilters = useMemo(
    () =>
      [
        {
          id: "all",
          label: t("downloads.queue.filters.all"),
          count: queueCounts.all
        },
        {
          id: "active",
          label: t("downloads.queue.filters.active"),
          count: queueCounts.active
        },
        {
          id: "paused",
          label: t("downloads.queue.filters.paused"),
          count: queueCounts.paused
        },
        {
          id: "completed",
          label: t("downloads.queue.filters.completed"),
          count: queueCounts.completed
        }
      ] satisfies Array<{ id: QueueFilter; label: string; count: number }>,
    [queueCounts, t]
  );

  const notifyAnalysis = useCallback(
    (payload: { status: AnalysisStatus; meta: AnalyzeMeta | null; error?: string | null; url: string }) => {
      onAnalysisMetaChange?.(payload);
    },
    [onAnalysisMetaChange]
  );

  const openPlaylistDialog = useCallback((item: QueueItem) => {
    setPlaylistDialogItem(item);
  }, []);

  const openFolderDialog = useCallback((item: QueueItem) => {
    setFolderDialogItem(item);
  }, []);

  useEffect(() => {
    if (draftUrl.trim()) {
      return;
    }
    if (!selectedItem && allItems.length > 0) {
      onSelectItem(allItems[0]);
    }
  }, [draftUrl, allItems, onSelectItem, selectedItem]);

  useEffect(() => {
    if (!pendingSelection) {
      return;
    }
    const found = allItems.find((item) => item.id === pendingSelection);
    if (found) {
      onSelectItem(found);
      setPendingSelection(null);
    }
  }, [pendingSelection, allItems, onSelectItem]);

  useEffect(() => {
    if (!selectedItem) {
      return;
    }
    const stillExists = allItems.some((item) => item.id === selectedItem.id);
    if (!stillExists) {
      onSelectItem(null);
    }
  }, [selectedItem, allItems, onSelectItem]);

  useEffect(() => {
    if (draftUrl.trim()) {
      onSelectItem(null);
    }
  }, [draftUrl, onSelectItem]);

  useEffect(() => {
    let cancelled = false;
    if (playlists.length === 0) {
      fetchLibraryPlaylists()
        .then((records) => {
          if (!cancelled) {
            setPlaylists(records.map(mapPlaylistDtoToEntry));
          }
        })
        .catch((err) => {
          console.error("downloads: unable to load playlists", err);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [playlists.length, setPlaylists]);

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
          console.error("downloads: unable to load folders", err);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [folders.length, setFolders]);

  useEffect(() => {
    let cancelled = false;
    getDefaultDownloadPaths()
      .then((paths) => {
        if (!cancelled) {
          setDefaultPaths(paths);
        }
      })
      .catch((err) => {
        console.error("downloads: unable to determine default paths", err);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (playlistDialogItem) {
      const exists = [...queueItems, ...activeItems, ...completedItems].some((item) => item.id === playlistDialogItem.id);
      if (!exists) {
        setPlaylistDialogItem(null);
      }
    }
    if (folderDialogItem) {
      const exists = [...queueItems, ...activeItems, ...completedItems].some((item) => item.id === folderDialogItem.id);
      if (!exists) {
        setFolderDialogItem(null);
      }
    }
  }, [playlistDialogItem, folderDialogItem, queueItems, activeItems, completedItems]);

  useEffect(() => {
    const normalizedUrl = draftUrl.trim();
    if (!normalizedUrl) {
      if (pendingSelection) {
        return;
      }
      setAnalysisStatus("idle");
      setAnalysisMeta(null);
      setAnalysisError(null);
      setAudioChoices({});
      lastModalMetaRef.current = null;
      setShowPlaylistModal(false);
      setPlaylistSelection({});
      notifyAnalysis({ status: "idle", meta: null, error: null, url: "" });
      return;
    }

    const requestId = Date.now();
    latestAnalysisRef.current = requestId;

    setAnalysisStatus("loading");
    setAnalysisMeta(null);
    setAnalysisError(null);
    setAudioChoices({});
    notifyAnalysis({ status: "loading", meta: null, error: null, url: normalizedUrl });

    analyzeMedia(normalizedUrl)
      .then((meta) => {
        if (latestAnalysisRef.current !== requestId) {
          return;
        }
        setAnalysisStatus("success");
        setAnalysisMeta(meta);
        setAnalysisError(null);
        notifyAnalysis({ status: "success", meta, error: null, url: normalizedUrl });
      })
      .catch((err) => {
        if (latestAnalysisRef.current !== requestId) {
          return;
        }
        const message = err instanceof Error ? err.message : t("downloads.errors.analysisFailed");
        setAnalysisStatus("error");
        setAnalysisMeta(null);
        setAnalysisError(message);
        setAudioChoices({});
        notifyAnalysis({ status: "error", meta: null, error: message, url: normalizedUrl });
      });
  }, [analysisRefreshToken, draftUrl, notifyAnalysis, pendingSelection]);

  useEffect(() => {
    if (downloadMode !== "expert" && showFormatModal) {
      setShowFormatModal(false);
    }
    if (downloadMode !== "standard" && isPlaylist) {
      setDownloadMode("standard");
    }
  }, [downloadMode, showFormatModal, isPlaylist]);
  useEffect(() => {
    if (isPlaylist && downloadMode !== "standard") {
      setDownloadMode("standard");
    }
  }, [isPlaylist, downloadMode]);

  const progressiveFormats = useMemo(() => {
    if (!analysisMeta) {
      return [] as MediaFormat[];
    }
    return analysisMeta.formats
      .filter((format) => format.kind === "progressive" && !format.isDrm)
      .sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || (b.fps ?? 0) - (a.fps ?? 0));
  }, [analysisMeta]);

  const adaptiveVideoFormats = useMemo(() => {
    if (!analysisMeta) {
      return [] as MediaFormat[];
    }
    return analysisMeta.formats
      .filter((format) => format.kind === "video" && !format.isDrm)
      .sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || (b.tbr ?? 0) - (a.tbr ?? 0));
  }, [analysisMeta]);

  const audioFormats = useMemo(() => {
    if (!analysisMeta) {
      return [] as MediaFormat[];
    }
    return analysisMeta.formats
      .filter((format) => format.kind === "audio" && !format.isDrm)
      .sort((a, b) => (b.abr ?? b.tbr ?? 0) - (a.abr ?? a.tbr ?? 0));
  }, [analysisMeta]);

  const hasNativeMp3 = useMemo(
    () => audioFormats.some((format) => getFormatExtension(format) === "mp3"),
    [audioFormats]
  );

  const mp3ConversionPlan = useMemo(
    () => (!hasNativeMp3 ? createMp3ConversionPlan(audioFormats[0] ?? null, t) : null),
    [audioFormats, hasNativeMp3, t]
  );

  const subtitleFormats = useMemo(() => {
    if (!analysisMeta) {
      return [] as MediaFormat[];
    }
    return analysisMeta.formats
      .filter((format) => format.kind === "subtitle" && !format.isDrm)
      .sort((a, b) => a.language?.localeCompare(b.language ?? "") ?? 0);
  }, [analysisMeta]);

  const formatKindLabel = useCallback(
    (format: MediaFormat) => {
      const key = FORMAT_KIND_KEYS[format.kind] ?? FORMAT_KIND_KEYS.other;
      return t(key);
    },
    [t]
  );

  useEffect(() => {
    if (!analysisMeta) {
      setAudioChoices({});
      return;
    }
    const defaults: Record<string, string> = {};
    adaptiveVideoFormats.forEach((video) => {
      const best = pickBestAudio(video, audioFormats);
      if (best) {
        defaults[video.formatId] = best.formatId;
      }
    });
    setAudioChoices(defaults);
  }, [analysisMeta, adaptiveVideoFormats, audioFormats]);

  useEffect(() => {
    setExpertSelection({});
  }, [analysisMeta?.videoId]);

  useEffect(() => {
    if (showFormatModal) {
      setExpertSelection({});
    }
  }, [showFormatModal]);

  useEffect(() => {
    if (!manualAnalyzeFeedback || analysisStatus === "loading") {
      return;
    }
    const timeout = window.setTimeout(() => {
      setManualAnalyzeFeedback(false);
    }, 650);
    return () => {
      window.clearTimeout(timeout);
    };
  }, [analysisStatus, manualAnalyzeFeedback]);

  const handleAnalyze = useCallback(() => {
    if (!draftUrl.trim()) {
      return;
    }
    setManualAnalyzeFeedback(true);
    setAnalysisRefreshToken((value) => value + 1);
  }, [draftUrl]);

  const expertFormatPlans = useMemo(() => {
    const map: Record<string, DownloadPlan | null> = {};
    progressiveFormats.forEach((format) => {
      map[format.formatId] = { format };
    });
    adaptiveVideoFormats.forEach((format) => {
      const audioId = audioChoices[format.formatId];
      map[format.formatId] = audioId ? { format, audioId } : null;
    });
    audioFormats.forEach((format) => {
      map[format.formatId] = { format };
    });
    if (mp3ConversionPlan) {
      map[mp3ConversionPlan.format.formatId] = mp3ConversionPlan;
    }
    return map;
  }, [progressiveFormats, adaptiveVideoFormats, audioFormats, audioChoices, mp3ConversionPlan]);

  const selectedExpertIds = useMemo(() => Object.keys(expertSelection), [expertSelection]);
  const selectedExpertCount = selectedExpertIds.length;
  const hasInvalidSelection = useMemo(
    () => selectedExpertIds.some((id) => !expertFormatPlans[id]),
    [selectedExpertIds, expertFormatPlans]
  );
  const downloadSelectionDisabled = downloadBusy || selectedExpertCount === 0 || hasInvalidSelection;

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
    setDraftUrl("");
    setAnalysisStatus("idle");
    setAnalysisMeta(null);
    setAnalysisError(null);
    setAudioChoices({});
    setSelectedStandardChoice(null);
    notifyAnalysis({ status: "idle", meta: null, error: null, url: "" });
  }, [notifyAnalysis]);

  const standardChoices = useMemo(() => {
    if (!analysisMeta) {
      return [] as StandardChoice[];
    }
    const choices: StandardChoice[] = [];
    const quality = qualityKey;
    const qualityToken = qualityTokens[quality];
    const audioChoice = pickByQuality(audioFormats, quality);

    if (audioChoice) {
      const label =
        describeFormat(audioChoice) ??
        t("downloads.standard.audioFormatFallback", {
          ext: (audioChoice.displayExt ?? audioChoice.containerExt ?? "").toUpperCase()
        });
      choices.push({
        id: `audio-${audioChoice.formatId}`,
        label: t("downloads.standard.audioNativeLabel", { label, quality: qualityToken }),
        plan: { format: audioChoice, formatSelector: audioChoice.formatId },
        kind: "audio"
      });
    }

    const conversionSource = audioChoice ?? audioFormats[0] ?? null;
    const mp3Plan = !hasNativeMp3 ? createMp3ConversionPlan(conversionSource, t) : null;

    if (analysisMeta.kind === "playlist" && !audioChoice) {
      const fallbackPlan = mp3Plan ?? createMp3ConversionPlan(null, t);
      choices.push({
        id: "audio-bestaudio",
        label: t("downloads.standard.audioMp3FallbackLabel", { quality: qualityToken }),
        plan: fallbackPlan,
        kind: "audio"
      });
    } else if (mp3Plan) {
      choices.push({
        id: "audio-mp3-convert",
        label: t("downloads.standard.audioMp3ConversionLabel", { quality: qualityToken }),
        plan: mp3Plan,
        kind: "audio"
      });
    }

    let videoChoice = pickByQuality(progressiveFormats, quality);
    let videoPlan: DownloadPlan | null = null;
    if (videoChoice) {
      videoPlan = { format: videoChoice };
    } else {
      const adaptiveChoice = pickByQuality(adaptiveVideoFormats, quality);
      if (adaptiveChoice) {
        const pairedAudio = pickBestAudio(adaptiveChoice, audioFormats);
        if (pairedAudio) {
          videoChoice = adaptiveChoice;
          videoPlan = { format: adaptiveChoice, audioId: pairedAudio.formatId };
        }
      }
    }

    if (videoChoice && videoPlan) {
      const label =
        describeFormat(videoChoice) ??
        t("downloads.standard.videoFormatFallback", {
          ext: (videoChoice.displayExt ?? videoChoice.containerExt ?? "").toUpperCase()
        });
      choices.push({
        id: `video-${videoChoice.formatId}-${videoPlan.audioId ?? "solo"}`,
        label: t("downloads.standard.videoLabel", { label, quality: qualityToken }),
        plan: videoPlan,
        kind: "video"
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
      return standardChoices[0].id;
    });
  }, [standardChoices]);

  const selectedStandardPlan = useMemo(() => {
    if (!selectedStandardChoice) {
      return null;
    }
    return standardChoices.find((choice) => choice.id === selectedStandardChoice) ?? null;
  }, [standardChoices, selectedStandardChoice]);

  const playlistEntries = useMemo(() => analysisMeta?.playlist?.entries ?? [], [analysisMeta]);
  const playlistEntriesWithKeys = useMemo(
    () => playlistEntries.map((entry, index) => ({ entry, key: getPlaylistEntryKey(entry, index) })),
    [playlistEntries]
  );
  const allPlaylistKeys = useMemo(
    () => playlistEntriesWithKeys.map((item) => item.key),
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

  const formatPlaylistDuration = useCallback((value?: number) => {
    if (!value) {
      return "—";
    }
    const minutes = Math.floor(value / 60);
    const seconds = value % 60;
    return `${minutes}:${String(seconds).padStart(2, "0")}`;
  }, []);

  const buildAudioPlan = useCallback(
    (quality: DownloadQuality): DownloadPlan | null => {
      const audioChoice = pickByQuality(audioFormats, quality);
      if (audioChoice) {
        return { format: audioChoice, formatSelector: audioChoice.formatId };
      }
      const fallbackSource = audioFormats[0] ?? null;
      return createMp3ConversionPlan(fallbackSource, t);
    },
    [audioFormats, t]
  );

  const buildVideoPlan = useCallback(
    (quality: DownloadQuality): DownloadPlan | null => {
      const progressiveChoice = pickByQuality(progressiveFormats, quality);
      if (progressiveChoice) {
        return { format: progressiveChoice };
      }
      const adaptiveChoice = pickByQuality(adaptiveVideoFormats, quality);
      if (adaptiveChoice) {
        const pairedAudio = pickBestAudio(adaptiveChoice, audioFormats);
        if (pairedAudio) {
          return { format: adaptiveChoice, audioId: pairedAudio.formatId };
        }
      }
      if (progressiveFormats.length > 0) {
        return { format: progressiveFormats[0] };
      }
      if (adaptiveVideoFormats.length > 0) {
        const fallbackAudio = pickBestAudio(adaptiveVideoFormats[0], audioFormats);
        if (fallbackAudio) {
          return { format: adaptiveVideoFormats[0], audioId: fallbackAudio.formatId };
        }
      }
      return null;
    },
    [adaptiveVideoFormats, audioFormats, progressiveFormats]
  );

  const handleCreatePlaylistQuick = useCallback(
    async (name: string) => {
      const trimmed = name.trim();
      if (!trimmed) {
        throw new Error(t("downloads.errors.playlistNameRequired"));
      }
      const newId = createPlaylist(trimmed);
      const snapshot = usePlaylistStore.getState().playlists;
      const payload: LibraryPlaylistDTO[] = snapshot.map((playlist) => ({
        id: playlist.id,
        name: playlist.name,
        itemIds: playlist.itemIds,
        createdAt: playlist.createdAt,
        updatedAt: playlist.updatedAt
      }));
      try {
        await saveLibraryPlaylists(payload);
        toast.success(t("downloads.toasts.playlistCreated", { name: trimmed }));
        return { id: newId, name: trimmed };
      } catch (err) {
        removePlaylist(newId);
        const fallback = t("downloads.errors.playlistCreateFailed");
        const message = err instanceof Error ? err.message : fallback;
        toast.error(t("downloads.toasts.playlistCreateErrorTitle"), { description: message });
        throw err instanceof Error ? err : new Error(message);
      }
    },
    [createPlaylist, removePlaylist, t]
  );

  const handlePlaylistAssociation = useCallback(
    async (playlistId: string | null) => {
      const item = playlistDialogItem;
      if (!item) {
        throw new Error(t("downloads.errors.noDownloadSelected"));
      }
      try {
        const response = await setDownloadPlaylist({ id: item.id, playlistId: playlistId ?? null });
        const label = playlistId
          ? response.playlistName ?? playlists.find((playlist) => playlist.id === playlistId)?.name ?? t("downloads.labels.playlist")
          : null;
        toast.success(
          playlistId
            ? t("downloads.toasts.playlistAssociationSuccess", { name: label ?? t("downloads.labels.playlist") })
            : t("downloads.toasts.playlistDissociated")
        );
        const latest = await fetchLibraryPlaylists();
        setPlaylists(latest.map(mapPlaylistDtoToEntry));
        void rescanLibraryInBackground({ force: true });
      } catch (err) {
        console.error("downloads: association playlist failed", err);
        const fallback = t("downloads.errors.playlistAssociationFailed");
        const message = err instanceof Error ? err.message : fallback;
        toast.error(t("downloads.toasts.genericAssociationError"), { description: message });
        throw err instanceof Error ? err : new Error(message);
      }
    },
    [playlistDialogItem, playlists, rescanLibraryInBackground, setPlaylists, t]
  );

  const handleCreateFolder = useCallback(
    async ({ name, kind, path }: { name: string; kind: "audio" | "video" | "mixed"; path: string }) => {
      try {
        const record = await createLibraryFolder({ name, kind, path });
        upsertFolder(record);
        toast.success(t("downloads.toasts.folderCreated", { name: record.name }));
        return record;
      } catch (err) {
        console.error("downloads: folder creation failed", err);
        const fallback = t("downloads.errors.folderCreateFailed");
        const message = err instanceof Error ? err.message : fallback;
        toast.error(t("downloads.toasts.folderCreateErrorTitle"), { description: message });
        throw err instanceof Error ? err : new Error(message);
      }
    },
    [t, upsertFolder]
  );

  const handleFolderAssociation = useCallback(
    async (folderId: string | null) => {
      const item = folderDialogItem;
      if (!item) {
        throw new Error(t("downloads.errors.noDownloadSelected"));
      }
      try {
        const response = await setDownloadFolder({
          id: item.id,
          folderId: folderId ?? null,
          path: item.outPath ?? null,
          kind: item.kind
        });
        if (response.folderId && response.folderName) {
          const rawKind = response.folderKind ?? "mixed";
          const resolvedKind: LibraryFolder["kind"] =
            rawKind === "audio" || rawKind === "video" || rawKind === "mixed" ? rawKind : "mixed";
          const timestamp = new Date().toISOString();
          toast.success(t("downloads.toasts.folderAssociationSuccess", { name: response.folderName }));
          upsertFolder({
            id: response.folderId,
            name: response.folderName,
            path: response.folderPath ?? "",
            kind: resolvedKind,
            createdAt: response.folderCreatedAt ?? timestamp,
            updatedAt: response.folderUpdatedAt ?? timestamp
          });
        } else {
          toast.success(t("downloads.toasts.folderDissociated"));
        }
        void rescanLibraryInBackground({ force: true });
      } catch (err) {
        console.error("downloads: association folder failed", err);
        const fallback = t("downloads.errors.folderAssociationFailed");
        const message = err instanceof Error ? err.message : fallback;
        toast.error(t("downloads.toasts.genericAssociationError"), { description: message });
        throw err instanceof Error ? err : new Error(message);
      }
    },
    [folderDialogItem, rescanLibraryInBackground, t, upsertFolder]
  );

  const handleDownloadFormat = useCallback(
    async (choice: DownloadPlan, metaOverride?: AnalyzeMeta, options?: { allowSameUrl?: boolean }) => {
      const allowSameUrl = options?.allowSameUrl ?? false;
      const normalizedUrl = draftUrl.trim();
      if (!normalizedUrl) {
        toast.error(t("downloads.errors.urlRequired"));
        return;
      }
      const metaToUse = metaOverride ?? analysisMeta;
      if (!metaToUse) {
        toast.error(t("downloads.errors.analysisInProgress"));
        return;
      }

      if (!allowSameUrl) {
        const existing = [...queueItems, ...activeItems].find((item) => {
          const itemUrl = item.meta?.url ?? item.url;
          return itemUrl === normalizedUrl;
        });
        if (existing) {
          toast.info(t("downloads.toasts.alreadyQueued"));
          return;
        }

        const lastEnqueued = lastEnqueuedRef.current;
        if (lastEnqueued && lastEnqueued.url === normalizedUrl) {
          toast.info(t("downloads.toasts.recentlyAdded"));
          return;
        }
      }

      const { format, audioId, formatSelector: planSelector, audioOutputFormat } = choice;
      const isVideo = format.kind === "video" || format.kind === "progressive";
      const isAudio = format.kind === "audio";

      if (format.kind === "video" && !audioId) {
        toast.error(t("downloads.errors.audioTrackRequired"));
        return;
      }

      let formatSelector = planSelector ?? format.formatId;
      if (isVideo && audioId) {
        const baseSelector = planSelector ?? format.formatId;
        formatSelector = baseSelector.includes("+") ? baseSelector : `${baseSelector}+${audioId}`;
      }

      const target = isAudio ? "audio" : "video";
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

        lastEnqueuedRef.current = { id, url: normalizedUrl };
        const playlistCount = metaToUse.kind === "playlist" ? metaToUse.playlist?.entries.length ?? 0 : 0;
        const description = t("downloads.toasts.enqueueDescription", {
          title: metaToUse.title ?? t("downloads.labels.untitled"),
          uploader: metaToUse.uploader ?? t("downloads.labels.unknown")
        });
        toast.success(
          metaToUse.kind === "playlist"
            ? t("downloads.toasts.playlistEnqueued", { count: playlistCount })
            : t("downloads.toasts.downloadEnqueued"),
          { description }
        );

        setPendingSelection(ids[0] ?? id);
        actions.refresh().catch((err) => {
          console.error("downloads: refresh after enqueue failed", err);
        });
        resetAnalysisState();
      } catch (err) {
        const fallback = t("downloads.errors.enqueueFailed");
        const message = err instanceof Error ? err.message : fallback;
        toast.error(message);
      } finally {
        setDownloadBusy(false);
      }
    },
    [actions, activeItems, analysisMeta, draftUrl, queueItems, resetAnalysisState, t]
  );

  const handleDownloadSelectedFormats = useCallback(async () => {
    if (selectedExpertIds.length === 0) {
      toast.error(t("downloads.errors.noFormatSelected"));
      return;
    }
    if (hasInvalidSelection) {
      toast.error(t("downloads.errors.audioTrackRequired"));
      return;
    }
    for (const formatId of selectedExpertIds) {
      const plan = expertFormatPlans[formatId];
      if (plan) {
        await handleDownloadFormat(plan, undefined, { allowSameUrl: true });
      }
    }
    setExpertSelection({});
  }, [selectedExpertIds, hasInvalidSelection, expertFormatPlans, handleDownloadFormat, t]);

  const handleStandardDownload = useCallback(() => {
    if (!selectedStandardPlan) {
      toast.error(t("downloads.errors.noFormatSelected"));
      return;
    }
    handleDownloadFormat(selectedStandardPlan.plan);
  }, [handleDownloadFormat, selectedStandardPlan, t]);

  const currentPlaylistPlan = useMemo(
    () => (playlistTarget === "audio" ? buildAudioPlan(playlistQuality) : buildVideoPlan(playlistQuality)),
    [buildAudioPlan, buildVideoPlan, playlistQuality, playlistTarget]
  );

  const handlePlaylistDownload = useCallback(() => {
    if (!analysisMeta || analysisMeta.kind !== "playlist") {
      toast.error(t("downloads.errors.playlistAnalysisMissing"));
      return;
    }
    if (selectedPlaylistCount === 0) {
      toast.error(t("downloads.errors.playlistSelectionRequired"));
      return;
    }

    const filteredEntries = playlistEntriesWithKeys
      .filter(({ key }) => playlistSelection[key])
      .map(({ entry }) => entry);

    if (filteredEntries.length === 0) {
      toast.error(t("downloads.errors.playlistSelectionRequired"));
      return;
    }

    if (!currentPlaylistPlan) {
      toast.error(t("downloads.errors.noPlanForSelection"));
      return;
    }

    const filteredMeta: AnalyzeMeta = {
      ...analysisMeta,
      playlist: analysisMeta.playlist
        ? {
            ...analysisMeta.playlist,
            entries: filteredEntries,
            count: filteredEntries.length
          }
        : undefined
    };

    handleDownloadFormat(currentPlaylistPlan, filteredMeta);
    setShowPlaylistModal(false);
  }, [
    analysisMeta,
    currentPlaylistPlan,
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
    const stillPresent = [...queueItems, ...activeItems].some((item) => item.id === lastEnqueued.id);
    if (!stillPresent) {
      lastEnqueuedRef.current = null;
    }
  }, [queueItems, activeItems]);

  const handleSelectQueueItem = (item: QueueItem) => {
    onSelectItem(item);
  };

  const formatSections = useMemo(() => {
    if (!analysisMeta || analysisStatus !== "success") {
      return { sections: [] as React.ReactNode[], emptyMessage: null as string | null, totalCount: 0 };
    }
    const nothingAvailable =
      progressiveFormats.length === 0 && adaptiveVideoFormats.length === 0 && audioFormats.length === 0;
    if (nothingAvailable) {
      return {
        sections: [],
        emptyMessage: t("downloads.formats.emptyMessage"),
        totalCount: 0
      };
    }

    const columns = {
      select: t("downloads.playlist.modal.columns.select"),
      type: t("downloads.formats.columns.type"),
      details: t("downloads.formats.columns.details"),
      rate: t("downloads.formats.columns.rate"),
      size: t("downloads.formats.columns.size"),
      action: t("downloads.formats.columns.action")
    };
    const processingLabel = t("common.states.processing");
    const downloadLabel = t("common.actions.download");
    const progressiveTitle = t("downloads.formats.progressive.title");
    const progressiveDescription = t("downloads.formats.progressive.description");
    const adaptiveTitle = t("downloads.formats.adaptive.title");
    const adaptiveDescription = t("downloads.formats.adaptive.description");
    const audioTitle = t("downloads.formats.audio.title");
    const audioDescription = t("downloads.formats.audio.description");
    const associatedLabel = t("downloads.formats.audio.associatedLabel");
    const noAudioAvailable = t("downloads.formats.audio.noAudioAvailable");

    let totalCount = 0;

    const renderRow = (format: MediaFormat, action: React.ReactNode, extra?: React.ReactNode) => {
      const plan = expertFormatPlans[format.formatId] ?? null;
      const checked = Boolean(expertSelection[format.formatId]);
      const selectionDisabled = plan === null;
      return (
        <tr key={format.formatId} className="border-t border-white/10 bg-white/5">
          <td className="px-3 py-2 align-middle">
            <input
              type="checkbox"
              checked={checked}
              onChange={(event) => toggleExpertFormat(format.formatId, event.target.checked)}
              disabled={selectionDisabled}
              className="h-4 w-4 rounded border-emerald/40 text-emerald focus:ring-emerald/40"
              aria-label={`${columns.select} ${describeFormat(format) || format.formatId}`}
            />
          </td>
          <td className="px-3 py-2 text-sm text-ink/80">{formatKindLabel(format)}</td>
          <td className="px-3 py-2">
            <p className="text-sm font-semibold text-ink">{describeFormat(format) || format.formatId}</p>
            <div className="space-x-2 text-xs text-ink/60">
              {formatResolution(format) ? <span>{formatResolution(format)}</span> : null}
              {format.videoCodec ? <span>{format.videoCodec.toUpperCase()}</span> : null}
              {format.audioCodec ? <span>{format.audioCodec.toUpperCase()}</span> : null}
              {format.dynamicRange ? <span>{format.dynamicRange.toUpperCase()}</span> : null}
            </div>
            {format.formatNote ? <p className="text-[11px] text-ink/50">{format.formatNote}</p> : null}
            {extra}
          </td>
          <td className="px-3 py-2 text-sm text-ink/70">
            {humanizeBitrate(format.kind === "audio" ? format.abr ?? format.tbr : format.tbr) || "—"}
          </td>
          <td className="px-3 py-2 text-sm text-ink/70">
            {humanizeBytes(format.filesize ?? format.filesizeApprox) || "—"}
          </td>
          <td className="px-3 py-2 text-right">{action}</td>
        </tr>
      );
    };

    const sections: React.ReactNode[] = [];

    if (progressiveFormats.length > 0) {
      totalCount += progressiveFormats.length;
      sections.push(
        <section key="progressive" className="space-y-2">
          <header className="flex items-center justify-between">
            <h4 className="text-sm font-semibold text-ink">{progressiveTitle}</h4>
            <span className="text-xs text-ink/60">{progressiveDescription}</span>
          </header>
          <div className="overflow-hidden rounded-2xl border border-white/10">
            <table className="min-w-full bg-white/5 text-sm text-ink">
              <thead className="bg-black/10 text-xs uppercase text-ink/60">
                <tr>
                  <th className="w-12 px-3 py-2 text-left">{columns.select}</th>
                  <th className="px-3 py-2 text-left">{columns.type}</th>
                  <th className="px-3 py-2 text-left">{columns.details}</th>
                  <th className="px-3 py-2 text-left">{columns.rate}</th>
                  <th className="px-3 py-2 text-left">{columns.size}</th>
                  <th className="px-3 py-2 text-right">{columns.action}</th>
                </tr>
              </thead>
              <tbody>
                {progressiveFormats.map((format) =>
                  renderRow(
                    format,
                    <button
                      type="button"
                      disabled={downloadBusy}
                      onClick={() => handleDownloadFormat({ format })}
                      className={cn(
                        "rounded-full bg-emerald px-3 py-1 text-xs font-semibold text-white transition",
                        downloadBusy && "opacity-50"
                      )}
                    >
                      {downloadBusy ? processingLabel : downloadLabel}
                    </button>
                  )
                )}
              </tbody>
            </table>
          </div>
        </section>
      );
    }

    if (adaptiveVideoFormats.length > 0) {
      totalCount += adaptiveVideoFormats.length;
      sections.push(
        <section key="adaptive" className="space-y-2">
          <header className="flex items-center justify-between">
            <h4 className="text-sm font-semibold text-ink">{adaptiveTitle}</h4>
            <span className="text-xs text-ink/60">{adaptiveDescription}</span>
          </header>
          <div className="overflow-hidden rounded-2xl border border-white/10">
            <table className="min-w-full bg-white/5 text-sm text-ink">
              <thead className="bg-black/10 text-xs uppercase text-ink/60">
                <tr>
                  <th className="w-12 px-3 py-2 text-left">{columns.select}</th>
                  <th className="px-3 py-2 text-left">{columns.type}</th>
                  <th className="px-3 py-2 text-left">{columns.details}</th>
                  <th className="px-3 py-2 text-left">{columns.rate}</th>
                  <th className="px-3 py-2 text-left">{columns.size}</th>
                  <th className="px-3 py-2 text-right">{columns.action}</th>
                </tr>
              </thead>
              <tbody>
                {adaptiveVideoFormats.map((format) => {
                  const audioId = audioChoices[format.formatId];
                  const hasAudioOptions = audioFormats.length > 0;
                  const audioSelect = hasAudioOptions ? (
                    <div className="mt-2 text-xs text-ink/70">
                      <label className="mr-2 font-semibold text-ink">{associatedLabel}</label>
                      <select
                        value={audioId ?? ""}
                        onChange={(event) =>
                          setAudioChoices((prev) => ({ ...prev, [format.formatId]: event.target.value }))
                        }
                        className="rounded-md border border-emerald/20 bg-white px-2 py-1 text-xs text-ink focus:border-emerald/40 focus:outline-none focus:ring-2 focus:ring-emerald/20"
                      >
                        {audioFormats.map((audio) => (
                          <option key={audio.formatId} value={audio.formatId}>
                            {describeFormat(audio) || audio.formatId}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <p className="mt-2 text-[11px] text-red-500">{noAudioAvailable}</p>
                  );

                  return renderRow(
                    format,
                    <button
                      type="button"
                      disabled={downloadBusy || !audioId}
                      onClick={() => handleDownloadFormat({ format, audioId })}
                      className={cn(
                        "rounded-full bg-emerald px-3 py-1 text-xs font-semibold text-white transition",
                        (downloadBusy || !audioId) && "opacity-50"
                      )}
                    >
                      {downloadBusy ? processingLabel : downloadLabel}
                    </button>,
                    audioSelect
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      );
    }

    if (audioFormats.length > 0) {
      const includeMp3Conversion = !hasNativeMp3 && Boolean(mp3ConversionPlan);
      totalCount += audioFormats.length + (includeMp3Conversion ? 1 : 0);
      sections.push(
        <section key="audio" className="space-y-2">
          <header className="flex items-center justify-between">
            <h4 className="text-sm font-semibold text-ink">{audioTitle}</h4>
            <span className="text-xs text-ink/60">{audioDescription}</span>
          </header>
          <div className="overflow-hidden rounded-2xl border border-white/10">
            <table className="min-w-full bg-white/5 text-sm text-ink">
              <thead className="bg-black/10 text-xs uppercase text-ink/60">
                <tr>
                  <th className="w-12 px-3 py-2 text-left">{columns.select}</th>
                  <th className="px-3 py-2 text-left">{columns.type}</th>
                  <th className="px-3 py-2 text-left">{columns.details}</th>
                  <th className="px-3 py-2 text-left">{columns.rate}</th>
                  <th className="px-3 py-2 text-left">{columns.size}</th>
                  <th className="px-3 py-2 text-right">{columns.action}</th>
                </tr>
              </thead>
              <tbody>
                {audioFormats.map((format) =>
                  renderRow(
                    format,
                    <button
                      type="button"
                      disabled={downloadBusy}
                      onClick={() => handleDownloadFormat({ format })}
                      className={cn(
                        "rounded-full bg-emerald px-3 py-1 text-xs font-semibold text-white transition",
                        downloadBusy && "opacity-50"
                      )}
                    >
                      {downloadBusy ? processingLabel : downloadLabel}
                    </button>
                  )
                )}
                {includeMp3Conversion && mp3ConversionPlan
                  ? renderRow(
                      mp3ConversionPlan.format,
                      <button
                        type="button"
                        disabled={downloadBusy}
                        onClick={() => handleDownloadFormat(mp3ConversionPlan)}
                        className={cn(
                          "rounded-full bg-emerald px-3 py-1 text-xs font-semibold text-white transition",
                          downloadBusy && "opacity-50"
                        )}
                      >
                        {downloadBusy ? processingLabel : t("downloads.formats.audio.downloadMp3")}
                      </button>,
                      <p className="mt-2 text-[11px] text-ink/60">{t("downloads.formats.audio.mp3Hint")}</p>
                    )
                  : null}
              </tbody>
            </table>
          </div>
        </section>
      );
    }

    if (subtitleFormats.length > 0) {
      sections.push(
        <section
          key="subtitles"
          className="space-y-1 rounded-2xl border border-dashed border-emerald/30 bg-mint/10 p-3 text-xs text-ink/70"
        >
          <p className="font-semibold text-ink">{t("downloads.formats.subtitles.title")}</p>
          <ul className="list-inside list-disc space-y-1">
            {subtitleFormats.map((format) => (
              <li key={format.formatId}>
                {format.language?.toUpperCase() ?? t("downloads.formats.subtitles.unknownLanguage")} ·{" "}
                {(format.displayExt ?? format.containerExt ?? "SUB").toUpperCase()}
              </li>
            ))}
          </ul>
          <p className="text-[11px] text-ink/50">{t("downloads.formats.subtitles.notice")}</p>
        </section>
      );
    }

    return { sections, emptyMessage: null as string | null, totalCount };
  }, [
    analysisMeta,
    analysisStatus,
    progressiveFormats,
    adaptiveVideoFormats,
    audioFormats,
    subtitleFormats,
    downloadBusy,
    audioChoices,
    expertFormatPlans,
    expertSelection,
    handleDownloadFormat,
    hasNativeMp3,
    mp3ConversionPlan,
    t,
    toggleExpertFormat,
    formatKindLabel
  ]);

  const hasExpertFormats = formatSections.sections.length > 0;
  const totalExpertFormats = formatSections.totalCount;
  const allowStandardControls = isStandardMode && analysisStatus === "success" && !isPlaylist;
  const standardChoiceOptions = standardChoices.map((choice) => ({ id: choice.id, label: choice.label }));
  const expertModalDisabled = Boolean(formatSections.emptyMessage) || !hasExpertFormats;

  useEffect(() => {
    if (analysisStatus !== "success") {
      lastModalMetaRef.current = null;
      setShowFormatModal(false);
      setShowPlaylistModal(false);
      setPlaylistSelection({});
      setPlaylistTarget("audio");
      setPlaylistQuality(qualityKey);
      return;
    }

    if (isPlaylist) {
      if (analysisMeta?.playlist) {
        const initialSelection: Record<string, boolean> = {};
        analysisMeta.playlist.entries.forEach((entry, index) => {
          const key = getPlaylistEntryKey(entry, index);
          initialSelection[key] = true;
        });
        setPlaylistSelection(initialSelection);
      }
      setPlaylistTarget("audio");
      setPlaylistQuality(qualityKey);
      setShowPlaylistModal(true);
      setShowFormatModal(false);
      lastModalMetaRef.current = analysisMeta?.videoId ?? null;
      return;
    }

    if (downloadMode === "expert" && analysisMeta && hasExpertFormats) {
      if (lastModalMetaRef.current !== analysisMeta.videoId) {
        setShowFormatModal(true);
        lastModalMetaRef.current = analysisMeta.videoId;
      }
    }
  }, [analysisStatus, analysisMeta, downloadMode, hasExpertFormats, isPlaylist, qualityKey]);

  const showDownloadsSupplement =
    Boolean(selectedItem) ||
    analysisStatus === "success" ||
    analysisStatus === "error";

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-hidden pr-1">
      <section className="shrink-0 flex flex-col gap-3 rounded-[24px] border border-white/45 bg-[linear-gradient(180deg,rgba(255,255,255,0.85),rgba(248,243,231,0.72))] p-3.5 shadow-card">
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center overflow-hidden rounded-full border border-emerald/15 bg-white/85 p-1">
                <button
                  type="button"
                  onClick={() => setDownloadMode("standard")}
                  className={cn(
                    "rounded-full px-4 py-2 text-sm font-semibold transition",
                    isStandardMode
                      ? "bg-emerald text-white"
                      : "text-emerald hover:bg-mint/40"
                  )}
                >
                  {t("downloads.page.mode.standard")}
                </button>
                {!isPlaylist ? (
                  <button
                    type="button"
                    onClick={() => setDownloadMode("expert")}
                    className={cn(
                      "rounded-full px-4 py-2 text-sm font-semibold transition",
                      !isStandardMode
                        ? "bg-emerald text-white"
                        : "text-emerald hover:bg-mint/40"
                    )}
                  >
                    {t("downloads.page.mode.expert")}
                    </button>
                  ) : null}
          </div>
          <button
            type="button"
            onClick={() => setShowSupportModal(true)}
            className="inline-flex items-center justify-center rounded-full border border-emerald/18 bg-white/80 px-4 py-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-emerald transition hover:border-emerald/35 hover:bg-mint/25"
          >
            {t("downloads.page.supportButton")}
          </button>
        </div>

        <PasteBar
          value={draftUrl}
          analyzing={analysisStatus === "loading" || manualAnalyzeFeedback}
          downloadBusy={downloadBusy}
          onValueChange={setDraftUrl}
          onAnalyze={handleAnalyze}
          showStandardControls={allowStandardControls}
          standardChoices={standardChoiceOptions}
          selectedStandardChoice={selectedStandardChoice}
          onSelectStandardChoice={(id) => setSelectedStandardChoice(id)}
          onStandardDownload={handleStandardDownload}
          standardDisabled={downloadBusy || !selectedStandardPlan}
          showExpertButton={!isPlaylist && downloadMode === "expert" && analysisStatus === "success"}
          expertDisabled={expertModalDisabled}
          onExpertClick={() => setShowFormatModal(true)}
          showPlaylistButton={isPlaylist && analysisStatus === "success"}
          onOpenPlaylist={() => setShowPlaylistModal(true)}
        />

        {isPlaylist ? (
          <div className="flex items-center gap-2 rounded-[22px] border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 shadow-innerSoft">
            <AlertTriangle className="h-4 w-4 text-amber-500" />
            <span>{t("downloads.playlist.banner")}</span>
          </div>
        ) : null}

        {analysisStatus === "error" && analysisError ? (
          <div className="rounded-[22px] border border-coral/30 bg-coral/10 px-4 py-3 text-sm text-coral">
            {analysisError}
          </div>
        ) : null}

        {error ? (
          <div className="rounded-[22px] border border-coral/30 bg-coral/10 px-4 py-3 text-sm text-coral">
            {error}
          </div>
        ) : null}
      </section>

      <div
        className={cn(
          "grid min-h-0 flex-1 gap-4 overflow-hidden",
          showDownloadsSupplement
            ? "xl:grid-cols-[minmax(0,1fr)_320px]"
            : "grid-cols-1"
        )}
      >
        <section className="flex h-full min-h-[360px] flex-col overflow-hidden rounded-[24px] border border-white/45 bg-[var(--surface-1)] p-4 shadow-card">
          <div className="flex flex-col gap-3 border-b border-emerald/10 pb-3 lg:flex-row lg:items-center lg:justify-between">
            <h3 className="text-xl font-semibold text-ink">
              {t("downloads.queue.heading")}
            </h3>

            <div className="flex flex-wrap gap-2">
              {queueFilters.map((filter) => (
                <button
                  key={filter.id}
                  type="button"
                  onClick={() => setQueueFilter(filter.id)}
                  className={cn(
                    "inline-flex items-center gap-2 rounded-full border px-4 py-2 text-sm font-semibold transition",
                    queueFilter === filter.id
                      ? "border-emerald bg-emerald text-white"
                      : "border-emerald/15 bg-white/80 text-emerald hover:border-emerald/35 hover:bg-mint/25"
                  )}
                >
                  <span>{filter.label}</span>
                  <span
                    className={cn(
                      "rounded-full px-2 py-0.5 text-[11px] font-bold",
                      queueFilter === filter.id
                        ? "bg-white/18 text-white"
                        : "bg-emerald/10 text-emerald"
                    )}
                  >
                    {filter.count}
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div className="mt-4 min-h-0 flex-1 overflow-hidden">
            <QueueList
              items={timelineItems}
              activeFilter={queueFilter}
              loading={loading}
              selectedId={selectedItem?.id ?? null}
              onSelect={handleSelectQueueItem}
              onPause={actions.pause}
              onResume={actions.resume}
              onCancel={actions.cancel}
              onClean={(id) => actions.remove(id)}
              onCleanAll={async () => {
                await Promise.all(completedItems.map((item) => actions.remove(item.id)));
                actions.refresh().catch((err) => {
                  console.error("downloads: refresh after clean all failed", err);
                });
              }}
              onRequestPlaylist={openPlaylistDialog}
              onRequestFolder={openFolderDialog}
            />
          </div>
        </section>

        {showDownloadsSupplement ? (
          <div className="hidden min-h-0 xl:block">
          <DetailPane
            item={selectedItem}
            analysis={{
              status: analysisStatus,
              meta: analysisMeta,
              error: analysisError,
              url: draftUrl.trim()
            }}
          />
        </div>
        ) : null}
      </div>

      {showDownloadsSupplement ? (
        <div className="xl:hidden">
        <DetailPane
          item={selectedItem}
          analysis={{
            status: analysisStatus,
            meta: analysisMeta,
            error: analysisError,
            url: draftUrl.trim()
          }}
        />
        </div>
      ) : null}

      <PlatformSupportModal open={showSupportModal} onOpenChange={setShowSupportModal} />

      <Dialog.Root open={showFormatModal} onOpenChange={setShowFormatModal}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-40 bg-black/25 backdrop-blur-sm" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-full max-w-5xl -translate-x-1/2 -translate-y-1/2 rounded-[32px] bg-white p-6 shadow-2xl focus:outline-none">
            <header className="flex items-start justify-between gap-4">
              <div>
                <Dialog.Title className="text-2xl font-semibold text-ink">
                  {t("downloads.expertModal.title")}
                </Dialog.Title>
                <Dialog.Description className="text-sm text-ink/60">
                  {t("downloads.expertModal.description")}
                </Dialog.Description>
              </div>
              <Dialog.Close
                className="rounded-full bg-mint/30 p-2 text-emerald transition hover:bg-mint/50"
                aria-label={t("common.actions.close")}
              >
                <X className="h-4 w-4" strokeWidth={2.5} />
              </Dialog.Close>
            </header>
            <div className="mt-5 space-y-4">
              {formatSections.emptyMessage ? (
                <p className="rounded-2xl border border-dashed border-emerald/30 bg-mint/10 px-4 py-6 text-sm text-emerald/70">
                  {formatSections.emptyMessage}
                </p>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald/20 bg-mint/10 px-4 py-3">
                    <div className="flex flex-wrap items-center gap-3 text-sm text-ink/70">
                      <span className="font-semibold text-ink">
                        {t("downloads.playlist.modal.selectionCount", {
                          selected: selectedExpertCount,
                          total: totalExpertFormats
                        })}
                      </span>
                      <button
                        type="button"
                        onClick={selectAllFormats}
                        className="inline-flex items-center gap-2 rounded-full border border-emerald/25 bg-mint/30 px-3 py-1 text-xs font-semibold text-emerald transition hover:bg-mint/50"
                      >
                        <Check className="h-3 w-3" />
                        {t("common.actions.selectAll")}
                      </button>
                      <button
                        type="button"
                        onClick={deselectAllFormats}
                        className="inline-flex items-center gap-2 rounded-full border border-emerald/25 bg-white px-3 py-1 text-xs font-semibold text-emerald transition hover:bg-mint/30"
                      >
                        {t("common.actions.deselectAll")}
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={handleDownloadSelectedFormats}
                      disabled={downloadSelectionDisabled}
                      className={cn(
                        "inline-flex items-center justify-center gap-2 rounded-2xl bg-emerald px-5 py-2 text-sm font-semibold text-white transition",
                        downloadSelectionDisabled && "cursor-not-allowed opacity-50"
                      )}
                    >
                      {downloadBusy ? t("common.states.processing") : t("downloads.playlist.modal.downloadSelection")}
                    </button>
                  </div>
                  <div className="max-h-[65vh] overflow-y-auto pr-2">
                    <div className="space-y-5">{formatSections.sections}</div>
                  </div>
                </>
              )}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={showPlaylistModal} onOpenChange={setShowPlaylistModal}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-40 bg-black/20 backdrop-blur-sm" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-full max-w-5xl -translate-x-1/2 -translate-y-1/2 rounded-[32px] bg-white p-6 shadow-2xl focus:outline-none">
            <header className="flex items-start justify-between gap-4">
              <div>
                <Dialog.Title className="text-2xl font-semibold text-ink">
                  {t("downloads.playlist.modal.title")}
                </Dialog.Title>
                <Dialog.Description className="flex flex-wrap items-center gap-4 text-sm text-ink/60">
                  <span>
                    {t("downloads.playlist.modal.targetLabel")}
                    <select
                      value={playlistTarget}
                      onChange={(event) => setPlaylistTarget(event.target.value as "audio" | "video")}
                      className="ml-2 rounded-full border border-emerald/30 bg-white px-3 py-1 text-xs font-semibold text-emerald focus:outline-none focus:ring-2 focus:ring-emerald/30"
                    >
                      <option value="audio">{t("common.labels.audio")}</option>
                      <option value="video">{t("common.labels.video")}</option>
                    </select>
                  </span>
                  <span>
                    {t("downloads.playlist.modal.qualityLabel")}
                    <select
                      value={playlistQuality}
                      onChange={(event) => setPlaylistQuality(event.target.value as DownloadQuality)}
                      className="ml-2 rounded-full border border-emerald/30 bg-white px-3 py-1 text-xs font-semibold text-emerald focus:outline-none focus:ring-2 focus:ring-emerald/30"
                    >
                      <option value="high">{qualityLabels.high}</option>
                      <option value="medium">{qualityLabels.medium}</option>
                      <option value="low">{qualityLabels.low}</option>
                    </select>
                  </span>
                  <span>
                    {t("downloads.playlist.modal.selectionCount", {
                      selected: selectedPlaylistCount,
                      total: allPlaylistKeys.length
                    })}
                  </span>
                </Dialog.Description>
              </div>
              <Dialog.Close
                className="rounded-full bg-mint/30 p-2 text-emerald transition hover:bg-mint/50"
                aria-label={t("common.actions.close")}
              >
                <X className="h-4 w-4" strokeWidth={2.5} />
              </Dialog.Close>
            </header>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm text-ink/70">
                <button
                  type="button"
                  onClick={selectAllPlaylist}
                  className="inline-flex items-center gap-2 rounded-full border border-emerald/25 bg-mint/30 px-3 py-1 text-xs font-semibold text-emerald transition hover:bg-mint/50"
                >
                  <Check className="h-3 w-3" /> {t("downloads.playlist.modal.selectAll")}
                </button>
                <button
                  type="button"
                  onClick={deselectAllPlaylist}
                  className="inline-flex items-center gap-2 rounded-full border border-emerald/25 bg-white px-3 py-1 text-xs font-semibold text-emerald transition hover:bg-mint/30"
                >
                  {t("downloads.playlist.modal.deselectAll")}
                </button>
              </div>
              <button
                type="button"
                onClick={handlePlaylistDownload}
                disabled={downloadBusy || selectedPlaylistCount === 0 || !currentPlaylistPlan}
                className={cn(
                  "inline-flex items-center justify-center gap-2 rounded-2xl bg-emerald px-5 py-2 text-sm font-semibold text-white transition",
                  (downloadBusy || selectedPlaylistCount === 0 || !currentPlaylistPlan) && "cursor-not-allowed opacity-50"
                )}
              >
                {downloadBusy ? t("common.states.processing") : t("downloads.playlist.modal.downloadSelection")}
              </button>
            </div>

            <div className="mt-5 max-h-[60vh] overflow-y-auto rounded-2xl border border-white/20">
              <table className="min-w-full table-fixed bg-white/5 text-sm text-ink">
                <thead className="bg-black/5 text-xs font-semibold uppercase text-ink/60">
                  <tr>
                    <th className="w-12 px-3 py-2 text-left">{t("downloads.playlist.modal.columns.select")}</th>
                    <th className="w-[55%] px-3 py-2 text-left">{t("downloads.playlist.modal.columns.title")}</th>
                    <th className="w-[23%] px-3 py-2 text-left">{t("downloads.playlist.modal.columns.uploader")}</th>
                    <th className="w-[15%] px-3 py-2 text-left">{t("downloads.playlist.modal.columns.duration")}</th>
                  </tr>
                </thead>
                <tbody>
                  {playlistEntriesWithKeys.map(({ entry, key }) => {
                    const checked = playlistSelection[key] ?? true;
                    return (
                      <tr key={key} className="border-t border-white/10 bg-white/5">
                        <td className="px-3 py-2 align-middle">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(event) => togglePlaylistEntry(key, event.target.checked)}
                            className="h-4 w-4 rounded border-emerald/40 text-emerald focus:ring-emerald/40"
                          />
                        </td>
                        <td className="px-3 py-2 align-middle text-sm font-semibold text-ink">
                          <p>{entry.title ?? t("downloads.labels.untitled")}</p>
                        </td>
                        <td className="px-3 py-2 align-middle text-sm text-ink/70">
                          {entry.uploader ?? t("downloads.labels.unknown")}
                        </td>
                        <td className="px-3 py-2 align-middle text-xs text-ink/60">
                          {formatPlaylistDuration(entry.duration)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <PlaylistAssociationDialog
        open={playlistDialogItem !== null}
        onOpenChange={(value) => {
          if (!value) {
            setPlaylistDialogItem(null);
          }
        }}
        playlists={playlists}
        currentPlaylistId={playlistDialogItem?.playlistId ?? null}
        itemTitle={playlistDialogItem?.meta?.title ?? playlistDialogItem?.url}
        onConfirm={handlePlaylistAssociation}
        onCreate={handleCreatePlaylistQuick}
      />

      <FolderAssociationDialog
        open={folderDialogItem !== null}
        onOpenChange={(value) => {
          if (!value) {
            setFolderDialogItem(null);
          }
        }}
        folders={folders}
        currentFolderId={folderDialogItem?.folderId ?? null}
        itemTitle={folderDialogItem?.meta?.title ?? folderDialogItem?.url}
        itemKind={folderDialogItem?.kind ?? "audio"}
        defaultPaths={defaultPaths}
        onConfirm={handleFolderAssociation}
        onCreate={handleCreateFolder}
      />
    </div>
  );
}
