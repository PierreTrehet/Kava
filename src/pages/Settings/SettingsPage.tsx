import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { open as openDialog } from '@tauri-apps/api/dialog';
import { exists, createDir } from '@tauri-apps/api/fs';
import { homeDir, join } from '@tauri-apps/api/path';
import {
  checkForUpdatesNow,
  getDiagnostics,
  getPreferences,
  installAppUpdate,
  openPath,
  openLogsFolder,
  updatePreferences,
  type AppUpdateSnapshot,
  type DiagnosticsInfo,
  type PreferencesSnapshot,
  type PreferencesUpdatePayload,
  type RuntimeDependencyKey,
  type RuntimeBinaryHealth,
  type RuntimeHealthSnapshot
} from '@/lib/ipc';
import { isTauriApp } from '@/lib/tauri';
import { LANGUAGE_DEFINITIONS, type SupportedLanguage } from '@/data/languages';
import {
  usePreferencesStore,
  type DownloadQuality
} from '@/store/preferencesStore';
import { useRuntimeHealthStore } from '@/store/runtimeHealthStore';

type SettingsDraft = {
  audioDir: string;
  videoDir: string;
  downloadQuality: DownloadQuality;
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
  key: RuntimeDependencyKey;
  label: string;
  value: RuntimeBinaryHealth;
};

type SystemDependencyKey = RuntimeDependencyKey | 'app';

type SystemDependencyDescriptor = {
  key: SystemDependencyKey;
  label: string;
  localVersion?: string | null;
  latestVersion?: string | null;
  status: RuntimeBinaryHealth['status'];
  updateAvailable: boolean;
  updateSupported: boolean;
};

const WINDOWS_DRIVE_ROOT = /^[A-Za-z]:[\\/]?$/;
const WINDOWS_UNC_ROOT = /^\\\\[^\\\/]+\\[^\\\/]+[\\/]?$/;

