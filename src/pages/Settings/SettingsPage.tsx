import { Smartphone } from 'lucide-react';
import { openNearby } from '@/components/nearby/open';
import { DeskPreferences } from '../Library/DeskPreferences';
import { DesktopCommands } from './DesktopCommands';
import { ChromeConnection } from '@/components/ChromeConnection';
import { InstagramAccount } from '@/components/InstagramAccount';
import { PanelContent } from '@/components/dialogs/PanelContent';
import * as Dialog from '@radix-ui/react-dialog';
import {
  ArrowUpRight,
  ChevronRight,
  CircleCheck,
  Download,
  FileText,
  Folder,
  FolderCog,
  FolderOpen,
  FolderPlus,
  LoaderCircle,
  Music2,
  RefreshCw,
  ShieldCheck,
  Stethoscope,
  Video,
  X
} from 'lucide-react';
import { Options, Switch } from './PreferenceControls';
import UpdateDialog, { type UpdateView } from './UpdateDialog';
import './settings.css';
import MaintenanceStatus from './MaintenanceStatus';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { invoke } from '@tauri-apps/api/core';
import { homeDir, join } from '@tauri-apps/api/path';
import {
  getSystemInfo,
  cancelUpdate,
  type UpdateProgress,
  downloadAppUpdate,
  showReleases,
  getPreferences,
  openPath,
  openLogsFolder,
  updatePreferences,
  type SystemInfo,
  type PreferencesSnapshot,
  type PreferencesUpdatePayload,
  type RuntimeBinaryHealth,
  type RuntimeYtDlpHealth
} from '@/lib/ipc';
import { isTauriApp } from '@/lib/tauri';
import {
  LANGUAGE_DEFINITIONS,
  normalizeLanguage,
  type SupportedLanguage
} from '@/data/languages';
import {
  usePreferencesStore,
  type DownloadQuality
} from '@/store/preferencesStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useRuntimeHealthStore } from '@/store/runtimeHealthStore';

type SettingsDraft = {
  audioDir: string;
  videoDir: string;
  downloadQuality: DownloadQuality;
  audioDefault: string;
  parallelDownloads: number;
  language: SupportedLanguage;
  languageAuto: boolean;
  updatesAuto: boolean;
};

type PathStatus = {
  resolved: string;
  exists: boolean;
  loading: boolean;
};

type RuntimeDependencyDescriptor = {
  key: 'ytDlp' | 'ffmpeg' | 'ffprobe' | 'mpv';
  label: string;
  value: RuntimeBinaryHealth | RuntimeYtDlpHealth;
};

const compactBinaryVersion = (
  key: RuntimeDependencyDescriptor['key'],
  rawValue: string | null | undefined
): string | null => {
  const value = rawValue?.trim();
  if (!value) {
    return null;
  }

  if (key === 'ytDlp') {
    const match = value.match(/^(\d{4}\.\d{2}\.\d{2})/);
    return match?.[1] ?? value;
  }

  if (key === 'ffmpeg' || key === 'ffprobe') {
    const match = value.match(/ff(?:mpeg|probe) (?:version\s+)?([^\s]+)/i);
    return match?.[1] ?? value.split(/\s+/)[0] ?? value;
  }

  if (key === 'mpv') {
    const match = value.match(/mpv\s+([^\s]+)/i);
    return match?.[1] ?? value.split(/\s+/)[0] ?? value;
  }

  return value;
};

const QUALITY_OPTIONS: DownloadQuality[] = ['low', 'medium', 'high'];

const normalizeQuality = (
  value: string | null | undefined
): DownloadQuality => {
  if (value === 'low' || value === 'medium') {
    return value;
  }
  return 'high';
};

const areDraftsEqual = (
  a: SettingsDraft | null,
  b: SettingsDraft | null
): boolean => {
  if (!a || !b) {
    return false;
  }
  return (
    a.audioDir.trim() === b.audioDir.trim() &&
    a.videoDir.trim() === b.videoDir.trim() &&
    a.downloadQuality === b.downloadQuality &&
    a.audioDefault === b.audioDefault &&
    a.parallelDownloads === b.parallelDownloads &&
    a.language === b.language &&
    a.languageAuto === b.languageAuto &&
    a.updatesAuto === b.updatesAuto
  );
};

const buildPreferencesDiff = (
  current: SettingsDraft,
  baseline: SettingsDraft | null
): PreferencesUpdatePayload => {
  const payload: PreferencesUpdatePayload = {};
  if (!baseline || current.parallelDownloads !== baseline.parallelDownloads) {
    payload.parallelDownloads = current.parallelDownloads;
  }
  if (!baseline || current.audioDefault !== baseline.audioDefault) {
    payload.audioDefault = current.audioDefault;
  }
  if (!baseline || current.downloadQuality !== baseline.downloadQuality) {
    payload.downloadQuality = current.downloadQuality;
  }
  const trimmedAudio = current.audioDir.trim();
  if (!baseline || trimmedAudio !== baseline.audioDir) {
    payload.audioDir = trimmedAudio;
  }
  const trimmedVideo = current.videoDir.trim();
  if (!baseline || trimmedVideo !== baseline.videoDir) {
    payload.videoDir = trimmedVideo;
  }
  if (!baseline || current.language !== baseline.language) {
    payload.lang = current.language;
  }
  if (!baseline || current.languageAuto !== baseline.languageAuto) {
    payload.langAuto = current.languageAuto;
  }
  if (!baseline || current.updatesAuto !== baseline.updatesAuto) {
    payload.updatesAuto = current.updatesAuto;
  }
  return payload;
};

