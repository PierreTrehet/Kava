import { useEffect, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { AppShell } from '@/components/layout/AppShell';
import { PlaybackBar } from '@/components/player/PlaybackBar';
import { useShortcut } from '@/hooks/useShortcut';
import type { AppView } from '@/types/app';
import { DownloadsPage } from '@/pages/Downloads/DownloadsPage';
import { LibraryPage } from '@/pages/Library/LibraryPage';
import { SettingsPage } from '@/pages/Settings/SettingsPage';
import type { QueueItem } from '@/pages/Downloads/types';
import { usePreferencesStore } from '@/store/preferencesStore';
import { usePlayerStore } from '@/store/playerStore';
import { useRuntimeHealthStore } from '@/store/runtimeHealthStore';
import { i18n } from '@/lib/i18n';
import { isTauriApp, setMiniPlayerWindow, setWindowAlwaysOnTop } from '@/lib/tauri';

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

  const [activeView, setActiveView] = useState<AppView>(() =>
    isTauriApp()
      ? 'downloads'
      : resolveBrowserView(window.location.hash)
  );
  const [supplementCollapsed, setSupplementCollapsed] = useState(false);
  const [miniPlayerPinned, setMiniPlayerPinned] = useState(false);
  const [miniPlayerAlwaysOnTop, setMiniPlayerAlwaysOnTop] = useState(false);
  const [viewport, setViewport] = useState(getViewport);
  const appliedMiniModeRef = useRef(false);
  const [selectedQueueItem, setSelectedQueueItem] = useState<QueueItem | null>(
    null
  );
  const [librarySupplementPane, setLibrarySupplementPane] = useState<ReactNode | null>(
    null
  );
  const [librarySelectedId, setLibrarySelectedId] = useState<string | null>(null);
  const currentPlaybackId = usePlayerStore((state) => state.currentId);
  const playbackQueueLength = usePlayerStore((state) => state.queue.length);
  const language = usePreferencesStore((state) => state.language);
  const updatesAuto = usePreferencesStore((state) => state.updatesAuto);
  const hydratePreferences = usePreferencesStore((state) => state.hydrate);
  const preferencesHydrated = usePreferencesStore((state) => state.hydrated);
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

  let content: JSX.Element = <div />;
  let supplement: ReactNode | undefined;

  switch (activeView) {
    case 'downloads':
      content = (
        <DownloadsPage
          selectedItem={selectedQueueItem}
          onSelectItem={setSelectedQueueItem}
        />
      );
      break;
    case 'library':
      content = (
        <LibraryPage
          onRightPaneChange={setLibrarySupplementPane}
          onPrimarySelectionChange={setLibrarySelectedId}
        />
      );
      supplement = librarySupplementPane ?? undefined;
      break;
    case 'settings':
      content = <SettingsPage />;
      supplement = undefined;
      break;
    default:
      content = (
        <DownloadsPage
          selectedItem={selectedQueueItem}
          onSelectItem={setSelectedQueueItem}
        />
      );
  }

  useEffect(() => {
    if (i18n.language !== language) {
      void i18n.changeLanguage(language);
    }
  }, [language]);

  useEffect(() => {
    const handleResize = () => {
      setViewport(getViewport());
    };

    window.addEventListener('resize', handleResize);
    return () => {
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
    if (!preferencesHydrated) {
      return;
    }
    if (!updatesAuto) {
      resetStartupToast();
      return;
    }
    checkRuntime(true).catch((error) => {
      console.error('app: failed to check runtime dependencies', error);
    });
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
    const nextMiniState = !miniPlayerMode;
    const success = await setMiniPlayerWindow(nextMiniState);
    if (!success) {
      toast.error(i18n.t('playbackBar.windowToggleFailed', {
        defaultValue: 'Impossible de changer le mode de fenêtre.'
      }));
      return;
    }
    appliedMiniModeRef.current = nextMiniState;
    setMiniPlayerPinned(nextMiniState);
  };

  const handleToggleMiniPlayerAlwaysOnTop = async () => {
    const nextValue = !miniPlayerAlwaysOnTop;
    const success = await setWindowAlwaysOnTop(nextValue);
    if (!success) {
      toast.error(i18n.t('playbackBar.pinToggleFailed', {
        defaultValue: 'Impossible de modifier le mode premier plan.'
      }));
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
        toast.error(i18n.t('playbackBar.windowToggleFailed', {
          defaultValue: 'Impossible de changer le mode de fenêtre.'
        }));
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
      <div className="flex h-dvh min-h-dvh flex-col overflow-hidden bg-transparent">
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
