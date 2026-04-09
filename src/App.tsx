import { startTransition, useEffect, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { AppShell } from '@/components/layout/AppShell';
import { PlaybackBar } from '@/components/player/PlaybackBar';
import { useShortcut } from '@/hooks/useShortcut';
import type { AppView } from '@/types/app';
import { DownloadsPage } from '@/pages/Downloads/DownloadsPage';
import { LibraryPage } from '@/pages/Library/LibraryPage';
import { SettingsPage } from '@/pages/Settings/SettingsPage';
import type { QueueItem } from '@/pages/Downloads/types';
import { useConversionStore } from '@/store/conversionStore';
import { useLibraryStore } from '@/store/libraryStore';
import { usePreferencesStore } from '@/store/preferencesStore';
import { usePlayerStore } from '@/store/playerStore';
import { useQueueStore } from '@/store/queueStore';
import { useRuntimeHealthStore } from '@/store/runtimeHealthStore';
import { i18n } from '@/lib/i18n';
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
  const [selectedQueueItem, setSelectedQueueItem] = useState<QueueItem | null>(null);
  const [librarySupplementPane, setLibrarySupplementPane] = useState<ReactNode | null>(null);
  const [librarySelectedId, setLibrarySelectedId] = useState<string | null>(null);
  const [libraryVisited, setLibraryVisited] = useState(false);
  const completedDownloadIdsRef = useRef<Set<string> | null>(null);
  const completedConversionIdsRef = useRef<Set<string> | null>(null);

  const currentPlaybackId = usePlayerStore((state) => state.currentId);
  const playbackQueueLength = usePlayerStore((state) => state.queue.length);
  const hydrateLibrary = useLibraryStore((state) => state.hydrate);
  const rescanLibraryInBackground = useLibraryStore(
    (state) => state.rescanInBackground
  );
  const libraryHydrated = useLibraryStore((state) => state.hydrated);
  const language = usePreferencesStore((state) => state.language);
  const updatesAuto = usePreferencesStore((state) => state.updatesAuto);
  const hydratePreferences = usePreferencesStore((state) => state.hydrate);
  const preferencesHydrated = usePreferencesStore((state) => state.hydrated);
  const queueJobs = useQueueStore((state) => state.jobs);
  const refreshQueue = useQueueStore((state) => state.refresh);
  const conversionJobs = useConversionStore((state) => state.jobs);
  const refreshConversions = useConversionStore((state) => state.refresh);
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
  const hasPlaybackContext = Boolean(currentPlaybackId) || playbackQueueLength > 0;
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
    document.documentElement.classList.toggle('kava-mini-player', miniPlayerMode);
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
    if (!libraryHydrated || activeView !== 'library') {
      return;
    }

    const rescanTimer = window.setTimeout(() => {
      rescanLibraryInBackground().catch((error) => {
        console.error('app: failed to rescan library while viewing library', error);
      });
    }, 500);

    return () => {
      window.clearTimeout(rescanTimer);
    };
  }, [activeView, libraryHydrated, rescanLibraryInBackground]);

  useEffect(() => {
    refreshQueue().catch((error) => {
      console.error('app: failed to refresh queue snapshot', error);
    });
    refreshConversions().catch((error) => {
      console.error('app: failed to refresh conversion snapshot', error);
    });
  }, [refreshConversions, refreshQueue]);

  useEffect(() => {
    const completedIds = new Set(
      queueJobs.filter((job) => job.state === 'done').map((job) => job.id)
    );
    if (completedDownloadIdsRef.current === null) {
      completedDownloadIdsRef.current = completedIds;
      return;
    }

    const hasNewCompletion = [...completedIds].some(
      (id) => !completedDownloadIdsRef.current?.has(id)
    );
    completedDownloadIdsRef.current = completedIds;
    if (hasNewCompletion) {
      rescanLibraryInBackground({ force: true }).catch((error) => {
        console.error('app: failed to rescan library after download completion', error);
      });
    }
  }, [queueJobs, rescanLibraryInBackground]);

  useEffect(() => {
    const completedIds = new Set(
      conversionJobs
        .filter((job) => job.status === 'done')
        .map((job) => job.id)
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
      rescanLibraryInBackground({ force: true }).catch((error) => {
        console.error('app: failed to rescan library after conversion completion', error);
      });
    }
  }, [conversionJobs, rescanLibraryInBackground]);

  useEffect(() => {
    const handleFocus = () => {
      if (document.visibilityState !== 'visible' || activeView !== 'library') {
        return;
      }
      rescanLibraryInBackground().catch((error) => {
        console.error('app: failed to rescan library on focus', error);
      });
    };

    window.addEventListener('focus', handleFocus);
    return () => {
      window.removeEventListener('focus', handleFocus);
    };
  }, [activeView, rescanLibraryInBackground]);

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
    }
    if (!runtimeSnapshot.mpv.present) {
      issues.push(i18n.t('settings.system.startupIssues.mpvMissing'));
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