const formatSavedTime = (iso: string | null, locale: string): string | null => {
  if (!iso) {
    return null;
  }
  try {
    const date = new Date(iso);
    return date.toLocaleTimeString(locale, {
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch (error) {
    console.warn('settings: unable to format saved time', error);
    return null;
  }
};

const resolveLanguageLabel = (
  language: SupportedLanguage,
  translate: (key: string) => string
) => {
  const definition = LANGUAGE_DEFINITIONS.find(
    (entry) => entry.code === language
  );
  return definition ? translate(definition.labelKey) : language;
};

export function SettingsPage({
  active,
  systemRequest = 0,
  downloadsRequest = 0,
  onManageFolders
}: {
  active: boolean;
  systemRequest?: number;
  downloadsRequest?: number;
  onManageFolders: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const [savedSnapshot, setSavedSnapshot] = useState<SettingsDraft | null>(
    null
  );
  const [preferencesMeta, setPreferencesMeta] =
    useState<PreferencesSnapshot | null>(null);
  const [saving, setSaving] = useState(false);
  const [failedDraft, setFailedDraft] = useState<SettingsDraft | null>(null);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [audioPath, setAudioPath] = useState<PathStatus>({
    resolved: '',
    exists: true,
    loading: false
  });
  const [videoPath, setVideoPath] = useState<PathStatus>({
    resolved: '',
    exists: true,
    loading: false
  });
  const [diagnostics, setDiagnostics] = useState<SystemInfo | null>(null);
  const [diagnosticsLoading, setDiagnosticsLoading] = useState(false);
  const [diagnosticsError, setDiagnosticsError] = useState<string | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const localCheckStarted = useRef(false);
  const systemLanguage = normalizeLanguage(
    preferencesMeta?.systemLanguage || window.navigator.language
  );
  const maintain = useRuntimeHealthStore((s) => s.maintain);
  const maintenance = useRuntimeHealthStore((s) => s.maintenance);
  const running = useRuntimeHealthStore((s) => s.running);
  const appUpdate = maintenance?.appUpdate;
  const appUpdateError = !!maintenance?.packages.kava?.error;
  const [downloadingApp, setDownloadingApp] = useState(false);
  const [installer, setInstaller] = useState<{
    version: string;
    path: string;
  } | null>(null);
  const installerPath =
    installer?.version === appUpdate?.availableVersion
      ? installer?.path
      : undefined;
  const [transfer, setTransfer] = useState<UpdateProgress | null>(null);
  const runtimeSnapshot = useRuntimeHealthStore((state) => state.snapshot);
  const runtimeChecking = useRuntimeHealthStore((state) => state.checking);
  const runtimeUpdating = useRuntimeHealthStore((state) => state.updating);
  const checkRuntime = useRuntimeHealthStore((state) => state.check);
  const updateYtDlp = useRuntimeHealthStore((state) => state.updateYtDlp);

  const syncStoreFromSnapshot = useCallback((snapshot: PreferencesSnapshot) => {
    const normalizedQuality = normalizeQuality(snapshot.downloadQuality);
    const normalizedLanguage = normalizeLanguage(snapshot.language);
    usePreferencesStore.setState((state) => ({
      ...state,
      audioDir: snapshot.audioDir,
      videoDir: snapshot.videoDir,
      downloadQuality: normalizedQuality,
      language: normalizedLanguage,
      languageAuto: Boolean(snapshot.languageAuto),
      audioDefault: snapshot.audioDefault || 'mp3',
      parallelDownloads: snapshot.parallelDownloads ?? 2,
      updatesAuto: snapshot.updatesAuto ?? true
    }));
  }, []);

  const hydratePreferences = useCallback(async () => {
    try {
      const prefSnapshot = await getPreferences();
      const draftSnapshot: SettingsDraft = {
        audioDir: prefSnapshot.audioDir,
        videoDir: prefSnapshot.videoDir,
        downloadQuality: normalizeQuality(prefSnapshot.downloadQuality),
        language: normalizeLanguage(prefSnapshot.language),
        languageAuto: Boolean(prefSnapshot.languageAuto),
        audioDefault: prefSnapshot.audioDefault || 'mp3',
        parallelDownloads: prefSnapshot.parallelDownloads ?? 2,
        updatesAuto: prefSnapshot.updatesAuto ?? true
      };
      setPreferencesMeta(prefSnapshot);
      setDraft(draftSnapshot);
      setSavedSnapshot(draftSnapshot);
      setLastSavedAt(prefSnapshot.savedAt ?? null);
      syncStoreFromSnapshot(prefSnapshot);
    } finally {
      setLoading(false);
    }
  }, [syncStoreFromSnapshot]);

  useEffect(() => {
    setLoading(true);
    hydratePreferences().catch((error) => {
      console.error('settings: failed to load preferences', error);
      toast.error(i18n.t('settings.feedback.loadFailed'));
      setLoading(false);
    });
  }, [hydratePreferences, i18n]);

  useEffect(() => {
    if (runtimeSnapshot || runtimeChecking || localCheckStarted.current) {
      return;
    }
    localCheckStarted.current = true;
    checkRuntime(false).catch((error) => {
      console.error('settings: failed to collect runtime health', error);
    });
  }, [checkRuntime, runtimeChecking, runtimeSnapshot]);

  useEffect(() => {
    let cancelled = false;
    setDiagnosticsLoading(true);
    setDiagnosticsError(null);
    getSystemInfo()
      .then((snapshot) => {
        if (!cancelled) {
          setDiagnostics(snapshot);
        }
      })
      .catch((error) => {
        console.error('settings: failed to collect diagnostics', error);
        if (!cancelled) {
          setDiagnosticsError('DIAGNOSTICS_FAILED');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setDiagnosticsLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const resolvePath = useCallback(
    async (input: string): Promise<PathStatus> => {
      const trimmed = input.trim();
      if (!trimmed) {
        return { resolved: '', exists: false, loading: false };
      }
      if (!isTauriApp()) {
        return { resolved: trimmed, exists: true, loading: false };
      }
      let resolved = trimmed;
      try {
        if (trimmed.startsWith('~')) {
          const home = await homeDir();
          const remainder = trimmed.slice(1).replace(/^([\\/]+)/, '');
          resolved = remainder ? await join(home, remainder) : home;
        }
      } catch (error) {
        console.warn('settings: unable to expand path', error);
      }
      let existsFlag = false;
      try {
        existsFlag = await invoke<boolean>('directory_exists', {
          path: resolved
        });
      } catch (error) {
        console.warn('settings: unable to verify path existence', error);
      }
      return { resolved, exists: existsFlag, loading: false };
    },
    []
  );

  useEffect(() => {
    let cancelled = false;
    if (draft?.audioDir === undefined) {
      return;
    }
    setAudioPath((prev) => ({ ...prev, loading: true }));
    const timer = window.setTimeout(
      () =>
        void resolvePath(draft.audioDir).then((status) => {
          if (!cancelled) {
            setAudioPath(status);
          }
        }),
      200
    );
    return () => {
      window.clearTimeout(timer);
      cancelled = true;
    };
  }, [draft?.audioDir, resolvePath]);

  useEffect(() => {
    let cancelled = false;
    if (draft?.videoDir === undefined) {
      return;
    }
    setVideoPath((prev) => ({ ...prev, loading: true }));
    const timer = window.setTimeout(
      () =>
        void resolvePath(draft.videoDir).then((status) => {
          if (!cancelled) {
            setVideoPath(status);
          }
        }),
      200
    );
    return () => {
      window.clearTimeout(timer);
      cancelled = true;
    };
  }, [draft?.videoDir, resolvePath]);

  const persistDraft = useCallback(async () => {
    if (!draft) {
      return;
    }
    const diff = buildPreferencesDiff(draft, savedSnapshot);
    if (Object.keys(diff).length === 0) {
      return;
    }
    setSaving(true);
    try {
      const snapshot = await updatePreferences(diff);
      const updatedDraft: SettingsDraft = {
        audioDir: snapshot.audioDir,
        videoDir: snapshot.videoDir,
        downloadQuality: normalizeQuality(snapshot.downloadQuality),
        language: normalizeLanguage(snapshot.language),
        languageAuto: Boolean(snapshot.languageAuto),
        audioDefault: snapshot.audioDefault || 'mp3',
        parallelDownloads: snapshot.parallelDownloads ?? 2,
        updatesAuto: snapshot.updatesAuto ?? true
      };
      setSavedSnapshot(updatedDraft);
      // A slower disk must not erase edits typed during this write.
      setDraft((current) => (current === draft ? updatedDraft : current));
      setFailedDraft(null);
      if (diff.audioDir !== undefined || diff.videoDir !== undefined) {
        useLibraryStore.getState().markRescanNeeded();
      }
      setLastSavedAt(snapshot.savedAt ?? new Date().toISOString());
      setPreferencesMeta(snapshot);
      syncStoreFromSnapshot(snapshot);
    } catch (error) {
      setFailedDraft(draft);
      console.error('settings: unable to persist preferences', error);
      toast.error(t('settings.feedback.saveFailed'));
    } finally {
      setSaving(false);
    }
  }, [draft, savedSnapshot, syncStoreFromSnapshot, t]);

  useEffect(() => {
    if (!draft) {
      return undefined;
    }
    if (
      saving ||
      failedDraft === draft ||
      areDraftsEqual(draft, savedSnapshot)
    ) {
      return undefined;
    }
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
    }
    debounceRef.current = setTimeout(
      () => {
        void persistDraft();
      },
      draft.audioDir !== savedSnapshot?.audioDir ||
        draft.videoDir !== savedSnapshot?.videoDir
        ? 450
        : 0
    );
    return () => {
      if (debounceRef.current) {
        clearTimeout(debounceRef.current);
      }
    };
  }, [draft, savedSnapshot, persistDraft, saving, failedDraft]);

  const handleBrowse = useCallback(
    async (field: 'audioDir' | 'videoDir') => {
      if (!isTauriApp()) {
        toast.info(t('workspace.nativeBrowse'));
        document
          .getElementById(field === 'audioDir' ? 'audio-dir' : 'video-dir')
          ?.focus();
        return;
      }
      const result = await openDialog({ directory: true });
      if (!result) {
        return;
      }
      const path = Array.isArray(result) ? result[0] : result;
      setDraft((prev) => (prev ? { ...prev, [field]: path } : prev));
    },
    [t]
  );

  const handleOpenFolder = useCallback(
    async (path: string) => {
      if (!path) {
        return;
      }
      try {
        const result = await openPath(path);
        if (!result.ok) {
          throw new Error('OPEN_FAILED');
        }
      } catch (error) {
        console.error('settings: unable to open folder', error);
        toast.error(t('settings.downloads.errors.openFolder'));
      }
    },
    [t]
  );

  const handleCreateFolder = useCallback(
    async (meta: PathStatus, field: 'audioDir' | 'videoDir') => {
      if (!meta.resolved) {
        return;
      }
      if (!isTauriApp()) {
        setDraft((prev) => (prev ? { ...prev, [field]: meta.resolved } : prev));
        toast.success(t('settings.downloads.createSuccess'));
        return;
      }
      const confirmed = window.confirm(
        t('settings.downloads.createConfirmMessage')
      );
      if (!confirmed) {
        return;
      }
      try {
        await invoke('directory_create', { path: meta.resolved });
        const refresh = field === 'audioDir' ? setAudioPath : setVideoPath;
        refresh((previous) =>
          previous.resolved === meta.resolved
            ? { ...previous, exists: true }
            : previous
        );
        toast.success(t('settings.downloads.createSuccess'));
        setDraft((prev) => (prev ? { ...prev, [field]: meta.resolved } : prev));
      } catch (error) {
        console.error('settings: unable to create folder', error);
        toast.error(t('settings.downloads.createFailed'));
      }
    },
    [t]
  );

  const savedLabel = useMemo(() => {
    const formatted = formatSavedTime(lastSavedAt, i18n.language);
    return formatted
      ? t('settings.feedback.savedAt', { time: formatted })
      : null;
  }, [lastSavedAt, i18n.language, t]);

  const systemLanguageLabel = useMemo(
    () => resolveLanguageLabel(systemLanguage, t),
    [systemLanguage, t]
  );
  const dependencyRows = useMemo<RuntimeDependencyDescriptor[]>(
    () =>
      runtimeSnapshot
        ? [
            {
              key: 'ytDlp',
              label: 'yt-dlp',
              value: runtimeSnapshot.ytDlp
            },
            {
              key: 'ffmpeg',
              label: 'FFmpeg',
              value: runtimeSnapshot.ffmpeg
            },
            {
              key: 'ffprobe',
              label: 'FFprobe',
              value: runtimeSnapshot.ffprobe
            },
            {
              key: 'mpv',
              label: 'mpv',
              value: runtimeSnapshot.mpv
            }
          ]
        : [],
    [runtimeSnapshot]
  );

  const resolveRuntimeMessage = useCallback(
    (code: string | null | undefined) => {
      switch ((code ?? '').trim().toUpperCase()) {
        case 'QUEUE_BUSY':
          return t('settings.system.errors.queueBusy');
        case 'SIGNATURE_FAILED':
          return t('maintenance.signature');
        case 'CHECKSUM_FAILED':
          return t('settings.system.errors.checksumFailed');
        case 'NETWORK_FAILED':
          return t('settings.system.errors.networkFailed');
        case 'INSTALLER_EXISTS':
          return t('manager.exists');
        case 'UPDATE_FAILED':
          return t('settings.system.errors.updateFailed');
        default:
          return t('settings.system.errors.updateFailed');
      }
    },
    [t]
  );

  const describeDependencyStatus = useCallback(
    (status: RuntimeBinaryHealth['status']) =>
      t(`settings.system.status.${status}`),
    [t]
  );

  const handleCheckRuntimeNow = useCallback(
    async (mode: 'check' | 'install' = 'check') => {
      try {
        if (!isTauriApp()) {
          const snapshot = await checkRuntime(true);
          toast.info(
            snapshot.ytDlp.updateAvailable
              ? t('settings.system.updateAvailable', {
                  version: snapshot.ytDlp.latestVersion
                })
              : t('preferences.preview')
          );
          return;
        }
        const results = await maintain(mode);
        if (
          Object.values(results.packages).some((v) => v?.error) ||
          results.pendingVersion ||
          results.updated.length
        )
          return;
        if (results.appUpdate?.status === 'update_available') {
          toast.info(
            t('settings.system.kava.available', {
              version: results.appUpdate.availableVersion
            })
          );
        } else if (!Object.values(results.packages).some((v) => v?.available)) {
          toast.success(t('settings.system.upToDate'));
        }
      } catch (error) {
        const code = error instanceof Error ? error.message : String(error);
        if (code === 'UPDATE_CANCELLED')
          toast.info(t('manager.updateCancelled'));
        else toast.error(resolveRuntimeMessage(code));
      }
    },
    [checkRuntime, maintain, resolveRuntimeMessage, t]
  );

  const [tab, setTab] = useState<'downloads' | 'language' | 'system'>(
    systemRequest ? 'system' : 'downloads'
  );
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [view, setView] = useState<UpdateView | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const previousRequests = useRef({ system: 0, downloads: 0 });
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    if (loading) return;
    const previous = previousRequests.current;
    if (
      previous.system === systemRequest &&
      previous.downloads === downloadsRequest
    )
      return;
    const target = previous.system !== systemRequest ? 'system' : 'downloads';
    previousRequests.current = {
      system: systemRequest,
      downloads: downloadsRequest
    };
    setTab(target);
    const frame = requestAnimationFrame(() =>
      section.current?.focus({ preventScroll: true })
    );
    return () => cancelAnimationFrame(frame);
  }, [systemRequest, downloadsRequest, loading]);

  const updateBusy =
    downloadingApp ||
    runtimeUpdating ||
    running === 'automatic' ||
    running === 'install';
  const checkingApp = running === 'check';
  const hasToolUpdates =
    !!maintenance &&
    Object.entries(maintenance.packages).some(
      ([key, v]) => key !== 'kava' && (v?.available || v?.error)
    );
  const packageFor = (key: RuntimeDependencyDescriptor['key']) =>
    maintenance?.packages[key === 'ffprobe' ? 'ffmpeg' : key];
  const checking = runtimeChecking || checkingApp;
  const allowYtUpdate =
    !!runtimeSnapshot &&
    (!runtimeSnapshot.ytDlp.present ||
      runtimeSnapshot.ytDlp.updateAvailable ||
      !!maintenance?.packages.ytDlp?.available ||
      runtimeSnapshot.ytDlp.status === 'error');
  const installerFolder = installerPath?.slice(
    0,
    Math.max(installerPath.lastIndexOf('/'), installerPath.lastIndexOf('\\'))
  );

  async function startUpdate(target: UpdateView['target']) {
    if (
      updateBusy ||
      checking ||
      (target === 'Kava' && !appUpdate?.canDownload)
    )
      return;
    setView({ target, state: 'running' });
    setExpanded(true);
    setTransfer(null);
    setCanceling(false);
    try {
      let message: string;
      if (target === 'Kava' && appUpdate) {
        setDownloadingApp(true);
        const path = await downloadAppUpdate(
          appUpdate.availableVersion,
          setTransfer
        );
        setInstaller({ version: appUpdate.availableVersion, path });
        message = t('settings.system.kava.saved') + '  ·  ' + path;
      } else {
        const snapshot = await updateYtDlp(setTransfer);
        message = t('settings.system.updateInstalled', {
          version:
            snapshot.ytDlp.localVersion ?? snapshot.ytDlp.latestVersion ?? ''
        });
      }
      setView({ target, state: 'done', message });
      toast.success(message);
    } catch (error) {
      const code = error instanceof Error ? error.message : String(error);
      if (code === 'UPDATE_CANCELLED') {
        setView(null);
        toast.info(t('manager.updateCancelled'));
      } else {
        const message = resolveRuntimeMessage(code);
        setView({ target, state: 'error', message });
        toast.error(message);
      }
    } finally {
      setTransfer(null);
      setDownloadingApp(false);
      setCanceling(false);
    }
  }
  async function stopUpdate() {
    if (!updateBusy || canceling || transfer?.verifying) return;
    setCanceling(true);
    try {
      if (!(await cancelUpdate())) setCanceling(false);
    } catch {
      setCanceling(false);
      toast.error(t('settings.system.errors.updateFailed'));
    }
  }
  const handleOpenLogs = useCallback(async () => {
    try {
      const result = await openLogsFolder();
      if (!result.ok) {
        throw new Error('OPEN_LOGS_FAILED');
      }
    } catch (error) {
      console.error('settings: unable to open logs folder', error);
      toast.error(t('settings.system.openLogsFailed'));
    }
  }, [t]);

  if (!draft || !preferencesMeta || loading)
    return (
      <div className="k-empty" role="status">
        {loading ? (
          t('settings.loading')
        ) : (
          <button
            className="k-button"
            onClick={() => {
              setLoading(true);
              void hydratePreferences().catch(() =>
                toast.error(t('settings.feedback.loadFailed'))
              );
            }}
          >
            <RefreshCw />
            {t('common.actions.retry')}
          </button>
        )}
      </div>
    );
  const change = (values: Partial<SettingsDraft>) =>
    setDraft((previous) => previous && { ...previous, ...values });
  const currentVersion = appUpdate?.currentVersion ?? diagnostics?.app_version;
  const pending = maintenance?.pendingVersion;
  const appMessage = maintenance?.installFailed
    ? t('maintenance.installFailed')
    : pending
      ? t(draft.updatesAuto ? 'maintenance.ready' : 'maintenance.paused', {
          version: pending
        })
      : checkingApp
        ? t('settings.system.checkingNow')
        : appUpdateError
          ? t('settings.system.updateFailed')
          : appUpdate?.status === 'update_available'
            ? t('settings.system.kava.available', {
                version: appUpdate.availableVersion
              })
            : appUpdate
              ? t('settings.system.upToDate')
              : null;
  const toolsTime = runtimeSnapshot?.checkedAt
    ? new Date(runtimeSnapshot.checkedAt).toLocaleString(i18n.language)
    : t('settings.system.neverChecked');
  const diagnose = () => {
    setShowDiagnostics(true);
    if (!runtimeSnapshot && !runtimeChecking)
      void checkRuntime(false).catch(() =>
        toast.error(t('settings.system.diagnosticsFailed'))
      );
  };
  const latest = (dependency: RuntimeDependencyDescriptor) =>
    packageFor(dependency.key)?.latest ??
    (dependency.key === 'ytDlp' ? runtimeSnapshot?.ytDlp.latestVersion : null);
  const dependencyStatus = (dependency: RuntimeDependencyDescriptor) =>
    packageFor(dependency.key)?.available
      ? 'update_available'
      : dependency.value.status;
  const version = (dependency: RuntimeDependencyDescriptor) =>
    compactBinaryVersion(dependency.key, dependency.value.localVersion) ||
    t('settings.system.unknownVersion');
  const logButton = (
    <button className="k-button" onClick={handleOpenLogs}>
      <FileText />
      {t('settings.system.openLogs')}
    </button>
  );
  const paths = [
    { field: 'audioDir', kind: 'audio', path: audioPath, Icon: Music2 },
    { field: 'videoDir', kind: 'video', path: videoPath, Icon: Video }
  ] as const;
  return (
    <div className="k-page preferences-page">
      <header className="k-line">
        <h1 className="k-heading">{t('settings.title')}</h1>
        <div
          className="prefs-save"
          role="status"
          title={savedLabel || undefined}
        >
          {failedDraft === draft ? (
            <button
              type="button"
              className="k-button danger"
              onClick={() => setFailedDraft(null)}
            >
              <RefreshCw />
              {t('settings.feedback.saveFailed')} · {t('common.actions.retry')}
            </button>
          ) : saving || !areDraftsEqual(draft, savedSnapshot) ? (
            <>
              <LoaderCircle className="animate-spin" />
              {t('settings.feedback.saving')}
            </>
          ) : (
            <>
              <CircleCheck />
              {t('settings.feedback.saved')}
            </>
          )}
        </div>
      </header>
      <nav className="k-tabs" aria-label={t('settings.sections.navigation')}>
        {(['downloads', 'language', 'system'] as const).map((key) => (
          <button
            type="button"
            key={key}
            aria-pressed={tab === key}
            onClick={() => setTab(key)}
          >
            {t('settings.sections.' + key)}
          </button>
        ))}
      </nav>
      <section
        key={tab}
        ref={section}
        id={tab}
        className="k-scroll pref-section"
        tabIndex={-1}
        aria-label={t('settings.sections.' + tab)}
      >
        {tab === 'downloads' && (
          <>
            <h2 className="k-subtitle">{t('preferences.downloads')}</h2>
            <Options
              id="preferred-format"
              label={t('manager.preferred')}
              description={t('preferences.formatHint')}
              current={draft.audioDefault}
              onSelect={(audioDefault) => change({ audioDefault })}
              values={[
                { value: 'original', label: t('manager.original') },
                { value: 'mp3', label: 'MP3' },
                { value: 'video', label: t('common.labels.video') }
              ]}
            />
            <Options
              id="download-quality"
              label={t('settings.downloads.defaultQualityLabel')}
              description={t(
                'settings.downloads.quality.' + draft.downloadQuality
              )}
              current={draft.downloadQuality}
              values={QUALITY_OPTIONS.map((value) => ({
                value,
                label: t('common.quality.' + value),
                title: t('settings.downloads.quality.' + value)
              }))}
              onSelect={(downloadQuality) => change({ downloadQuality })}
            />
            <Options
              id="parallel-downloads"
              label={t('manager.parallel')}
              description={t('preferences.parallelHint')}
              current={draft.parallelDownloads}
              values={[1, 2, 3, 4].map((value) => ({
                value,
                label: String(value)
              }))}
              onSelect={(parallelDownloads) => change({ parallelDownloads })}
            />
            <div className="pref-divider" />
            <h2 className="k-subtitle">{t('instagram.accounts')}</h2>
            <InstagramAccount />
            <ChromeConnection />
            <div className="pref-divider" />
            <DesktopCommands />
            <div className="pref-divider" />
            <div className="k-line flex-wrap">
              <div>
                <h2 className="k-subtitle">{t('desk.devices')}</h2>
                <p className="k-muted">{t('desk.pair')}</p>
              </div>
              <button
                type="button"
                className="k-button"
                onClick={() => openNearby()}
              >
                <Smartphone />
                {t('desk.devices')}
              </button>
            </div>
            <div className="pref-divider" />
            <DeskPreferences />
            <div className="pref-divider" />
            <h2 className="k-subtitle">{t('preferences.paths')}</h2>
            {paths.map(({ field, kind, path, Icon }) => (
              <div key={field} className="pref-path">
                <label htmlFor={kind + '-dir'}>
                  <Icon />
                  {t('common.labels.' + kind)}
                </label>
                <div className="k-field">
                  <Folder />
                  <input
                    id={kind + '-dir'}
                    aria-label={t('settings.downloads.' + field + 'Label')}
                    type="text"
                    value={draft[field]}
                    spellCheck={false}
                    dir="ltr"
                    title={path.resolved}
                    onChange={(e) => change({ [field]: e.currentTarget.value })}
                  />
                </div>
                <div className="k-wrap">
                  <button
                    className="k-button"
                    onClick={() =>
                      void handleBrowse(field).catch(() =>
                        toast.error(t('settings.downloads.errors.openFolder'))
                      )
                    }
                  >
                    <FolderOpen />
                    {t('settings.downloads.browse')}
                  </button>
                  <button
                    className="k-button"
                    aria-label={t('settings.downloads.create')}
                    disabled={path.loading || !path.resolved || path.exists}
                    onClick={() => void handleCreateFolder(path, field)}
                  >
                    <FolderPlus />
                    {t('preferences.create')}
                  </button>
                  <button
                    className="k-button"
                    aria-label={t('settings.downloads.open')}
                    disabled={path.loading || !path.resolved || !path.exists}
                    onClick={() => void handleOpenFolder(path.resolved)}
                  >
                    <ArrowUpRight />
                    {t('common.actions.open')}
                  </button>
                </div>
                {path.loading ? (
                  <small className="k-muted">
                    {t('settings.downloads.checking')}
                  </small>
                ) : path.resolved &&
                  (!path.exists || path.resolved !== draft[field]) ? (
                  <small className={!path.exists ? 'pref-warning' : 'k-muted'}>
                    {!path.exists && t('settings.downloads.missing') + ' · '}
                    {path.resolved}
                  </small>
                ) : null}
              </div>
            ))}
            <div>
              <button
                type="button"
                className="k-button quiet"
                onClick={onManageFolders}
              >
                <FolderCog />
                {t('library.page.actions.manageFolders')}
              </button>
            </div>
          </>
        )}
        {tab === 'language' && (
          <>
            <h2 className="k-subtitle">{t('settings.language.selectLabel')}</h2>
            <Switch
              label={t('settings.language.autoLabel')}
              checked={draft.languageAuto}
              onChange={(languageAuto) =>
                change({
                  languageAuto,
                  language: languageAuto ? systemLanguage : draft.language
                })
              }
            >
              <span className="k-muted k-text block mt-2">
                {t('settings.language.systemLabel', {
                  language: systemLanguageLabel
                })}
              </span>
            </Switch>
            <div className="pref-divider" />
            <h3 className="k-minor">{t('preferences.language')}</h3>
            <div
              id="language-select"
              className="language-choices"
              role="radiogroup"
              aria-label={t('settings.language.selectLabel')}
            >
              {LANGUAGE_DEFINITIONS.map(({ code, labelKey }) => (
                <label key={code} className="k-field">
                  <input
                    name="language"
                    value={code}
                    type="radio"
                    checked={draft.language === code}
                    onChange={() =>
                      change({ language: code, languageAuto: false })
                    }
                  />
                  {t(labelKey)}
                </label>
              ))}
            </div>
          </>
        )}
        {tab === 'system' && (
          <>
            <div className="k-line flex-wrap">
              <h2 className="k-subtitle">{t('preferences.updates')}</h2>
              <button
                type="button"
                className="k-button"
                onClick={() => void handleCheckRuntimeNow()}
                disabled={checking || updateBusy}
              >
                <RefreshCw className={checking ? 'animate-spin' : ''} />
                {t(
                  checking
                    ? 'settings.system.checkingNow'
                    : 'settings.system.checkNow'
                )}
              </button>
            </div>
            <Switch
              label={t('settings.system.autoUpdateLabel')}
              checked={draft.updatesAuto}
              onChange={(updatesAuto) => change({ updatesAuto })}
            />
            <MaintenanceStatus
              enabled={draft.updatesAuto}
              resolveError={resolveRuntimeMessage}
            />
            <div
              className={
                'k-info kava-update' +
                (appUpdateError || maintenance?.installFailed ? ' failed' : '')
              }
            >
              <ShieldCheck aria-hidden />
              <div className="min-w-0 flex-1" aria-live="polite">
                <strong dir="ltr">
                  Kava{currentVersion ? '  ·  ' + currentVersion : ''}
                </strong>
                {appMessage && <p>{appMessage}</p>}
                {!isTauriApp() && !appUpdate && (
                  <p>{t('preferences.preview')}</p>
                )}
                {installerPath && !pending && (
                  <p className="break-words">
                    {t('settings.system.kava.saved')} · {installerPath}
                  </p>
                )}
              </div>
              {isTauriApp() && (
                <button
                  className="k-button"
                  onClick={() =>
                    void showReleases().catch(() =>
                      toast.error(t('settings.system.errors.networkFailed'))
                    )
                  }
                >
                  <ArrowUpRight />
                  GitHub Releases
                </button>
              )}
              {appUpdate?.canDownload &&
                !installerPath &&
                (!pending || !draft.updatesAuto) && (
                  <button
                    className="k-button primary"
                    onClick={() => void startUpdate('Kava')}
                    disabled={updateBusy || checking}
                  >
                    <Download />
                    {t('settings.system.kava.download')}
                  </button>
                )}
              {installerFolder && !pending && (
                <button
                  className="k-button"
                  onClick={() => void handleOpenFolder(installerFolder)}
                >
                  <FolderOpen />
                  {t('manager.openFolder')}
                </button>
              )}
            </div>
            {view && !expanded && (
              <button
                type="button"
                className={
                  'k-info kava-update' +
                  (view.state === 'error' ? ' failed' : '')
                }
                onClick={() => setExpanded(true)}
              >
                <strong>{view.target}</strong>
                <span className="min-w-0 break-words">
                  {view.message ||
                    (transfer?.verifying
                      ? t('manager.verifying')
                      : transfer?.total
                        ? Math.round((transfer.bytes / transfer.total) * 100) +
                          ' %'
                        : t('common.states.processing'))}
                </span>
                <ChevronRight className="ms-auto" />
              </button>
            )}
            <div className="k-line flex-wrap">
              <h3 className="k-minor">{t('preferences.tools')}</h3>
              {isTauriApp() &&
                (hasToolUpdates ||
                  maintenance?.installFailed ||
                  (!pending &&
                    maintenance?.canStageApp &&
                    draft.updatesAuto)) && (
                  <button
                    className="k-button primary"
                    disabled={updateBusy || checking}
                    onClick={() => void handleCheckRuntimeNow('install')}
                  >
                    <Download />
                    {t('maintenance.install')}
                  </button>
                )}
              {allowYtUpdate && (
                <button
                  type="button"
                  className="k-button soft"
                  disabled={updateBusy || checking}
                  onClick={() => void startUpdate('yt-dlp')}
                >
                  <RefreshCw />
                  {t(
                    runtimeUpdating
                      ? 'settings.system.updatingYtdlp'
                      : 'settings.system.updateYtdlp'
                  )}
                </button>
              )}
            </div>
            {runtimeSnapshot?.remoteError && (
              <p className="pref-warning" role="alert">
                {resolveRuntimeMessage(runtimeSnapshot.remoteError)}
              </p>
            )}
            <div className="pref-tools">
              {dependencyRows.length ? (
                dependencyRows.map((dependency) => (
                  <details key={dependency.key}>
                    <summary>
                      <strong dir="ltr">{dependency.label}</strong>
                      <span className="k-muted">
                        {t('preferences.' + dependency.key)}
                      </span>
                      <span dir="auto">{version(dependency)}</span>
                      <span
                        className="pref-status"
                        data-state={dependencyStatus(dependency)}
                      >
                        {describeDependencyStatus(dependencyStatus(dependency))}
                      </span>
                      <ChevronRight />
                    </summary>
                    <div className="k-text">
                      <p>
                        {t(
                          'settings.system.sources.' + dependency.value.source
                        )}
                      </p>
                      <p>
                        {t('settings.system.localVersion', {
                          value:
                            dependency.value.localVersion ||
                            t('settings.system.unknownVersion')
                        })}
                      </p>
                      {latest(dependency) && (
                        <p>
                          {t('settings.system.latestVersion', {
                            value: latest(dependency)
                          })}
                        </p>
                      )}
                      {!!packageFor(dependency.key)?.checkedAt && (
                        <p>
                          {t('settings.system.checkedAt', {
                            value: new Date(
                              (packageFor(dependency.key)?.checkedAt ?? 0) *
                                1000
                            ).toLocaleString(i18n.language)
                          })}
                        </p>
                      )}
                      <p>
                        {t('settings.system.binaryPath', {
                          value:
                            dependency.value.path ||
                            t('settings.system.unknownPath')
                        })}
                      </p>
                    </div>
                  </details>
                ))
              ) : (
                <p role="status" className="k-muted">
                  {t(
                    runtimeChecking
                      ? 'settings.system.runtimeLoading'
                      : 'settings.system.diagnosticsFailed'
                  )}
                </p>
              )}
            </div>
            <div className="k-wrap pref-diagnostics">
              <button className="k-button" onClick={diagnose}>
                <Stethoscope />
                {t('settings.system.viewDiagnostics')}
              </button>
              {logButton}
              <span className="k-muted k-text ms-auto">
                {t('settings.system.checkedAt', { value: toolsTime })}
              </span>
            </div>
          </>
        )}
      </section>
      {active && showDiagnostics && (
        <Dialog.Root open onOpenChange={setShowDiagnostics}>
          <Dialog.Portal>
            <Dialog.Overlay className="k-shade" />
            <PanelContent className="k-panel modal prefs-diagnostics">
              <header>
                <div>
                  <Dialog.Title className="k-subtitle k-wrap">
                    <Stethoscope />
                    {t('settings.system.diagnosticsTitle')}
                  </Dialog.Title>
                  <Dialog.Description className="k-text k-muted mt-2">
                    {t('settings.system.diagnosticsSubtitle')}
                  </Dialog.Description>
                </div>
                <Dialog.Close
                  className="k-icon"
                  aria-label={t('common.actions.close')}
                >
                  <X />
                </Dialog.Close>
              </header>
              {diagnosticsLoading && (
                <p role="status">{t('settings.system.diagnosticsLoading')}</p>
              )}
              {diagnosticsError && (
                <p role="alert">{t('settings.system.diagnosticsFailed')}</p>
              )}
              <dl className="k-row-list">
                {diagnostics &&
                  [
                    ['Kava', diagnostics.app_version],
                    ['Tauri', diagnostics.tauri_version],
                    [t('preferences.os'), diagnostics.os]
                  ].map(([name, value]) => (
                    <div className="k-line" key={name}>
                      <dt>{name}</dt>
                      <dd dir="auto">{value}</dd>
                    </div>
                  ))}
                {dependencyRows.map((dependency) => (
                  <div key={dependency.key} className="k-line">
                    <dt>{dependency.label}</dt>
                    <dd dir="auto">{version(dependency)}</dd>
                  </div>
                ))}
              </dl>
              <div className="k-text">
                <h4 className="font-bold mb-2">{t('preferences.toolPaths')}</h4>
                {dependencyRows.map(({ key, label, value }) => (
                  <p key={key} className="k-muted break-words" dir="auto">
                    {label} · {value.path || t('settings.system.unknownPath')}
                  </p>
                ))}
              </div>
              <footer>
                <Dialog.Close className="k-button">
                  {t('common.actions.close')}
                </Dialog.Close>
                {logButton}
              </footer>
            </PanelContent>
          </Dialog.Portal>
        </Dialog.Root>
      )}
      {active && view && expanded && (
        <UpdateDialog
          view={view}
          canceling={canceling}
          transfer={transfer}
          onCancel={() => void stopUpdate()}
          onHide={() => {
            setExpanded(false);
            if (!updateBusy) setView(null);
          }}
          onOpenFolder={() => {
            if (installerFolder) void handleOpenFolder(installerFolder);
          }}
        />
      )}
    </div>
  );
}
