
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { AlertTriangle, Check, X } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/cn";
import { PasteBar } from "./PasteBar";
import { QueueList } from "./QueueList";
import { enqueueDownloadRequest, useDownloadsState } from "./state";
import type { QueueItem, AnalyzeMeta, AnalysisStatus } from "./types";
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

const QUALITY_BADGE_LABEL: Record<"low" | "medium" | "high", string> = {
  low: "Faible",
  medium: "Moyenne",
  high: "Élevée"
};

const formatTypeLabel = (format: MediaFormat) => {
  switch (format.kind) {
    case "progressive":
      return "Progressif";
    case "video":
      return "Vidéo";
    case "audio":
      return "Audio";
    case "subtitle":
      return "Sous-titre";
    default:
      return "Autre";
  }
};

const getFormatExtension = (format: MediaFormat) =>
  (format.displayExt ?? format.containerExt ?? "").toLowerCase();

const createMp3ConversionPlan = (source: MediaFormat | null): DownloadPlan => {
  const reference = source ? describeFormat(source) || source.formatId : "la meilleure piste audio disponible";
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
      formatNote: `Conversion depuis ${reference}`
    },
    formatSelector: source?.formatId ?? "bestaudio/best",
    audioOutputFormat: "mp3",
    isConversion: true
  };
};

