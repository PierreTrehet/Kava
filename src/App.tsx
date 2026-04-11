import {
  startTransition,
  useEffect,
  useRef,
  useState,
  type ReactNode
} from 'react';
import { toast } from 'sonner';
import { AppShell } from '@/components/layout/AppShell';
import { PlaybackBar } from '@/components/player/PlaybackBar';
import { useShortcut } from '@/hooks/useShortcut';
import type { AppView } from '@/types/app';
import { DownloadsPage } from '@/pages/Downloads/DownloadsPage';
import { LibraryPage } from '@/pages/Library/LibraryPage';
import { SettingsPage } from '@/pages/Settings/SettingsPage';
import type { QueueItem } from '@/pages/Downloads/types';
import { checkForUpdatesNow, type DownloadJob } from '@/lib/ipc';
import { useConversionStore } from '@/store/conversionStore';
import { useLibraryStore, type LibraryEntry } from '@/store/libraryStore';
import { usePreferencesStore } from '@/store/preferencesStore';
import { usePlayerStore } from '@/store/playerStore';
import { useQueueStore } from '@/store/queueStore';
import { useRuntimeHealthStore } from '@/store/runtimeHealthStore';
import { i18n } from '@/lib/i18n';
import { resolveSourceLabel as resolveSourceDisplay } from '@/lib/sourceLabels';
import {
  isTauriApp,
  setMiniPlayerWindow,
  setWindowAlwaysOnTop,
  setWindowTransitionsDisabled
} from '@/lib/tauri';

