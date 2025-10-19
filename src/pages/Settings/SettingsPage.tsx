import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import * as Dialog from "@radix-ui/react-dialog";
import { open as openDialog } from "@tauri-apps/api/dialog";
import { exists, createDir } from "@tauri-apps/api/fs";
import { homeDir, join } from "@tauri-apps/api/path";
import {
  activateLicense,
  checkForUpdatesNow,
  getDiagnostics,
  getLicenseStatus,
  getPreferences,
  openLogsFolder,
  openPath,
  removeLicense,
  updatePreferences,
  verifyLicense,
  type DiagnosticsInfo,
  type LicenseStatusSnapshot,
  type PreferencesSnapshot,
  type UpdateStatusSnapshot,
  type PreferencesUpdatePayload
} from "@/lib/ipc";
import { LANGUAGE_DEFINITIONS, type SupportedLanguage } from "@/data/languages";
import { usePreferencesStore, type DownloadQuality } from "@/store/preferencesStore";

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

const QUALITY_OPTIONS: DownloadQuality[] = ["low", "medium", "high"];

const normalizeQuality = (value: string | null | undefined): DownloadQuality => {
  if (value === "low" || value === "medium") {
    return value;
  }
  return "high";
};

const normalizeLanguage = (value: string | null | undefined): SupportedLanguage => {
  if (!value) {
    return "fr";
  }
  if (value === "pt-BR") {
    return "pt-BR";
  }
  if (value === "zh-Hans") {
    return "zh-Hans";
  }
  if (value.includes("-")) {
    const lowered = value.toLowerCase();
    if (lowered.startsWith("pt")) {
      return "pt-BR";
    }
    if (lowered.startsWith("zh")) {
      return "zh-Hans";
    }
  }
  const lowered = value.toLowerCase();
  switch (lowered) {
    case "fr":
      return "fr";
    case "en":
      return "en";
    case "es":
      return "es";
    case "pt":
      return "pt-BR";
    case "de":
      return "de";
    case "it":
      return "it";
    case "id":
      return "id";
    case "zh":
      return "zh-Hans";
    case "ar":
      return "ar";
    case "tr":
      return "tr";
    default:
      return "fr";
  }
};

const areDraftsEqual = (a: SettingsDraft | null, b: SettingsDraft | null): boolean => {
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

const buildPreferencesDiff = (current: SettingsDraft, baseline: SettingsDraft | null): PreferencesUpdatePayload => {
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
    return date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  } catch (error) {
    console.warn("settings: unable to format saved time", error);
    return null;
  }
};

const resolveSystemLanguage = (): SupportedLanguage => {
  if (typeof window === "undefined") {
    return "fr";
  }
  return normalizeLanguage(window.navigator.language || window.navigator.language);
};

const resolveLanguageLabel = (language: SupportedLanguage, translate: (key: string) => string) => {
  const definition = LANGUAGE_DEFINITIONS.find((entry) => entry.code === language);
  return definition ? translate(definition.labelKey) : language;
};

const anchorClass = "text-sm font-semibold text-emerald transition hover:text-emerald/80 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald/40";