const normalizeSettingsPath = (value: string): string => {
  const trimmed = value.trim();
  if (!trimmed) {
    return '';
  }

  const isProbablyWindowsPath =
    /^[A-Za-z]:/.test(trimmed) || trimmed.startsWith('\\\\');
  let normalized = isProbablyWindowsPath
    ? trimmed.replace(/\//g, '\\')
    : trimmed.replace(/\\/g, '/');

  if (
    WINDOWS_DRIVE_ROOT.test(normalized) ||
    WINDOWS_UNC_ROOT.test(normalized) ||
    normalized === '/'
  ) {
    return normalized;
  }

  normalized = normalized.replace(/[\\/]+$/, '');
  return normalized || trimmed;
};

const compactBinaryVersion = (
  key: SystemDependencyKey,
  rawValue: string | null | undefined
): string | null => {
  const value = rawValue?.trim();
  if (!value) {
    return null;
  }

  if (key === 'app') {
    return value.replace(/^v/i, '');
  }

  if (key === 'ytDlp') {
    const match = value.match(/^(\d{4}\.\d{2}\.\d{2})/);
    return match?.[1] ?? value;
  }

  return value;
};

const getDependencyValue = (
  snapshot: RuntimeHealthSnapshot,
  key: RuntimeDependencyKey
): RuntimeBinaryHealth => {
  switch (key) {
    case 'ytDlp':
      return snapshot.ytDlp;
    case 'ffmpeg':
      return snapshot.ffmpeg;
    case 'mpv':
      return snapshot.mpv;
  }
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

const normalizeLanguage = (
  value: string | null | undefined
): SupportedLanguage => {
  if (!value) {
    return 'fr';
  }
  if (value === 'pt-BR') {
    return 'pt-BR';
  }
  if (value === 'zh-Hans') {
    return 'zh-Hans';
  }
  if (value.includes('-')) {
    const lowered = value.toLowerCase();
    if (lowered.startsWith('pt')) {
      return 'pt-BR';
    }
    if (lowered.startsWith('zh')) {
      return 'zh-Hans';
    }
  }
  const lowered = value.toLowerCase();
  switch (lowered) {
    case 'fr':
      return 'fr';
    case 'en':
      return 'en';
    case 'es':
      return 'es';
    case 'pt':
      return 'pt-BR';
    case 'de':
      return 'de';
    case 'it':
      return 'it';
    case 'id':
      return 'id';
    case 'zh':
      return 'zh-Hans';
    case 'ar':
      return 'ar';
    case 'tr':
      return 'tr';
    default:
      return 'fr';
  }
};

const areDraftsEqual = (
  a: SettingsDraft | null,
  b: SettingsDraft | null
): boolean => {
  if (!a || !b) {
    return false;
  }
  return (
    a.audioDir === b.audioDir &&
    a.videoDir === b.videoDir &&
    a.downloadQuality === b.downloadQuality &&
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

const resolveSystemLanguage = (): SupportedLanguage => {
  if (typeof window === 'undefined') {
    return 'fr';
  }
  return normalizeLanguage(
    window.navigator.language || window.navigator.language
  );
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

const anchorClass =
  'text-sm font-semibold text-emerald transition hover:text-emerald/80 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald/40';

export function SettingsPage() {
  const { t, i18n } = useTranslation();
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const [savedSnapshot, setSavedSnapshot] = useState<SettingsDraft | null>(
    null
  );
  const [preferencesMeta, setPreferencesMeta] =
    useState<PreferencesSnapshot | null>(null);
  const [saving, setSaving] = useState(false);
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
  const [diagnostics, setDiagnostics] = useState<DiagnosticsInfo | null>(null);
  const [diagnosticsLoading, setDiagnosticsLoading] = useState(false);
  const [diagnosticsError, setDiagnosticsError] = useState<string | null>(null);
  const [appUpdate, setAppUpdate] = useState<AppUpdateSnapshot | null>(null);
  const [appUpdateChecking, setAppUpdateChecking] = useState(false);
  const [appUpdateInstalling, setAppUpdateInstalling] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const systemLanguage = useMemo(() => resolveSystemLanguage(), []);
  const runtimeSnapshot = useRuntimeHealthStore((state) => state.snapshot);
  const runtimeChecking = useRuntimeHealthStore((state) => state.checking);
  const runtimeUpdating = useRuntimeHealthStore((state) => state.updating);
  const checkRuntime = useRuntimeHealthStore((state) => state.check);
  const updateRuntimeDependencies = useRuntimeHealthStore(
    (state) => state.updateAll
  );

  const syncStoreFromSnapshot = useCallback((snapshot: PreferencesSnapshot) => {
    const normalizedQuality = normalizeQuality(snapshot.downloadQuality);
    const normalizedLanguage = normalizeLanguage(snapshot.language);
    usePreferencesStore.setState((state) => ({
      ...state,
      downloadQuality: normalizedQuality,
      language: normalizedLanguage,
      languageAuto: Boolean(snapshot.languageAuto),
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

  const refreshAppUpdate = useCallback(async () => {
    setAppUpdateChecking(true);
    try {
      const snapshot = await checkForUpdatesNow();
      setAppUpdate(snapshot);
      return snapshot;
    } catch (error) {
      console.error('settings: failed to check app update', error);
      const fallback: AppUpdateSnapshot = {
        checkedAt: new Date().toISOString(),
        currentVersion: diagnostics?.app_version ?? '0.1.1',
        latestVersion: null,
        status: 'error',
        updateAvailable: false,
        updateSupported: false,
        remoteError: error instanceof Error ? error.message : String(error),
        releaseUrl: null
      };
      setAppUpdate(fallback);
      return fallback;
    } finally {
      setAppUpdateChecking(false);
    }
  }, [diagnostics?.app_version]);

  useEffect(() => {
    setLoading(true);
    hydratePreferences().catch((error) => {
      console.error('settings: failed to load preferences', error);
      toast.error(t('settings.feedback.loadFailed'));
      setLoading(false);
    });
  }, [hydratePreferences, t]);

  useEffect(() => {
    if (runtimeSnapshot || runtimeChecking) {
      return;
    }
    checkRuntime(false).catch((error) => {
      console.error('settings: failed to collect runtime health', error);
    });
  }, [checkRuntime, runtimeChecking, runtimeSnapshot]);

  useEffect(() => {
    if (appUpdate || appUpdateChecking) {
      return;
    }
    void refreshAppUpdate();
  }, [appUpdate, appUpdateChecking, refreshAppUpdate]);

  useEffect(() => {
    let cancelled = false;
    setDiagnosticsLoading(true);
    setDiagnosticsError(null);
    getDiagnostics()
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
      const trimmed = normalizeSettingsPath(input);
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
        existsFlag = await exists(resolved);
      } catch (error) {
        console.warn('settings: unable to verify path existence', error);
      }
      return { resolved, exists: existsFlag, loading: false };
    },
    []
  );

  useEffect(() => {
    let cancelled = false;
    if (!draft) {
      return;
    }
    setAudioPath((prev) => ({ ...prev, loading: true }));
    resolvePath(draft.audioDir).then((status) => {
      if (!cancelled) {
        setAudioPath(status);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [draft?.audioDir, resolvePath]);

  useEffect(() => {
    let cancelled = false;
    if (!draft) {
      return;
    }
    setVideoPath((prev) => ({ ...prev, loading: true }));
    resolvePath(draft.videoDir).then((status) => {
      if (!cancelled) {
        setVideoPath(status);
      }
    });
    return () => {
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
        updatesAuto: snapshot.updatesAuto ?? true
      };
      setSavedSnapshot(updatedDraft);
      setDraft(updatedDraft);
      setLastSavedAt(snapshot.savedAt ?? new Date().toISOString());
      setPreferencesMeta(snapshot);
      syncStoreFromSnapshot(snapshot);
      toast.success(t('settings.feedback.saved'), { id: 'settings-saved' });
    } catch (error) {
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
    if (areDraftsEqual(draft, savedSnapshot)) {
      return undefined;
    }
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
    }
    debounceRef.current = setTimeout(() => {
      void persistDraft();
    }, 400);
    return () => {
      if (debounceRef.current) {
        clearTimeout(debounceRef.current);
      }
    };
  }, [draft, savedSnapshot, persistDraft]);

  const handleBrowse = useCallback(async (field: 'audioDir' | 'videoDir') => {
    if (!isTauriApp()) {
      return;
    }
    const result = await openDialog({ directory: true });
    if (!result) {
      return;
    }
    const path = Array.isArray(result) ? result[0] : result;
    setDraft((prev) => (prev ? { ...prev, [field]: path } : prev));
  }, []);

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
        await createDir(meta.resolved, { recursive: true });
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
  const runtimeDependencyRows = useMemo<RuntimeDependencyDescriptor[]>(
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
              key: 'mpv',
              label: 'MPV',
              value: runtimeSnapshot.mpv
            }
          ]
        : [],
    [runtimeSnapshot]
  );

  const systemRows = useMemo<SystemDependencyDescriptor[]>(() => {
    const rows: SystemDependencyDescriptor[] = [];
    if (appUpdate) {
      rows.push({
        key: 'app',
        label: 'Kava',
        localVersion: appUpdate.currentVersion,
        latestVersion: appUpdate.latestVersion,
        status: appUpdate.status,
        updateAvailable: appUpdate.updateAvailable,
        updateSupported: appUpdate.updateSupported
      });
    }

    rows.push(
      ...runtimeDependencyRows.map((dependency) => ({
        key: dependency.key,
        label: dependency.label,
        localVersion: dependency.value.localVersion,
        latestVersion: dependency.value.latestVersion,
        status: dependency.value.status,
        updateAvailable: dependency.value.updateAvailable,
        updateSupported: dependency.value.updateSupported
      }))
    );

    return rows;
  }, [appUpdate, runtimeDependencyRows]);

  const latestCheckedAt = useMemo(() => {
    const timestamps = [
      runtimeSnapshot?.checkedAt,
      appUpdate?.checkedAt
    ].filter(Boolean) as string[];
    if (timestamps.length === 0) {
      return null;
    }
    return timestamps.sort().at(-1) ?? null;
  }, [appUpdate?.checkedAt, runtimeSnapshot?.checkedAt]);

  const systemBusy =
    runtimeChecking ||
    runtimeUpdating ||
    appUpdateChecking ||
    appUpdateInstalling;

  const resolveRuntimeMessage = useCallback(
    (code: string | null | undefined) => {
      switch ((code ?? '').trim().toUpperCase()) {
        case 'QUEUE_BUSY':
          return t('settings.system.errors.queueBusy');
        case 'CHECKSUM_FAILED':
          return t('settings.system.errors.checksumFailed');
        case 'NETWORK_FAILED':
          return t('settings.system.errors.networkFailed');
        case 'UNSUPPORTED_ENV':
          return t('settings.system.errors.unsupportedEnv');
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

  const describeLatestVersion = useCallback(
    (dependency: SystemDependencyDescriptor) => {
      return dependency.latestVersion ?? t('settings.system.latestUnavailable');
    },
    [t]
  );

  const handleCheckRuntimeNow = useCallback(async () => {
    setAppUpdateInstalling(true);
    try {
      const [runtimeResult, appResult] = await Promise.allSettled([
        checkRuntime(true),
        refreshAppUpdate()
      ]);

      const runtimeStatus =
        runtimeResult.status === 'fulfilled' ? runtimeResult.value : null;
      const appStatus =
        appResult.status === 'fulfilled' ? appResult.value : null;

      const runtimeError =
        runtimeStatus?.remoteError ??
        (runtimeResult.status === 'rejected'
          ? runtimeResult.reason instanceof Error
            ? runtimeResult.reason.message
            : String(runtimeResult.reason)
          : null);
      const appError =
        appStatus?.remoteError ??
        (appResult.status === 'rejected'
          ? appResult.reason instanceof Error
            ? appResult.reason.message
            : String(appResult.reason)
          : null);

      const updatedLabels: string[] = [];
      const runtimeLabelsToUpdate = runtimeStatus
        ? (
            [
              ['ytDlp', 'yt-dlp'],
              ['ffmpeg', 'FFmpeg'],
              ['mpv', 'MPV']
            ] as const
          )
            .filter(([key]) => {
              const dependency = getDependencyValue(runtimeStatus, key);
              return (
                dependency.updateSupported &&
                (!dependency.present || dependency.updateAvailable)
              );
            })
            .map(([, label]) => label)
        : [];

      if (runtimeStatus && runtimeLabelsToUpdate.length > 0) {
        await updateRuntimeDependencies();
        updatedLabels.push(...runtimeLabelsToUpdate);
      }

      if (appStatus?.updateAvailable && appStatus.updateSupported) {
        toast.info(
          t('settings.system.appRestarting', {
            version:
              compactBinaryVersion('app', appStatus.latestVersion) ??
              appStatus.latestVersion ??
              ''
          })
        );
        await installAppUpdate();
        return;
      }

      if (updatedLabels.length > 0) {
        toast.success(
          t('settings.system.updateInstalledMany', {
            items: updatedLabels.join(', ')
          })
        );
      }

      if (appStatus?.updateAvailable && !appStatus.updateSupported) {
        toast.warning(t('settings.system.errors.unsupportedEnv'));
        return;
      }

      if (runtimeError) {
        toast.error(resolveRuntimeMessage(runtimeError));
        return;
      }

      if (appError) {
        toast.error(resolveRuntimeMessage(appError));
        return;
      }

      if (updatedLabels.length === 0) {
        toast.success(t('settings.system.upToDate'));
      }
    } catch (error) {
      console.error('settings: failed to refresh runtime health', error);
      toast.error(
        resolveRuntimeMessage(
          error instanceof Error ? error.message : String(error)
        )
      );
    } finally {
      setAppUpdateInstalling(false);
    }
  }, [
    checkRuntime,
    refreshAppUpdate,
    resolveRuntimeMessage,
    t,
    updateRuntimeDependencies
  ]);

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

  if (loading || !draft || !preferencesMeta) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex flex-1 items-center justify-center text-sm text-ink/60">
          {t('settings.loading')}
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3">
        <div className="mx-auto w-full max-w-5xl space-y-6 pb-28">
          <header className="sticky top-0 z-10 rounded-[28px] border border-white/45 bg-[linear-gradient(180deg,rgba(255,255,255,0.92),rgba(248,243,231,0.8))] p-5 shadow-card backdrop-blur-xl">
            <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
              <h1 className="text-3xl font-semibold tracking-tight text-ink">
                {t('settings.title')}
              </h1>
              <nav
                className="flex flex-wrap items-center gap-3"
                aria-label={t('settings.sections.navigation')}
              >
                <a className={anchorClass} href="#downloads">
                  {t('settings.sections.downloads')}
                </a>
                <a className={anchorClass} href="#language">
                  {t('settings.sections.language')}
                </a>
                <a className={anchorClass} href="#system">
                  {t('settings.sections.system')}
                </a>
              </nav>
            </div>
          </header>

          <section id="downloads" className="space-y-5">
            <header className="space-y-1">
              <h2 className="text-2xl font-semibold text-ink">
                {t('settings.downloads.title')}
              </h2>
              <p className="text-sm text-ink/60">
                {t('settings.downloads.description')}
              </p>
            </header>

            <div className="grid gap-4 xl:grid-cols-3">
              <div className="min-w-0 rounded-[28px] border border-emerald/12 bg-white/82 p-5 shadow-card">
                <label
                  className="text-sm font-semibold text-ink"
                  htmlFor="download-quality"
                >
                  {t('settings.downloads.defaultQualityLabel')}
                </label>
                <select
                  id="download-quality"
                  value={draft.downloadQuality}
                  onChange={(event) =>
                    setDraft((prev) =>
                      prev
                        ? {
                            ...prev,
                            downloadQuality: event.target
                              .value as DownloadQuality
                          }
                        : prev
                    )
                  }
                  className="mt-3 w-full rounded-[20px] border border-emerald/18 bg-white px-4 py-3 pr-10 text-[13px] text-ink transition focus:border-emerald/40 focus:outline-none focus:ring-2 focus:ring-emerald/15"
                >
                  {QUALITY_OPTIONS.map((option) => (
                    <option
                      key={option}
                      value={option}
                      className="bg-white text-ink"
                    >
                      {t(`settings.downloads.quality.${option}`)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="min-w-0 rounded-[28px] border border-emerald/12 bg-white/82 p-5 shadow-card">
                <label
                  className="text-sm font-semibold text-ink"
                  htmlFor="audio-dir"
                >
                  {t('settings.downloads.audioDirLabel')}
                </label>
                <div className="mt-3 flex flex-col gap-3">
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <input
                      id="audio-dir"
                      value={draft.audioDir}
                      onChange={(event) =>
                        setDraft((prev) =>
                          prev
                            ? { ...prev, audioDir: event.target.value }
                            : prev
                        )
                      }
                      className="min-w-0 flex-1 rounded-[18px] border border-emerald/18 bg-white px-3 py-3 text-sm text-ink transition focus:border-emerald/40 focus:outline-none focus:ring-2 focus:ring-emerald/15"
                    />
                    <button
                      type="button"
                      onClick={() => handleBrowse('audioDir')}
                      className="shrink-0 rounded-[18px] border border-emerald/20 bg-white px-4 py-3 text-sm font-semibold text-emerald transition hover:border-emerald/35 hover:bg-mint/25"
                    >
                      {t('settings.downloads.browse')}
                    </button>
                  </div>
                  {audioPath.resolved ? (
                    <div className="flex flex-wrap items-center gap-2 text-xs text-ink/60">
                      <span>
                        {t('settings.downloads.resolvedPath', {
                          path: audioPath.resolved
                        })}
                      </span>
                      {audioPath.loading ? (
                        <span>{t('settings.downloads.checking')}</span>
                      ) : audioPath.exists ? (
                        <button
                          type="button"
                          onClick={() => handleOpenFolder(audioPath.resolved)}
                          className="rounded-full border border-emerald/30 px-3 py-1 font-semibold text-emerald transition hover:border-emerald/45 hover:bg-mint/25"
                        >
                          {t('settings.downloads.open')}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            handleCreateFolder(audioPath, 'audioDir')
                          }
                          className="rounded-full border border-coral/50 px-3 py-1 font-semibold text-coral transition hover:border-coral/70 hover:bg-coral/10"
                        >
                          {t('settings.downloads.create')}
                        </button>
                      )}
                    </div>
                  ) : null}
                  {!audioPath.loading &&
                  !audioPath.exists &&
                  audioPath.resolved ? (
                    <p className="text-xs text-coral">
                      {t('settings.downloads.missing')}
                    </p>
                  ) : null}
                </div>
              </div>

              <div className="min-w-0 rounded-[28px] border border-emerald/12 bg-white/82 p-5 shadow-card">
                <label
                  className="text-sm font-semibold text-ink"
                  htmlFor="video-dir"
                >
                  {t('settings.downloads.videoDirLabel')}
                </label>
                <div className="mt-3 flex flex-col gap-3">
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <input
                      id="video-dir"
                      value={draft.videoDir}
                      onChange={(event) =>
                        setDraft((prev) =>
                          prev
                            ? { ...prev, videoDir: event.target.value }
                            : prev
                        )
                      }
                      className="min-w-0 flex-1 rounded-[18px] border border-emerald/18 bg-white px-3 py-3 text-sm text-ink transition focus:border-emerald/40 focus:outline-none focus:ring-2 focus:ring-emerald/15"
                    />
                    <button
                      type="button"
                      onClick={() => handleBrowse('videoDir')}
                      className="shrink-0 rounded-[18px] border border-emerald/20 bg-white px-4 py-3 text-sm font-semibold text-emerald transition hover:border-emerald/35 hover:bg-mint/25"
                    >
                      {t('settings.downloads.browse')}
                    </button>
                  </div>
                  {videoPath.resolved ? (
                    <div className="flex flex-wrap items-center gap-2 text-xs text-ink/60">
                      <span>
                        {t('settings.downloads.resolvedPath', {
                          path: videoPath.resolved
                        })}
                      </span>
                      {videoPath.loading ? (
                        <span>{t('settings.downloads.checking')}</span>
                      ) : videoPath.exists ? (
                        <button
                          type="button"
                          onClick={() => handleOpenFolder(videoPath.resolved)}
                          className="rounded-full border border-emerald/30 px-3 py-1 font-semibold text-emerald transition hover:border-emerald/45 hover:bg-mint/25"
                        >
                          {t('settings.downloads.open')}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            handleCreateFolder(videoPath, 'videoDir')
                          }
                          className="rounded-full border border-coral/50 px-3 py-1 font-semibold text-coral transition hover:border-coral/70 hover:bg-coral/10"
                        >
                          {t('settings.downloads.create')}
                        </button>
                      )}
                    </div>
                  ) : null}
                  {!videoPath.loading &&
                  !videoPath.exists &&
                  videoPath.resolved ? (
                    <p className="text-xs text-coral">
                      {t('settings.downloads.missing')}
                    </p>
                  ) : null}
                </div>
              </div>
            </div>
          </section>

          <section id="language" className="space-y-5">
            <header className="space-y-1">
              <h2 className="text-2xl font-semibold text-ink">
                {t('settings.language.title')}
              </h2>
              <p className="text-sm text-ink/60">
                {t('settings.language.description')}
              </p>
            </header>

            <div className="rounded-[28px] border border-emerald/12 bg-white/82 p-6 shadow-card">
              <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_280px]">
                <div className="flex flex-col gap-2">
                  <label
                    className="text-sm font-semibold text-ink"
                    htmlFor="language-select"
                  >
                    {t('settings.language.selectLabel')}
                  </label>
                  <select
                    id="language-select"
                    value={draft.language}
                    disabled={draft.languageAuto}
                    onChange={(event) =>
                      setDraft((prev) =>
                        prev
                          ? {
                              ...prev,
                              language: event.target.value as SupportedLanguage
                            }
                          : prev
                      )
                    }
                    className="w-full rounded-[20px] border border-emerald/18 bg-white px-4 py-3 text-sm text-ink transition focus:border-emerald/40 focus:outline-none focus:ring-2 focus:ring-emerald/15 disabled:cursor-not-allowed disabled:bg-emerald/5 disabled:text-ink/40"
                  >
                    {LANGUAGE_DEFINITIONS.map((definition) => (
                      <option key={definition.code} value={definition.code}>
                        {t(definition.labelKey)}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="rounded-[22px] border border-emerald/10 bg-mint/15 p-4">
                  <label className="flex items-center gap-3 text-sm font-semibold text-ink">
                    <input
                      type="checkbox"
                      checked={draft.languageAuto}
                      onChange={(event) =>
                        setDraft((prev) =>
                          prev
                            ? {
                                ...prev,
                                languageAuto: event.target.checked,
                                language: event.target.checked
                                  ? systemLanguage
                                  : prev.language
                              }
                            : prev
                        )
                      }
                      className="h-4 w-4 rounded border border-emerald/40 text-emerald focus:ring-emerald/40"
                    />
                    {t('settings.language.autoLabel')}
                  </label>
                  <p className="mt-2 text-xs text-ink/60">
                    {t('settings.language.systemLabel', {
                      language: systemLanguageLabel
                    })}
                  </p>
                </div>
              </div>
            </div>
          </section>

          <section id="system" className="space-y-5">
            <header className="space-y-1">
              <h2 className="text-2xl font-semibold text-ink">
                {t('settings.system.title')}
              </h2>
              <p className="text-sm text-ink/60">
                {t('settings.system.description')}
              </p>
            </header>

            <div className="space-y-4 rounded-[28px] border border-emerald/12 bg-white/82 p-6 shadow-card">
              <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                <div className="flex flex-col gap-1">
                  <label className="flex items-center gap-3 text-sm font-semibold text-ink">
                    <input
                      type="checkbox"
                      checked={draft.updatesAuto}
                      onChange={(event) =>
                        setDraft((prev) =>
                          prev
                            ? { ...prev, updatesAuto: event.target.checked }
                            : prev
                        )
                      }
                      className="h-4 w-4 rounded border border-emerald/40 text-emerald focus:ring-emerald/40"
                    />
                    {t('settings.system.autoUpdateLabel')}
                  </label>
                  <p className="text-xs text-ink/60">
                    {t('settings.system.checkedAt', {
                      value: latestCheckedAt
                        ? new Date(latestCheckedAt).toLocaleString(
                            i18n.language
                          )
                        : t('settings.system.neverChecked')
                    })}
                  </p>
                </div>

                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    onClick={() => void handleCheckRuntimeNow()}
                    disabled={systemBusy}
                    className="rounded-[18px] border border-emerald/20 bg-white px-4 py-3 text-sm font-semibold text-emerald transition hover:border-emerald/35 hover:bg-mint/25 disabled:cursor-not-allowed disabled:border-emerald/10 disabled:text-ink/35"
                  >
                    {runtimeChecking || appUpdateChecking
                      ? t('settings.system.checkingNow')
                      : runtimeUpdating || appUpdateInstalling
                        ? t('settings.system.updatingAll')
                        : t('settings.system.checkNow')}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleOpenLogs()}
                    className="rounded-[18px] border border-emerald/20 bg-white px-4 py-3 text-sm font-semibold text-emerald transition hover:border-emerald/35 hover:bg-mint/25"
                  >
                    {t('settings.system.openLogs')}
                  </button>
                </div>
              </div>

              {runtimeSnapshot?.remoteError ? (
                <p className="text-sm text-coral">
                  {resolveRuntimeMessage(runtimeSnapshot.remoteError)}
                </p>
              ) : null}
              {!runtimeSnapshot?.remoteError && appUpdate?.remoteError ? (
                <p className="text-sm text-coral">
                  {resolveRuntimeMessage(appUpdate.remoteError)}
                </p>
              ) : null}

              <p className="text-sm text-ink/60">
                {t('settings.system.remoteScope')}
              </p>

              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                {systemRows.length > 0 ? (
                  systemRows.map((dependency) => (
                    <div
                      key={dependency.key}
                      className="rounded-[24px] border border-emerald/12 bg-white p-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-ink">
                          {dependency.label}
                        </span>
                        <span className="rounded-full bg-mint/30 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-emerald">
                          {describeDependencyStatus(dependency.status)}
                        </span>
                      </div>
                      <div className="mt-3 flex flex-col gap-1 text-xs text-ink/65">
                        <span>
                          {t('settings.system.localVersion', {
                            value:
                              compactBinaryVersion(
                                dependency.key,
                                dependency.localVersion
                              ) ?? t('settings.system.unknownVersion')
                          })}
                        </span>
                        <span>
                          {t('settings.system.latestVersion', {
                            value:
                              compactBinaryVersion(
                                dependency.key,
                                describeLatestVersion(dependency)
                              ) ?? describeLatestVersion(dependency)
                          })}
                        </span>
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="rounded-[24px] border border-emerald/12 bg-white p-4 text-sm text-ink/60 md:col-span-2 xl:col-span-4">
                    {t('settings.system.runtimeLoading')}
                  </div>
                )}
              </div>

              <div className="rounded-[24px] border border-emerald/12 bg-white p-5">
                <div className="flex flex-col gap-1">
                  <h3 className="text-sm font-semibold text-ink">
                    {t('settings.system.diagnosticsTitle')}
                  </h3>
                  <p className="text-xs text-ink/60">
                    {t('settings.system.diagnosticsSubtitle')}
                  </p>
                </div>
                <div className="mt-4 grid gap-2 text-xs text-ink/65 md:grid-cols-3">
                  {diagnosticsLoading ? (
                    <span>{t('settings.system.diagnosticsLoading')}</span>
                  ) : null}
                  {!diagnosticsLoading && diagnosticsError ? (
                    <span className="text-coral">
                      {t('settings.system.diagnosticsFailed')}
                    </span>
                  ) : null}
                  {!diagnosticsLoading && diagnostics ? (
                    <>
                      <span>
                        {t('settings.system.diagnostics.appVersion', {
                          value: diagnostics.app_version
                        })}
                      </span>
                      <span>
                        {t('settings.system.diagnostics.tauriVersion', {
                          value: diagnostics.tauri_version
                        })}
                      </span>
                      <span>
                        {t('settings.system.diagnostics.os', {
                          value: diagnostics.os
                        })}
                      </span>
                    </>
                  ) : null}
                </div>
              </div>
            </div>
          </section>

          <footer className="flex items-center justify-between gap-3 border-t border-emerald/10 pt-4 text-xs text-ink/60">
            <div className="flex items-center gap-2">
              {saving ? (
                <span>{t('settings.feedback.saving')}</span>
              ) : savedLabel ? (
                <span>{savedLabel}</span>
              ) : null}
            </div>
          </footer>
        </div>
      </div>
    </div>
  );
}