const resolveBrowserView = (hash: string): AppView => {
  switch (hash.replace(/^#/, '').trim()) {
    case 'library':
      return 'library';
    case 'settings':
      return 'settings';
    case 'downloads':
    default:
      return 'downloads';
  }
};

const normalizeLibrarySource = (
  value?: DownloadJob['source']
): LibraryEntry['source'] => {
  switch ((value ?? '').toLowerCase().trim()) {
    case 'youtube':
    case 'soundcloud':
    case 'tiktok':
    case 'twitch':
    case 'instagram':
    case 'twitter':
    case 'rss':
      return (value ?? '').toLowerCase().trim() as LibraryEntry['source'];
    default:
      return 'unknown';
  }
};

const fallbackTitleFromPath = (path: string) => {
  const normalized = path.replace(/\\/g, '/');
  const filename = normalized.split('/').pop() ?? '';
  const stem = filename.replace(/\.[^.]+$/, '').trim();
  return stem || 'Sans titre';
};

const createLibraryEntryFromDownloadJob = (
  job: DownloadJob
): LibraryEntry | null => {
  if (job.state !== 'done' || !job.path?.trim()) {
    return null;
  }

  const source = normalizeLibrarySource(job.source);
  const webpageUrl = job.webpage_url ?? job.url ?? undefined;

  return {
    id: job.id,
    videoId: job.video_id ?? job.id,
    source,
    sourceLabel: resolveSourceDisplay(source, webpageUrl ?? null),
    kind: job.target,
    title: job.title?.trim() || fallbackTitleFromPath(job.path),
    uploader: job.uploader?.trim() || 'Inconnu',
    licenseLabel: job.license_label ?? undefined,
    path: job.path,
    artworkPath: job.thumb_url ?? undefined,
    webpageUrl,
    durationSec: job.duration_sec ?? undefined,
    sizeBytes: job.size_bytes ?? undefined,
    createdAt: job.created_at,
    playlistId: job.playlist_id ?? undefined,
    playlistName: job.playlist_name ?? undefined,
    folderId: job.folder_id ?? undefined,
    folderName: job.folder_name ?? undefined,
    folderPath: job.folder_path ?? undefined,
    folderKind: job.folder_kind ?? undefined
  };
};

function App() {
  const getViewport = () => ({
    width: typeof window === 'undefined' ? 1280 : window.innerWidth,
    height: typeof window === 'undefined' ? 800 : window.innerHeight
  });

  const initialViewport = getViewport();

  const [activeView, setActiveView] = useState<AppView>(() =>
    isTauriApp() ? 'downloads' : resolveBrowserView(window.location.hash)
  );
  const [supplementCollapsed, setSupplementCollapsed] = useState(false);
  const [miniPlayerPinned, setMiniPlayerPinned] = useState(false);
  const [miniPlayerAlwaysOnTop, setMiniPlayerAlwaysOnTop] = useState(false);
  const [viewport, setViewport] = useState(initialViewport);
  const appliedMiniModeRef = useRef(false);
  const viewportRef = useRef(initialViewport);
  const resizeFrameRef = useRef<number | null>(null);
  const [selectedQueueItem, setSelectedQueueItem] = useState<QueueItem | null>(
    null
  );
  const [librarySupplementPane, setLibrarySupplementPane] =
    useState<ReactNode | null>(null);
  const [librarySelectedId, setLibrarySelectedId] = useState<string | null>(
    null
  );
  const [libraryVisited, setLibraryVisited] = useState(false);
  const completedDownloadIdsRef = useRef<Set<string> | null>(null);
  const completedConversionIdsRef = useRef<Set<string> | null>(null);
  const appUpdateToastShownRef = useRef(false);

  const currentPlaybackId = usePlayerStore((state) => state.currentId);
  const playbackQueueLength = usePlayerStore((state) => state.queue.length);
  const hydrateLibrary = useLibraryStore((state) => state.hydrate);
  const refreshLibrarySnapshot = useLibraryStore(
    (state) => state.refreshSnapshot
  );
  const upsertLibraryEntry = useLibraryStore((state) => state.upsert);
  const markLibraryRescanNeeded = useLibraryStore(
    (state) => state.markRescanNeeded
  );
  const language = usePreferencesStore((state) => state.language);
  const updatesAuto = usePreferencesStore((state) => state.updatesAuto);
  const hydratePreferences = usePreferencesStore((state) => state.hydrate);
  const preferencesHydrated = usePreferencesStore((state) => state.hydrated);
  const queueJobs = useQueueStore((state) => state.jobs);
  const conversionJobs = useConversionStore((state) => state.jobs);
  const runtimeSnapshot = useRuntimeHealthStore((state) => state.snapshot);
  const checkRuntime = useRuntimeHealthStore((state) => state.check);
  const startupToastShown = useRuntimeHealthStore(
    (state) => state.startupToastShown
  );
  const markStartupToastShown = useRuntimeHealthStore(
    (state) => state.markStartupToastShown
  );
  const resetStartupToast = useRuntimeHealthStore(
    (state) => state.resetStartupToast
  );
  const hasPlaybackContext =
    Boolean(currentPlaybackId) || playbackQueueLength > 0;
  const autoMiniPlayer =
    hasPlaybackContext && (viewport.width < 980 || viewport.height < 580);
  const miniPlayerMode = miniPlayerPinned || autoMiniPlayer;
  const miniPlayerCompact = miniPlayerMode && viewport.width < 430;

  useShortcut('ctrl+j', () => setActiveView('downloads'));
  useShortcut('ctrl+l', () => setActiveView('library'));
  useShortcut(['ctrl+;', 'ctrl+,'], () => setActiveView('settings'));

  const handleNavigate = (view: AppView) => {
    setActiveView(view);
    if (view !== 'downloads') {
      setSelectedQueueItem(null);
    }
  };

  const shouldRenderLibrary = libraryVisited || activeView === 'library';

  let content: JSX.Element = <div />;
  let supplement: ReactNode | undefined;

  if (activeView === 'settings') {
    content = <SettingsPage />;
  } else {
    content = (
      <div className="relative flex h-full min-h-0 flex-1">
        {activeView === 'downloads' ? (
          <div className="absolute inset-0 min-h-0">
            <DownloadsPage
              selectedItem={selectedQueueItem}
              onSelectItem={setSelectedQueueItem}
            />
          </div>
        ) : null}
        {shouldRenderLibrary ? (
          <div
            className={
              activeView === 'library'
                ? 'absolute inset-0 min-h-0'
                : 'pointer-events-none invisible absolute inset-0 min-h-0'
            }
            aria-hidden={activeView !== 'library'}
          >
            <LibraryPage
              onRightPaneChange={setLibrarySupplementPane}
              onPrimarySelectionChange={setLibrarySelectedId}
            />
          </div>
        ) : null}
      </div>
    );

    if (activeView === 'library') {
      supplement = librarySupplementPane ?? undefined;
    }
  }

  useEffect(() => {
    if (activeView === 'library') {
      setLibraryVisited(true);
    }
  }, [activeView]);

  useEffect(() => {
    if (i18n.language !== language) {
      void i18n.changeLanguage(language);
    }
  }, [language]);

  useEffect(() => {
    if (!isTauriApp()) {
      return;
    }

    void setWindowTransitionsDisabled(true);
  }, []);

  useEffect(() => {
    const handleResize = () => {
      if (resizeFrameRef.current !== null) {
        window.cancelAnimationFrame(resizeFrameRef.current);
      }

      resizeFrameRef.current = window.requestAnimationFrame(() => {
        resizeFrameRef.current = null;
        const nextViewport = getViewport();
        const previousViewport = viewportRef.current;
        if (
          previousViewport.width === nextViewport.width &&
          previousViewport.height === nextViewport.height
        ) {
          return;
        }
        viewportRef.current = nextViewport;
        startTransition(() => {
          setViewport(nextViewport);
        });
      });
    };

    window.addEventListener('resize', handleResize);
    return () => {
      if (resizeFrameRef.current !== null) {
        window.cancelAnimationFrame(resizeFrameRef.current);
      }
      window.removeEventListener('resize', handleResize);
    };
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle(
      'kava-mini-player',
      miniPlayerMode
    );
    document.body.classList.toggle('kava-mini-player', miniPlayerMode);

    return () => {
      document.documentElement.classList.remove('kava-mini-player');
      document.body.classList.remove('kava-mini-player');
    };
  }, [miniPlayerMode]);

  useEffect(() => {
    if (isTauriApp()) {
      return undefined;
    }

    const handleHashChange = () => {
      setActiveView(resolveBrowserView(window.location.hash));
    };

    window.addEventListener('hashchange', handleHashChange);
    return () => {
      window.removeEventListener('hashchange', handleHashChange);
    };
  }, []);

  useEffect(() => {
    if (isTauriApp()) {
      return;
    }

    const nextHash = `#${activeView}`;
    if (window.location.hash !== nextHash) {
      window.history.replaceState(null, '', nextHash);
    }
  }, [activeView]);

  useEffect(() => {
    if (activeView !== 'library') {
      setSupplementCollapsed(false);
    }
  }, [activeView]);

  useEffect(() => {
    if (!preferencesHydrated) {
      hydratePreferences().catch((error) => {
        console.error('app: failed to hydrate preferences', error);
      });
    }
  }, [hydratePreferences, preferencesHydrated]);

  useEffect(() => {
    const preloadLibrary = async () => {
      try {
        await hydrateLibrary();
      } catch (error) {
        console.error('app: failed to hydrate library snapshot', error);
      }
    };

    void preloadLibrary();
  }, [hydrateLibrary]);

  useEffect(() => {
    const completedIds = new Set(
      queueJobs.filter((job) => job.state === 'done').map((job) => job.id)
    );
    if (completedDownloadIdsRef.current === null) {
      completedDownloadIdsRef.current = completedIds;
      return;
    }

    const previousCompletedIds = completedDownloadIdsRef.current;
    const newCompletedJobs = queueJobs.filter(
      (job) => job.state === 'done' && !previousCompletedIds?.has(job.id)
    );
    completedDownloadIdsRef.current = completedIds;
    if (newCompletedJobs.length > 0) {
      let needsSnapshotRefresh = false;

      for (const job of newCompletedJobs) {
        const entry = createLibraryEntryFromDownloadJob(job);
        if (!entry) {
          needsSnapshotRefresh = true;
          continue;
        }
        upsertLibraryEntry(entry);
        needsSnapshotRefresh = true;
      }

      if (needsSnapshotRefresh) {
        refreshLibrarySnapshot().catch((error) => {
          console.error(
            'app: failed to refresh library snapshot after download completion',
            error
          );
          markLibraryRescanNeeded();
        });
      }
    }
  }, [
    markLibraryRescanNeeded,
    queueJobs,
    refreshLibrarySnapshot,
    upsertLibraryEntry
  ]);

  useEffect(() => {
    const completedIds = new Set(
      conversionJobs.filter((job) => job.status === 'done').map((job) => job.id)
    );
    if (completedConversionIdsRef.current === null) {
      completedConversionIdsRef.current = completedIds;
      return;
    }

    const hasNewCompletion = [...completedIds].some(
      (id) => !completedConversionIdsRef.current?.has(id)
    );
    completedConversionIdsRef.current = completedIds;
    if (hasNewCompletion) {
      markLibraryRescanNeeded();
    }
  }, [conversionJobs, markLibraryRescanNeeded]);

  useEffect(() => {
    if (!preferencesHydrated) {
      return;
    }
    if (!updatesAuto) {
      resetStartupToast();
      return;
    }
    const runtimeTimer = window.setTimeout(() => {
      checkRuntime(true).catch((error) => {
        console.error('app: failed to check runtime dependencies', error);
      });
    }, 4500);

    return () => {
      window.clearTimeout(runtimeTimer);
    };
  }, [checkRuntime, preferencesHydrated, resetStartupToast, updatesAuto]);

  useEffect(() => {
    if (!preferencesHydrated) {
      return;
    }
    if (!updatesAuto) {
      appUpdateToastShownRef.current = false;
      return;
    }

    const appTimer = window.setTimeout(() => {
      checkForUpdatesNow()
        .then((snapshot) => {
          if (
            appUpdateToastShownRef.current ||
            snapshot.remoteError ||
            !snapshot.updateAvailable
          ) {
            return;
          }

          toast.warning(
            i18n.t('settings.system.startupIssues.appOutdated', {
              version: snapshot.latestVersion ?? 'latest'
            }),
            { id: 'app-update-health' }
          );
          appUpdateToastShownRef.current = true;
        })
        .catch((error) => {
          console.error('app: failed to check app update', error);
        });
    }, 5200);

    return () => {
      window.clearTimeout(appTimer);
    };
  }, [preferencesHydrated, updatesAuto]);

  useEffect(() => {
    if (!updatesAuto || startupToastShown || !runtimeSnapshot?.remoteChecked) {
      return;
    }

    const issues: string[] = [];
    if (!runtimeSnapshot.ytDlp.present) {
      issues.push(i18n.t('settings.system.startupIssues.ytdlpMissing'));
    } else if (runtimeSnapshot.ytDlp.updateAvailable) {
      issues.push(
        i18n.t('settings.system.startupIssues.ytdlpOutdated', {
          version: runtimeSnapshot.ytDlp.latestVersion ?? 'latest'
        })
      );
    }
    if (!runtimeSnapshot.ffmpeg.present) {
      issues.push(i18n.t('settings.system.startupIssues.ffmpegMissing'));
    } else if (runtimeSnapshot.ffmpeg.updateAvailable) {
      issues.push(
        i18n.t('settings.system.startupIssues.ffmpegOutdated', {
          version: runtimeSnapshot.ffmpeg.latestVersion ?? 'latest'
        })
      );
    }
    if (!runtimeSnapshot.mpv.present) {
      issues.push(i18n.t('settings.system.startupIssues.mpvMissing'));
    } else if (runtimeSnapshot.mpv.updateAvailable) {
      issues.push(
        i18n.t('settings.system.startupIssues.mpvOutdated', {
          version: runtimeSnapshot.mpv.latestVersion ?? 'latest'
        })
      );
    }

    if (issues.length === 0) {
      return;
    }

    toast.warning(i18n.t('settings.system.startupIssues.title'), {
      id: 'runtime-startup-health',
      description: issues.join(' ')
    });
    markStartupToastShown();
  }, [markStartupToastShown, runtimeSnapshot, startupToastShown, updatesAuto]);

  const handleToggleMiniPlayer = async () => {
    const previousPinned = miniPlayerPinned;
    const nextMiniState = !miniPlayerMode;
    appliedMiniModeRef.current = nextMiniState;
    startTransition(() => {
      setMiniPlayerPinned(nextMiniState);
    });

    const success = await setMiniPlayerWindow(nextMiniState);
    if (!success) {
      appliedMiniModeRef.current = miniPlayerMode;
      startTransition(() => {
        setMiniPlayerPinned(previousPinned);
      });
      toast.error(i18n.t('playbackBar.windowToggleFailed'));
      return;
    }
  };

  const handleToggleMiniPlayerAlwaysOnTop = async () => {
    const nextValue = !miniPlayerAlwaysOnTop;
    const success = await setWindowAlwaysOnTop(nextValue);
    if (!success) {
      toast.error(i18n.t('playbackBar.pinToggleFailed'));
      return;
    }
    setMiniPlayerAlwaysOnTop(nextValue);
  };

  useEffect(() => {
    if (!isTauriApp()) {
      return;
    }
    if (appliedMiniModeRef.current === miniPlayerMode) {
      return;
    }

    let cancelled = false;
    const syncMiniPlayerWindow = async () => {
      const success = await setMiniPlayerWindow(miniPlayerMode);
      if (!success) {
        toast.error(i18n.t('playbackBar.windowToggleFailed'));
        return;
      }
      if (!cancelled) {
        appliedMiniModeRef.current = miniPlayerMode;
      }
    };

    void syncMiniPlayerWindow();
    return () => {
      cancelled = true;
    };
  }, [miniPlayerMode]);

  useEffect(() => {
    if (!isTauriApp()) {
      return;
    }
    void setWindowAlwaysOnTop(miniPlayerMode && miniPlayerAlwaysOnTop);
  }, [miniPlayerAlwaysOnTop, miniPlayerMode]);

  if (miniPlayerMode) {
    return (
      <div className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-[#194f3d]">
        <PlaybackBar
          miniMode
          miniCompact={miniPlayerCompact}
          miniModeForced={miniPlayerPinned}
          onToggleMiniMode={handleToggleMiniPlayer}
          miniPlayerAlwaysOnTop={miniPlayerAlwaysOnTop}
          onToggleMiniPlayerAlwaysOnTop={handleToggleMiniPlayerAlwaysOnTop}
          preferredEntryId={activeView === 'library' ? librarySelectedId : null}
        />
      </div>
    );
  }

  return (
    <AppShell
      activeView={activeView}
      onNavigate={handleNavigate}
      content={content}
      supplement={supplement}
      footerPlayer={
        <PlaybackBar
          miniMode={false}
          miniCompact={false}
          miniModeForced={miniPlayerPinned}
          onToggleMiniMode={handleToggleMiniPlayer}
          miniPlayerAlwaysOnTop={miniPlayerAlwaysOnTop}
          onToggleMiniPlayerAlwaysOnTop={handleToggleMiniPlayerAlwaysOnTop}
          preferredEntryId={activeView === 'library' ? librarySelectedId : null}
        />
      }
      contentBare={activeView === 'settings'}
      sidebarCollapsed
      supplementCollapsed={supplementCollapsed}
      onToggleSupplement={() => setSupplementCollapsed((value) => !value)}
    />
  );
}

export default App;