export function SettingsPage() {
  const { t, i18n } = useTranslation();
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const [savedSnapshot, setSavedSnapshot] = useState<SettingsDraft | null>(null);
  const [preferencesMeta, setPreferencesMeta] = useState<PreferencesSnapshot | null>(null);
  const [license, setLicense] = useState<LicenseStatusSnapshot | null>(null);
  const [licenseKey, setLicenseKey] = useState("");
  const [licenseBusy, setLicenseBusy] = useState(false);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatusSnapshot | null>(null);
  const [saving, setSaving] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [audioPath, setAudioPath] = useState<PathStatus>({ resolved: "", exists: true, loading: false });
  const [videoPath, setVideoPath] = useState<PathStatus>({ resolved: "", exists: true, loading: false });
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [diagnosticsLoading, setDiagnosticsLoading] = useState(false);
  const [diagnostics, setDiagnostics] = useState<DiagnosticsInfo | null>(null);
  const [diagnosticsError, setDiagnosticsError] = useState<string | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const systemLanguage = useMemo(() => resolveSystemLanguage(), []);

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
      const [prefSnapshot, licenseSnapshot] = await Promise.all([getPreferences(), getLicenseStatus()]);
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
      setLicense(licenseSnapshot);
    } finally {
      setLoading(false);
    }
  }, [syncStoreFromSnapshot]);

  useEffect(() => {
    setLoading(true);
    hydratePreferences().catch((error) => {
      console.error("settings: failed to load preferences", error);
      toast.error(t("settings.feedback.loadFailed"));
      setLoading(false);
    });
  }, [hydratePreferences, t]);

  const resolvePath = useCallback(async (input: string): Promise<PathStatus> => {
    const trimmed = input.trim();
    if (!trimmed) {
      return { resolved: "", exists: false, loading: false };
    }
    let resolved = trimmed;
    try {
      if (trimmed.startsWith("~")) {
        const home = await homeDir();
        const remainder = trimmed.slice(1).replace(/^([\\/]+)/, "");
        resolved = remainder ? await join(home, remainder) : home;
      }
    } catch (error) {
      console.warn("settings: unable to expand path", error);
    }
    let existsFlag = false;
    try {
      existsFlag = await exists(resolved);
    } catch (error) {
      console.warn("settings: unable to verify path existence", error);
    }
    return { resolved, exists: existsFlag, loading: false };
  }, []);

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
      toast.success(t("settings.feedback.saved"), { id: "settings-saved" });
    } catch (error) {
      console.error("settings: unable to persist preferences", error);
      toast.error(t("settings.feedback.saveFailed"));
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

  const handleBrowse = useCallback(
    async (field: "audioDir" | "videoDir") => {
      const result = await openDialog({ directory: true });
      if (!result) {
        return;
      }
      const path = Array.isArray(result) ? result[0] : result;
      setDraft((prev) => (prev ? { ...prev, [field]: path } : prev));
    },
    []
  );

  const handleOpenFolder = useCallback(async (path: string) => {
    if (!path) {
      return;
    }
    try {
      const result = await openPath(path);
      if (!result.ok) {
        throw new Error("OPEN_FAILED");
      }
    } catch (error) {
      console.error("settings: unable to open folder", error);
      toast.error(t("settings.downloads.errors.openFolder"));
    }
  }, [t]);

  const handleCreateFolder = useCallback(
    async (meta: PathStatus, field: "audioDir" | "videoDir") => {
      if (!meta.resolved) {
        return;
      }
      const confirmed = window.confirm(t("settings.downloads.createConfirmMessage"));
      if (!confirmed) {
        return;
      }
      try {
        await createDir(meta.resolved, { recursive: true });
        toast.success(t("settings.downloads.createSuccess"));
        setDraft((prev) => (prev ? { ...prev, [field]: meta.resolved } : prev));
      } catch (error) {
        console.error("settings: unable to create folder", error);
        toast.error(t("settings.downloads.createFailed"));
      }
    },
    [t]
  );

  const handleLicenseRefresh = useCallback(async () => {
    try {
      const snapshot = await getLicenseStatus();
      setLicense(snapshot);
    } catch (error) {
      console.error("settings: license status refresh failed", error);
      toast.error(t("settings.license.errors.refresh"));
    }
  }, [t]);

  const handleActivateLicense = useCallback(async () => {
    if (!licenseKey.trim()) {
      toast.error(t("settings.license.errors.emptyKey"));
      return;
    }
    setLicenseBusy(true);
    try {
      const snapshot = await activateLicense({ key: licenseKey.trim(), email: license?.email ?? undefined });
      setLicense(snapshot);
      setLicenseKey("");
      toast.success(t("settings.license.messages.activated"));
    } catch (error) {
      console.error("settings: license activation failed", error);
      toast.error(t("settings.license.errors.activate"));
    } finally {
      setLicenseBusy(false);
    }
  }, [licenseKey, license, t]);

  const handleVerifyLicense = useCallback(async () => {
    setLicenseBusy(true);
    try {
      const snapshot = await verifyLicense();
      setLicense(snapshot);
      toast.success(t("settings.license.messages.verified"));
    } catch (error) {
      console.error("settings: license verification failed", error);
      toast.error(t("settings.license.errors.verify"));
    } finally {
      setLicenseBusy(false);
    }
  }, [t]);

  const handleRemoveLicense = useCallback(async () => {
    const confirmed = window.confirm(t("settings.license.removeConfirm"));
    if (!confirmed) {
      return;
    }
    setLicenseBusy(true);
    try {
      const snapshot = await removeLicense();
      setLicense(snapshot);
      toast.success(t("settings.license.messages.removed"));
    } catch (error) {
      console.error("settings: license removal failed", error);
      toast.error(t("settings.license.errors.remove"));
    } finally {
      setLicenseBusy(false);
    }
  }, [t]);

  const handleCheckUpdates = useCallback(async () => {
    try {
      const status = await checkForUpdatesNow();
      setUpdateStatus(status);
      if (status.status === "update_available" && status.availableVersion) {
        toast.success(t("settings.system.updateAvailable", { version: status.availableVersion }));
      } else {
        toast(t("settings.system.upToDate"));
      }
    } catch (error) {
      console.error("settings: update check failed", error);
      toast.error(t("settings.system.updateFailed"));
    }
  }, [t]);

  const handleOpenLogs = useCallback(async () => {
    try {
      const result = await openLogsFolder();
      if (!result.ok) {
        throw new Error("OPEN_FAILED");
      }
    } catch (error) {
      console.error("settings: open logs failed", error);
      toast.error(t("settings.system.openLogsFailed"));
    }
  }, [t]);

  const handleDiagnostics = useCallback(() => {
    setDiagnosticsOpen(true);
    setDiagnosticsLoading(true);
    setDiagnosticsError(null);
    getDiagnostics()
      .then((snapshot) => {
        setDiagnostics(snapshot);
        setDiagnosticsLoading(false);
      })
      .catch((error) => {
        console.error("settings: diagnostics fetch failed", error);
        setDiagnosticsError(t("settings.system.diagnosticsFailed"));
        setDiagnosticsLoading(false);
      });
  }, [t]);

  const quotaInfo = useMemo(() => {
    if (!license || license.quotaLimit == null || license.quotaRemaining == null) {
      return null;
    }
    const limit = license.quotaLimit;
    const remaining = Math.max(0, license.quotaRemaining);
    const used = Math.min(limit, limit - remaining);
    const percent = limit > 0 ? (remaining / limit) * 100 : 0;
    return { limit, remaining, used, percent };
  }, [license]);

  const savedLabel = useMemo(() => {
    const formatted = formatSavedTime(lastSavedAt, i18n.language);
    return formatted ? t("settings.feedback.savedAt", { time: formatted }) : null;
  }, [lastSavedAt, i18n.language, t]);

  const systemLanguageLabel = useMemo(() => resolveLanguageLabel(systemLanguage, t), [systemLanguage, t]);

  if (loading || !draft || !preferencesMeta) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex flex-1 items-center justify-center text-sm text-ink/60">
          {t("settings.loading")}
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex-1 min-h-0 overflow-y-auto px-6 py-8">
        <div className="mx-auto w-full max-w-3xl space-y-12 pb-12">
        <header className="flex flex-col gap-4">
          <div>
            <h1 className="text-3xl font-semibold text-ink">{t("settings.title")}</h1>
            <p className="text-sm text-ink/70">{t("settings.subtitle")}</p>
          </div>
        <nav className="flex flex-wrap items-center gap-4" aria-label={t("settings.sections.navigation")}>
          <a className={anchorClass} href="#downloads">
            {t("settings.sections.downloads")}
          </a>
          <a className={anchorClass} href="#license">
            {t("settings.sections.license")}
          </a>
          <a className={anchorClass} href="#language">
            {t("settings.sections.language")}
          </a>
          <a className={anchorClass} href="#system">
            {t("settings.sections.system")}
          </a>
        </nav>
      </header>

      <section id="downloads" className="flex flex-col gap-6">
            <header className="space-y-1">
              <h2 className="text-xl font-semibold text-ink">{t("settings.downloads.title")}</h2>
              <p className="text-sm text-ink/60">{t("settings.downloads.description")}</p>
            </header>
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-2">
                <label className="text-sm font-semibold text-ink" htmlFor="download-quality">
                  {t("settings.downloads.defaultQualityLabel")}
                </label>
                <select
                  id="download-quality"
                  value={draft.downloadQuality}
                  onChange={(event) =>
                    setDraft((prev) =>
                      prev ? { ...prev, downloadQuality: event.target.value as DownloadQuality } : prev
                    )
                  }
                  className="w-full rounded-xl border border-emerald/30 bg-white px-4 py-2 text-sm text-ink transition focus:border-emerald/50 focus:outline-none focus:ring-2 focus:ring-emerald/20"
                >
                  {QUALITY_OPTIONS.map((option) => (
                    <option key={option} value={option}>
                      {t(`settings.downloads.quality.${option}`)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-col gap-2">
                <label className="text-sm font-semibold text-ink" htmlFor="audio-dir">
                  {t("settings.downloads.audioDirLabel")}
                </label>
                <div className="flex flex-col gap-2 rounded-xl border border-emerald/30 bg-white/80 p-4">
                  <div className="flex gap-2">
                    <input
                      id="audio-dir"
                      value={draft.audioDir}
                      onChange={(event) =>
                        setDraft((prev) => (prev ? { ...prev, audioDir: event.target.value } : prev))
                      }
                      className="flex-1 rounded-lg border border-emerald/20 bg-white px-3 py-2 text-sm text-ink transition focus:border-emerald/50 focus:outline-none focus:ring-2 focus:ring-emerald/20"
                    />
                    <button
                      type="button"
                      onClick={() => handleBrowse("audioDir")}
                      className="rounded-lg border border-emerald/40 px-3 py-2 text-sm font-semibold text-emerald transition hover:border-emerald/60 hover:bg-mint/20"
                    >
                      {t("settings.downloads.browse")}
                    </button>
                  </div>
                  {audioPath.resolved ? (
                    <div className="flex flex-wrap items-center gap-2 text-xs text-ink/60">
                      <span>{t("settings.downloads.resolvedPath", { path: audioPath.resolved })}</span>
                      {audioPath.loading ? (
                        <span>{t("settings.downloads.checking")}</span>
                      ) : audioPath.exists ? (
                        <button
                          type="button"
                          onClick={() => handleOpenFolder(audioPath.resolved)}
                          className="rounded-full border border-emerald/40 px-2 py-1 font-semibold text-emerald transition hover:border-emerald/60 hover:bg-mint/20"
                        >
                          {t("settings.downloads.open")}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleCreateFolder(audioPath, "audioDir")}
                          className="rounded-full border border-coral/60 px-2 py-1 font-semibold text-coral transition hover:border-coral/80 hover:bg-coral/10"
                        >
                          {t("settings.downloads.create")}
                        </button>
                      )}
                    </div>
                  ) : null}
                  {!audioPath.loading && !audioPath.exists && audioPath.resolved ? (
                    <p className="text-xs text-coral">{t("settings.downloads.missing")}</p>
                  ) : null}
                </div>
              </div>

              <div className="flex flex-col gap-2">
                <label className="text-sm font-semibold text-ink" htmlFor="video-dir">
                  {t("settings.downloads.videoDirLabel")}
                </label>
                <div className="flex flex-col gap-2 rounded-xl border border-emerald/30 bg-white/80 p-4">
                  <div className="flex gap-2">
                    <input
                      id="video-dir"
                      value={draft.videoDir}
                      onChange={(event) =>
                        setDraft((prev) => (prev ? { ...prev, videoDir: event.target.value } : prev))
                      }
                      className="flex-1 rounded-lg border border-emerald/20 bg-white px-3 py-2 text-sm text-ink transition focus:border-emerald/50 focus:outline-none focus:ring-2 focus:ring-emerald/20"
                    />
                    <button
                      type="button"
                      onClick={() => handleBrowse("videoDir")}
                      className="rounded-lg border border-emerald/40 px-3 py-2 text-sm font-semibold text-emerald transition hover:border-emerald/60 hover:bg-mint/20"
                    >
                      {t("settings.downloads.browse")}
                    </button>
                  </div>
                  {videoPath.resolved ? (
                    <div className="flex flex-wrap items-center gap-2 text-xs text-ink/60">
                      <span>{t("settings.downloads.resolvedPath", { path: videoPath.resolved })}</span>
                      {videoPath.loading ? (
                        <span>{t("settings.downloads.checking")}</span>
                      ) : videoPath.exists ? (
                        <button
                          type="button"
                          onClick={() => handleOpenFolder(videoPath.resolved)}
                          className="rounded-full border border-emerald/40 px-2 py-1 font-semibold text-emerald transition hover:border-emerald/60 hover:bg-mint/20"
                        >
                          {t("settings.downloads.open")}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleCreateFolder(videoPath, "videoDir")}
                          className="rounded-full border border-coral/60 px-2 py-1 font-semibold text-coral transition hover:border-coral/80 hover:bg-coral/10"
                        >
                          {t("settings.downloads.create")}
                        </button>
                      )}
                    </div>
                  ) : null}
                  {!videoPath.loading && !videoPath.exists && videoPath.resolved ? (
                    <p className="text-xs text-coral">{t("settings.downloads.missing")}</p>
                  ) : null}
                </div>
              </div>
            </div>
          </section>

          <section id="license" className="flex flex-col gap-6">
            <header className="space-y-1">
              <h2 className="text-xl font-semibold text-ink">{t("settings.license.title")}</h2>
              <p className="text-sm text-ink/60">{t("settings.license.description")}</p>
            </header>
            <div className="flex flex-col gap-4 rounded-2xl border border-emerald/20 bg-white/80 p-6">
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-sm font-semibold text-ink">
                    {t("settings.license.statusLabel")}: {t(`settings.license.status.${license?.status ?? "free"}`)} ·
                    {" "}
                    {t(`settings.license.plan.${license?.plan ?? "free"}`)}
                  </div>
                  <button
                    type="button"
                    className="text-sm font-semibold text-emerald underline-offset-2 hover:underline"
                    onClick={() => window.open("https://kava.app/account", "_blank")}
                  >
                    {t("settings.license.manage")}
                  </button>
                </div>
                {quotaInfo ? (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs text-ink/70">
                      <span>
                        {t("settings.license.quota", {
                          remaining: quotaInfo.remaining,
                          total: quotaInfo.limit
                        })}
                      </span>
                    </div>
                    <div className="h-1 w-full overflow-hidden rounded-full bg-emerald/10">
                      <div
                        className="h-full rounded-full bg-emerald transition-all"
                        style={{ width: `${quotaInfo.percent}%` }}
                      />
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-ink/60">{t("settings.license.quotaUnlimited")}</p>
                )}
              </div>

              <div className="flex flex-col gap-3">
                <label className="text-sm font-semibold text-ink" htmlFor="license-key">
                  {t("settings.license.keyLabel")}
                </label>
                <div className="flex flex-col gap-2 md:flex-row md:items-center">
                  <input
                    id="license-key"
                    value={licenseKey}
                    onChange={(event) => setLicenseKey(event.target.value)}
                    placeholder={t("settings.license.keyPlaceholder")}
                    className="flex-1 rounded-lg border border-emerald/30 bg-white px-3 py-2 text-sm text-ink transition focus:border-emerald/50 focus:outline-none focus:ring-2 focus:ring-emerald/20"
                  />
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={handleActivateLicense}
                      disabled={licenseBusy}
                    className={
                      licenseBusy
                        ? "rounded-lg px-4 py-2 text-sm font-semibold bg-emerald/40 text-white transition"
                        : "rounded-lg px-4 py-2 text-sm font-semibold bg-emerald text-white transition hover:bg-emerald/90"
                    }
                    >
                      {licenseBusy ? t("settings.license.working") : t("settings.license.activate")}
                    </button>
                    <button
                      type="button"
                      onClick={handleVerifyLicense}
                      disabled={licenseBusy}
                      className="rounded-lg border border-emerald/40 px-4 py-2 text-sm font-semibold text-emerald transition hover:border-emerald/60 hover:bg-mint/20"
                    >
                      {t("settings.license.verify")}
                    </button>
                  </div>
                </div>

                <div className="flex flex-col gap-2">
                  <label className="text-sm font-semibold text-ink" htmlFor="license-email">
                    {t("settings.license.emailLabel")}
                  </label>
                  <input
                    id="license-email"
                    value={license?.email ?? ""}
                    readOnly
                    placeholder={t("settings.license.emailPlaceholder")}
                    className="rounded-lg border border-emerald/20 bg-white px-3 py-2 text-sm text-ink/70"
                  />
                </div>

                <button
                  type="button"
                  onClick={handleRemoveLicense}
                  disabled={licenseBusy}
                  className="self-start rounded-lg border border-coral/40 px-4 py-2 text-sm font-semibold text-coral transition hover:border-coral/60 hover:bg-coral/10"
                >
                  {t("settings.license.remove")}
                </button>
              </div>
            </div>
          </section>

          <section id="language" className="flex flex-col gap-6">
            <header className="space-y-1">
              <h2 className="text-xl font-semibold text-ink">{t("settings.language.title")}</h2>
              <p className="text-sm text-ink/60">{t("settings.language.description")}</p>
            </header>
            <div className="flex flex-col gap-4 rounded-2xl border border-emerald/20 bg-white/80 p-6">
              <div className="flex flex-col gap-2">
                <label className="text-sm font-semibold text-ink" htmlFor="language-select">
                  {t("settings.language.selectLabel")}
                </label>
                <select
                  id="language-select"
                  value={draft.language}
                  disabled={draft.languageAuto}
                  onChange={(event) =>
                    setDraft((prev) =>
                      prev ? { ...prev, language: event.target.value as SupportedLanguage } : prev
                    )
                  }
                  className="w-full rounded-xl border border-emerald/30 bg-white px-4 py-2 text-sm text-ink transition focus:border-emerald/50 focus:outline-none focus:ring-2 focus:ring-emerald/20 disabled:cursor-not-allowed disabled:bg-emerald/5 disabled:text-ink/40"
                >
                  {LANGUAGE_DEFINITIONS.map((definition) => (
                    <option key={definition.code} value={definition.code}>
                      {t(definition.labelKey)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-col gap-1">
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
                              language: event.target.checked ? systemLanguage : prev.language
                            }
                          : prev
                      )
                    }
                    className="h-4 w-4 rounded border border-emerald/40 text-emerald focus:ring-emerald/40"
                  />
                  {t("settings.language.autoLabel")}
                </label>
                <p className="text-xs text-ink/60">{t("settings.language.systemLabel", { language: systemLanguageLabel })}</p>
              </div>
            </div>
          </section>

          <section id="system" className="flex flex-col gap-6">
            <header className="space-y-1">
              <h2 className="text-xl font-semibold text-ink">{t("settings.system.title")}</h2>
              <p className="text-sm text-ink/60">{t("settings.system.description")}</p>
            </header>
            <div className="flex flex-col gap-4 rounded-2xl border border-emerald/20 bg-white/80 p-6">
              <label className="flex items-center gap-3 text-sm font-semibold text-ink">
                <input
                  type="checkbox"
                  checked={draft.updatesAuto}
                  onChange={(event) =>
                    setDraft((prev) => (prev ? { ...prev, updatesAuto: event.target.checked } : prev))
                  }
                  className="h-4 w-4 rounded border border-emerald/40 text-emerald focus:ring-emerald/40"
                />
                {t("settings.system.autoUpdateLabel")}
              </label>
              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={handleCheckUpdates}
                  className="rounded-lg border border-emerald/30 px-4 py-2 text-sm font-semibold text-emerald transition hover:border-emerald/50 hover:bg-mint/20"
                >
                  {t("settings.system.checkNow")}
                </button>
                <button
                  type="button"
                  onClick={handleOpenLogs}
                  className="rounded-lg border border-emerald/30 px-4 py-2 text-sm font-semibold text-emerald transition hover:border-emerald/50 hover:bg-mint/20"
                >
                  {t("settings.system.openLogs")}
                </button>
                <button
                  type="button"
                  onClick={handleDiagnostics}
                  className="rounded-lg border border-emerald/30 px-4 py-2 text-sm font-semibold text-emerald transition hover:border-emerald/50 hover:bg-mint/20"
                >
                  {t("settings.system.viewDiagnostics")}
                </button>
              </div>
              {updateStatus ? (
                <p className="text-xs text-ink/60">
                  {updateStatus.status === "update_available" && updateStatus.availableVersion
                    ? t("settings.system.updateAvailable", { version: updateStatus.availableVersion })
                    : t("settings.system.upToDate")}
                </p>
              ) : null}
            </div>
          </section>

        <footer className="flex items-center justify-between gap-3 border-t border-emerald/10 pt-6 text-xs text-ink/60">
          <div className="flex items-center gap-2">
            {saving ? <span>{t("settings.feedback.saving")}</span> : savedLabel ? <span>{savedLabel}</span> : null}
          </div>
          <button type="button" className={anchorClass} onClick={handleLicenseRefresh}>
            {t("settings.feedback.refreshLicense")}
          </button>
        </footer>
      </div>
    </div>

    <Dialog.Root open={diagnosticsOpen} onOpenChange={setDiagnosticsOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/30 backdrop-blur-sm" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-full max-w-lg -translate-x-1/2 -translate-y-1/2 rounded-3xl bg-white p-6 shadow-2xl focus:outline-none">
          <div className="flex items-start justify-between">
            <div>
              <Dialog.Title className="text-lg font-semibold text-ink">{t("settings.system.diagnosticsTitle")}</Dialog.Title>
              <Dialog.Description className="text-sm text-ink/60">
                {t("settings.system.diagnosticsSubtitle")}
              </Dialog.Description>
            </div>
            <Dialog.Close className="rounded-full bg-mint/30 p-2 text-emerald transition hover:bg-mint/50">
              ×
            </Dialog.Close>
          </div>
          <div className="mt-4 space-y-2 text-sm text-ink/70">
            {diagnosticsLoading ? <p>{t("settings.system.diagnosticsLoading")}</p> : null}
            {diagnosticsError ? <p className="text-coral">{diagnosticsError}</p> : null}
            {diagnostics ? (
              <ul className="space-y-1">
                <li>{t("settings.system.diagnostics.appVersion", { value: diagnostics.app_version })}</li>
                <li>{t("settings.system.diagnostics.tauriVersion", { value: diagnostics.tauri_version })}</li>
                <li>{t("settings.system.diagnostics.os", { value: diagnostics.os })}</li>
                <li>{t("settings.system.diagnostics.ytdlp", { value: diagnostics.yt_dlp })}</li>
                <li>{t("settings.system.diagnostics.ffmpeg", { value: diagnostics.ffmpeg })}</li>
                <li>{t("settings.system.diagnostics.vlc", { value: diagnostics.libvlc })}</li>
              </ul>
            ) : null}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  </div>
);
}