export function DownloadsPage({ selectedItem, onSelectItem, onAnalysisMetaChange }: DownloadsPageProps) {
  const downloadQuality = usePreferencesStore((state) => state.downloadQuality);
  const qualityKey = (downloadQuality in QUALITY_BADGE_LABEL ? downloadQuality : "high") as keyof typeof QUALITY_BADGE_LABEL;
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
  const [pendingSelection, setPendingSelection] = useState<string | null>(null);
  const [showSupportModal, setShowSupportModal] = useState(false);
  const [audioChoices, setAudioChoices] = useState<Record<string, string>>({});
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
  const [playlistDialogItem, setPlaylistDialogItem] = useState<QueueItem | null>(null);
  const [folderDialogItem, setFolderDialogItem] = useState<QueueItem | null>(null);
  const [defaultPaths, setDefaultPaths] = useState<DefaultDownloadPaths | null>(null);
  const { queueItems, activeItems, completedItems, loading, error, actions } = useDownloadsState("createdAt");
  const lastEnqueuedRef = useRef<{ id: string; url: string } | null>(null);
  const latestAnalysisRef = useRef(0);
  const lastModalMetaRef = useRef<string | null>(null);
  const isStandardMode = downloadMode === "standard";
  const isPlaylist = analysisMeta?.kind === "playlist";

  const allItems = useMemo(() => [...queueItems, ...activeItems], [queueItems, activeItems]);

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
        const message = err instanceof Error ? err.message : "Analyse impossible";
        setAnalysisStatus("error");
        setAnalysisMeta(null);
        setAnalysisError(message);
        setAudioChoices({});
        notifyAnalysis({ status: "error", meta: null, error: message, url: normalizedUrl });
      });
  }, [draftUrl, notifyAnalysis, pendingSelection]);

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
    () => (!hasNativeMp3 ? createMp3ConversionPlan(audioFormats[0] ?? null) : null),
    [audioFormats, hasNativeMp3]
  );

  const subtitleFormats = useMemo(() => {
    if (!analysisMeta) {
      return [] as MediaFormat[];
    }
    return analysisMeta.formats
      .filter((format) => format.kind === "subtitle" && !format.isDrm)
      .sort((a, b) => a.language?.localeCompare(b.language ?? "") ?? 0);
  }, [analysisMeta]);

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
    const qualityText = QUALITY_BADGE_LABEL[quality].toLowerCase();
    const audioChoice = pickByQuality(audioFormats, quality);

    if (audioChoice) {
      const label =
        describeFormat(audioChoice) ??
        `Audio ${audioChoice.displayExt?.toUpperCase() ?? audioChoice.containerExt?.toUpperCase() ?? ""}`;
      choices.push({
        id: `audio-${audioChoice.formatId}`,
        label: `Audio (${label}, qualité ${qualityText})`,
        plan: { format: audioChoice, formatSelector: audioChoice.formatId },
        kind: "audio"
      });
    }

    const conversionSource = audioChoice ?? audioFormats[0] ?? null;
    const mp3Plan = !hasNativeMp3 ? createMp3ConversionPlan(conversionSource) : null;

    if (analysisMeta.kind === "playlist" && !audioChoice) {
      const fallbackPlan = mp3Plan ?? createMp3ConversionPlan(null);
      choices.push({
        id: "audio-bestaudio",
        label: `Audio MP3 (conversion, qualité ${qualityText})`,
        plan: fallbackPlan,
        kind: "audio"
      });
    } else if (mp3Plan) {
      choices.push({
        id: "audio-mp3-convert",
        label: `Audio MP3 (conversion, qualité ${qualityText})`,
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
        `Vidéo ${videoChoice.displayExt?.toUpperCase() ?? videoChoice.containerExt?.toUpperCase() ?? ""}`;
      choices.push({
        id: `video-${videoChoice.formatId}-${videoPlan.audioId ?? "solo"}`,
        label: `Vidéo (${label}, qualité ${qualityText})`,
        plan: videoPlan,
        kind: "video"
      });
    }

    return choices;
  }, [analysisMeta, audioFormats, progressiveFormats, adaptiveVideoFormats, hasNativeMp3, qualityKey]);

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
  const allPlaylistKeys = useMemo(
    () => playlistEntries.map((entry) => entry.videoId ?? entry.url),
    [playlistEntries]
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
      return createMp3ConversionPlan(fallbackSource);
    },
    [audioFormats]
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
        throw new Error("Nom de playlist requis.");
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
        toast.success(`Playlist ${trimmed} créée`);
        return { id: newId, name: trimmed };
      } catch (err) {
        removePlaylist(newId);
        const message = err instanceof Error ? err.message : "Création de la playlist impossible.";
        toast.error("Impossible de créer la playlist", { description: message });
        throw err instanceof Error ? err : new Error(message);
      }
    },
    [createPlaylist, removePlaylist]
  );

  const handlePlaylistAssociation = useCallback(
    async (playlistId: string | null) => {
      const item = playlistDialogItem;
      if (!item) {
        throw new Error("Aucun téléchargement sélectionné.");
      }
      try {
        const response = await setDownloadPlaylist({ id: item.id, playlistId: playlistId ?? null });
        const label = playlistId
          ? response.playlistName ?? playlists.find((playlist) => playlist.id === playlistId)?.name ?? "Playlist"
          : null;
        toast.success(playlistId ? `Associé à la playlist ${label}` : "Playlist dissociée");
        const latest = await fetchLibraryPlaylists();
        setPlaylists(latest.map(mapPlaylistDtoToEntry));
      } catch (err) {
        console.error("downloads: association playlist failed", err);
        const message = err instanceof Error ? err.message : "Association playlist impossible.";
        toast.error("Association impossible", { description: message });
        throw err instanceof Error ? err : new Error(message);
      }
    },
    [playlistDialogItem, playlists, setPlaylists]
  );

  const handleCreateFolder = useCallback(
    async ({ name, kind, path }: { name: string; kind: "audio" | "video" | "mixed"; path: string }) => {
      try {
        const record = await createLibraryFolder({ name, kind, path });
        upsertFolder(record);
        toast.success(`Dossier ${record.name} prêt`);
        return record;
      } catch (err) {
        console.error("downloads: folder creation failed", err);
        const message = err instanceof Error ? err.message : "Création du dossier impossible.";
        toast.error("Impossible de créer le dossier", { description: message });
        throw err instanceof Error ? err : new Error(message);
      }
    },
    [upsertFolder]
  );

  const handleFolderAssociation = useCallback(
    async (folderId: string | null) => {
      const item = folderDialogItem;
      if (!item) {
        throw new Error("Aucun téléchargement sélectionné.");
      }
      try {
        const response = await setDownloadFolder({ id: item.id, folderId: folderId ?? null });
        if (response.folderId && response.folderName) {
          const rawKind = response.folderKind ?? "mixed";
          const resolvedKind: LibraryFolder["kind"] =
            rawKind === "audio" || rawKind === "video" || rawKind === "mixed" ? rawKind : "mixed";
          const timestamp = new Date().toISOString();
          toast.success(`Associé au dossier ${response.folderName}`);
          upsertFolder({
            id: response.folderId,
            name: response.folderName,
            path: response.folderPath ?? "",
            kind: resolvedKind,
            createdAt: response.folderCreatedAt ?? timestamp,
            updatedAt: response.folderUpdatedAt ?? timestamp
          });
        } else {
          toast.success("Dossier dissocié");
        }
      } catch (err) {
        console.error("downloads: association folder failed", err);
        const message = err instanceof Error ? err.message : "Association dossier impossible.";
        toast.error("Association impossible", { description: message });
        throw err instanceof Error ? err : new Error(message);
      }
    },
    [folderDialogItem, upsertFolder]
  );

  const handleDownloadFormat = useCallback(
    async (choice: DownloadPlan, metaOverride?: AnalyzeMeta) => {
      const normalizedUrl = draftUrl.trim();
      if (!normalizedUrl) {
        toast.error("Collez une URL avant de lancer le téléchargement.");
        return;
      }
      const metaToUse = metaOverride ?? analysisMeta;
      if (!metaToUse) {
        toast.error("Analyse en cours. Veuillez patienter.");
        return;
      }

      const existing = [...queueItems, ...activeItems].find((item) => {
        const itemUrl = item.meta?.url ?? item.url;
        return itemUrl === normalizedUrl;
      });
      if (existing) {
        toast.info("Téléchargement déjà en file ou en cours.");
        return;
      }

      const lastEnqueued = lastEnqueuedRef.current;
      if (lastEnqueued && lastEnqueued.url === normalizedUrl) {
        toast.info("Téléchargement déjà ajouté récemment.");
        return;
      }

      const { format, audioId, formatSelector: planSelector, audioOutputFormat } = choice;
      const isVideo = format.kind === "video" || format.kind === "progressive";
      const isAudio = format.kind === "audio";

      if (format.kind === "video" && !audioId) {
        toast.error("Sélectionnez une piste audio pour cette vidéo.");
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
        toast.success(
          metaToUse.kind === "playlist" ? `Playlist ajoutée (${playlistCount} éléments)` : "Téléchargement ajouté",
          {
            description: `${metaToUse.title} • ${metaToUse.uploader}`
          }
        );

        setPendingSelection(ids[0] ?? id);
        actions.refresh().catch((err) => {
          console.error("downloads: refresh after enqueue failed", err);
        });
        resetAnalysisState();
      } catch (err) {
        const message = err instanceof Error ? err.message : "Impossible de démarrer le téléchargement";
        toast.error(message);
      } finally {
        setDownloadBusy(false);
      }
    },
    [actions, activeItems, analysisMeta, draftUrl, queueItems, resetAnalysisState]
  );

  const handleStandardDownload = useCallback(() => {
    if (!selectedStandardPlan) {
      toast.error("Aucun format sélectionné.");
      return;
    }
    handleDownloadFormat(selectedStandardPlan.plan);
  }, [handleDownloadFormat, selectedStandardPlan]);

  const currentPlaylistPlan = useMemo(
    () => (playlistTarget === "audio" ? buildAudioPlan(playlistQuality) : buildVideoPlan(playlistQuality)),
    [buildAudioPlan, buildVideoPlan, playlistQuality, playlistTarget]
  );

  const handlePlaylistDownload = useCallback(() => {
    if (!analysisMeta || analysisMeta.kind !== "playlist") {
      toast.error("Analyse playlist introuvable.");
      return;
    }
    if (selectedPlaylistCount === 0) {
      toast.error("Sélectionnez au moins un élément de la playlist.");
      return;
    }

    const filteredEntries = analysisMeta.playlist?.entries.filter((entry) => {
      const key = entry.videoId ?? entry.url;
      return playlistSelection[key];
    });

    if (!filteredEntries || filteredEntries.length === 0) {
      toast.error("Sélectionnez au moins un élément de la playlist.");
      return;
    }

    if (!currentPlaylistPlan) {
      toast.error("Aucun format disponible pour cette combinaison.");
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
  }, [analysisMeta, currentPlaylistPlan, handleDownloadFormat, playlistSelection, selectedPlaylistCount]);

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
      return { sections: [] as React.ReactNode[], emptyMessage: null as string | null };
    }
    const nothingAvailable =
      progressiveFormats.length === 0 && adaptiveVideoFormats.length === 0 && audioFormats.length === 0;
    if (nothingAvailable) {
      return {
        sections: [],
        emptyMessage: "Aucun format exploitable n'a été détecté pour cette URL."
      };
    }

    const renderRow = (format: MediaFormat, action: React.ReactNode, extra?: React.ReactNode) => (
      <tr key={format.formatId} className="border-t border-white/10 bg-white/5">
        <td className="px-3 py-2 text-sm text-ink/80">{formatTypeLabel(format)}</td>
        <td className="px-3 py-2">
          <p className="text-sm font-semibold text-ink">{describeFormat(format) || format.formatId}</p>
          <div className="text-xs text-ink/60 space-x-2">
            {formatResolution(format) ? <span>{formatResolution(format)}</span> : null}
            {format.videoCodec ? <span>{format.videoCodec.toUpperCase()}</span> : null}
            {format.audioCodec ? <span>{format.audioCodec.toUpperCase()}</span> : null}
            {format.dynamicRange ? <span>{format.dynamicRange.toUpperCase()}</span> : null}
          </div>
          {format.formatNote ? (
            <p className="text-[11px] text-ink/50">{format.formatNote}</p>
          ) : null}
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

    const sections: React.ReactNode[] = [];

    if (progressiveFormats.length > 0) {
      sections.push(
        <section key="progressive" className="space-y-2">
          <header className="flex items-center justify-between">
            <h4 className="text-sm font-semibold text-ink">Vidéo progressive</h4>
            <span className="text-xs text-ink/60">Flux vidéo avec audio intégré.</span>
          </header>
          <div className="overflow-hidden rounded-2xl border border-white/10">
            <table className="min-w-full bg-white/5 text-sm text-ink">
              <thead className="bg-black/10 text-xs uppercase text-ink/60">
                <tr>
                  <th className="px-3 py-2 text-left">Type</th>
                  <th className="px-3 py-2 text-left">Détails</th>
                  <th className="px-3 py-2 text-left">Débit</th>
                  <th className="px-3 py-2 text-left">Taille</th>
                  <th className="px-3 py-2 text-right">Action</th>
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
                      {downloadBusy ? "En cours…" : "Télécharger"}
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
      sections.push(
        <section key="adaptive" className="space-y-2">
          <header className="flex items-center justify-between">
            <h4 className="text-sm font-semibold text-ink">Vidéo adaptative</h4>
            <span className="text-xs text-ink/60">Sélectionnez une piste audio compatible.</span>
          </header>
          <div className="overflow-hidden rounded-2xl border border-white/10">
            <table className="min-w-full bg-white/5 text-sm text-ink">
              <thead className="bg-black/10 text-xs uppercase text-ink/60">
                <tr>
                  <th className="px-3 py-2 text-left">Type</th>
                  <th className="px-3 py-2 text-left">Détails</th>
                  <th className="px-3 py-2 text-left">Débit</th>
                  <th className="px-3 py-2 text-left">Taille</th>
                  <th className="px-3 py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {adaptiveVideoFormats.map((format) => {
                  const audioId = audioChoices[format.formatId];
                  const hasAudioOptions = audioFormats.length > 0;
                  const audioSelect = hasAudioOptions ? (
                    <div className="mt-2 text-xs text-ink/70">
                      <label className="mr-2 font-semibold text-ink">Audio associé :</label>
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
                    <p className="mt-2 text-[11px] text-red-500">Aucune piste audio disponible.</p>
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
                      {downloadBusy ? "En cours…" : "Télécharger"}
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
      sections.push(
        <section key="audio" className="space-y-2">
          <header className="flex items-center justify-between">
            <h4 className="text-sm font-semibold text-ink">Pistes audio</h4>
            <span className="text-xs text-ink/60">Téléchargez l'audio disponible ou convertissez en MP3.</span>
          </header>
          <div className="overflow-hidden rounded-2xl border border-white/10">
            <table className="min-w-full bg-white/5 text-sm text-ink">
              <thead className="bg-black/10 text-xs uppercase text-ink/60">
                <tr>
                  <th className="px-3 py-2 text-left">Type</th>
                  <th className="px-3 py-2 text-left">Détails</th>
                  <th className="px-3 py-2 text-left">Débit</th>
                  <th className="px-3 py-2 text-left">Taille</th>
                  <th className="px-3 py-2 text-right">Action</th>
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
                      {downloadBusy ? "En cours…" : "Télécharger"}
                    </button>
                  )
                )}
                {!hasNativeMp3 && mp3ConversionPlan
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
                        {downloadBusy ? "En cours…" : "Télécharger en MP3"}
                      </button>,
                      <p className="mt-2 text-[11px] text-ink/60">
                        Conversion automatique en MP3 après le téléchargement.
                      </p>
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
        <section key="subtitles" className="space-y-1 rounded-2xl border border-dashed border-emerald/30 bg-mint/10 p-3 text-xs text-ink/70">
          <p className="font-semibold text-ink">Sous-titres détectés</p>
          <ul className="list-inside list-disc space-y-1">
            {subtitleFormats.map((format) => (
              <li key={format.formatId}>
                {format.language?.toUpperCase() ?? "Langue inconnue"} · {(format.displayExt ?? format.containerExt ?? "SUB").toUpperCase()}
              </li>
            ))}
          </ul>
          <p className="text-[11px] text-ink/50">Le téléchargement des sous-titres sera proposé dans une prochaine version.</p>
        </section>
      );
    }

    return { sections, emptyMessage: null as string | null };
  }, [
    analysisMeta,
    analysisStatus,
    progressiveFormats,
    adaptiveVideoFormats,
    audioFormats,
    subtitleFormats,
    downloadBusy,
    audioChoices,
    handleDownloadFormat,
    hasNativeMp3,
    mp3ConversionPlan
  ]);

  const hasExpertFormats = formatSections.sections.length > 0;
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
        analysisMeta.playlist.entries.forEach((entry) => {
          const key = entry.videoId ?? entry.url;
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

  return (
    <div className="flex h-full flex-col gap-6">
      <header className="space-y-2">
        <p className="text-xs uppercase tracking-[0.3em] text-emerald/60">Manage</p>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-3xl font-semibold text-ink">Downloads</h2>
          <button
            type="button"
            onClick={() => setShowSupportModal(true)}
            className="rounded-full border border-emerald/20 px-3 py-2 text-xs font-semibold text-emerald transition hover:border-emerald/40 hover:bg-mint/20"
          >
            Plateformes prises en charge
          </button>
        </div>
      </header>

      <section className="flex flex-wrap items-center justify-between gap-3 rounded-3xl border border-emerald/20 bg-white/70 px-4 py-3 shadow-soft">
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-emerald/70">Mode de téléchargement</p>
          <p className="text-sm text-ink/70">
            {isPlaylist ? "Gestion standard appliquée aux playlists." : "Basculer entre un choix rapide ou la sélection experte des formats."}
          </p>
        </div>
        <div className="flex items-center overflow-hidden rounded-full border border-emerald/20 bg-white">
          <button
            type="button"
            onClick={() => setDownloadMode("standard")}
            className={cn(
              "px-4 py-2 text-sm font-semibold transition",
              isStandardMode ? "bg-emerald text-white" : "text-emerald hover:bg-mint/40"
            )}
          >
            Mode standard
          </button>
          {!isPlaylist ? (
            <button
              type="button"
              onClick={() => setDownloadMode("expert")}
              className={cn(
                "px-4 py-2 text-sm font-semibold transition",
                !isStandardMode ? "bg-emerald text-white" : "text-emerald hover:bg-mint/40"
              )}
            >
              Mode expert
            </button>
          ) : null}
        </div>
      </section>

      <PasteBar
        value={draftUrl}
        analyzing={analysisStatus === "loading"}
        downloadBusy={downloadBusy}
        onValueChange={setDraftUrl}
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
        <div className="flex items-center gap-2 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 shadow-innerSoft">
          <AlertTriangle className="h-4 w-4 text-amber-500" />
          <span>Playlist chargée, uniquement le mode standard est disponible.</span>
        </div>
      ) : null}

      {analysisStatus === "error" && analysisError ? (
        <div className="rounded-2xl border border-coral/40 bg-coral/10 px-4 py-3 text-sm text-coral">
          {analysisError}
        </div>
      ) : null}

      {error ? (
        <div className="rounded-2xl border border-coral/40 bg-coral/10 px-4 py-3 text-sm text-coral">
          {error}
        </div>
      ) : null}

      <QueueList
        downloadingItems={[...queueItems, ...activeItems]}
        completedItems={completedItems}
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

      <div className="xl:hidden">
        <DetailPane
          item={selectedItem}
          analysis={{ status: analysisStatus, meta: analysisMeta, error: analysisError, url: draftUrl.trim() }}
        />
      </div>

      <PlatformSupportModal open={showSupportModal} onOpenChange={setShowSupportModal} />

      <Dialog.Root open={showFormatModal} onOpenChange={setShowFormatModal}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-40 bg-black/25 backdrop-blur-sm" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-full max-w-5xl -translate-x-1/2 -translate-y-1/2 rounded-[32px] bg-white p-6 shadow-2xl focus:outline-none">
            <header className="flex items-start justify-between gap-4">
              <div>
                <Dialog.Title className="text-2xl font-semibold text-ink">Formats disponibles</Dialog.Title>
                <Dialog.Description className="text-sm text-ink/60">
                  Choisissez un format et utilisez le bouton "Télécharger" associé.
                </Dialog.Description>
              </div>
              <Dialog.Close className="rounded-full bg-mint/30 p-2 text-emerald transition hover:bg-mint/50" aria-label="Fermer">
                <X className="h-4 w-4" strokeWidth={2.5} />
              </Dialog.Close>
            </header>
            <div className="mt-5 max-h-[70vh] space-y-5 overflow-y-auto pr-2">
              {formatSections.emptyMessage ? (
                <p className="rounded-2xl border border-dashed border-emerald/30 bg-mint/10 px-4 py-6 text-sm text-emerald/70">
                  {formatSections.emptyMessage}
                </p>
              ) : (
                formatSections.sections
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
                <Dialog.Title className="text-2xl font-semibold text-ink">Playlist : sélection des éléments</Dialog.Title>
                <Dialog.Description className="flex flex-wrap items-center gap-4 text-sm text-ink/60">
                  <span>
                    Format :
                    <select
                      value={playlistTarget}
                      onChange={(event) => setPlaylistTarget(event.target.value as "audio" | "video")}
                      className="ml-2 rounded-full border border-emerald/30 bg-white px-3 py-1 text-xs font-semibold text-emerald focus:outline-none focus:ring-2 focus:ring-emerald/30"
                    >
                      <option value="audio">Audio</option>
                      <option value="video">Vidéo</option>
                    </select>
                  </span>
                  <span>
                    Qualité :
                    <select
                      value={playlistQuality}
                      onChange={(event) => setPlaylistQuality(event.target.value as DownloadQuality)}
                      className="ml-2 rounded-full border border-emerald/30 bg-white px-3 py-1 text-xs font-semibold text-emerald focus:outline-none focus:ring-2 focus:ring-emerald/30"
                    >
                      <option value="high">Élevée</option>
                      <option value="medium">Moyenne</option>
                      <option value="low">Faible</option>
                    </select>
                  </span>
                  <span>
                    Sélection : {selectedPlaylistCount}/{allPlaylistKeys.length}
                  </span>
                </Dialog.Description>
              </div>
              <Dialog.Close className="rounded-full bg-mint/30 p-2 text-emerald transition hover:bg-mint/50" aria-label="Fermer">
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
                  <Check className="h-3 w-3" /> Tout sélectionner
                </button>
                <button
                  type="button"
                  onClick={deselectAllPlaylist}
                  className="inline-flex items-center gap-2 rounded-full border border-emerald/25 bg-white px-3 py-1 text-xs font-semibold text-emerald transition hover:bg-mint/30"
                >
                  Tout désélectionner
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
                {downloadBusy ? "En cours…" : "Télécharger la sélection"}
              </button>
            </div>

            <div className="mt-5 max-h-[60vh] overflow-y-auto rounded-2xl border border-white/20">
              <table className="min-w-full table-fixed bg-white/5 text-sm text-ink">
                <thead className="bg-black/5 text-xs font-semibold uppercase text-ink/60">
                  <tr>
                    <th className="w-12 px-3 py-2 text-left">Choix</th>
                    <th className="w-[55%] px-3 py-2 text-left">Titre</th>
                    <th className="w-[23%] px-3 py-2 text-left">Artiste / Chaîne</th>
                    <th className="w-[15%] px-3 py-2 text-left">Durée</th>
                  </tr>
                </thead>
                <tbody>
                  {playlistEntries.map((entry) => {
                    const key = entry.videoId ?? entry.url;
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
                          <p>{entry.title ?? "Sans titre"}</p>
                        </td>
                        <td className="px-3 py-2 align-middle text-sm text-ink/70">{entry.uploader ?? "Inconnu"}</td>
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
