import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { AppShell } from '@/components/layout/AppShell';
import { useShortcut } from '@/hooks/useShortcut';
import type { AppView } from '@/types/app';
import { DownloadsPage } from '@/pages/Downloads/DownloadsPage';
import { DetailPane } from '@/pages/Downloads/DetailPane';
import { LibraryPage } from '@/pages/Library/LibraryPage';
import { SettingsPage } from '@/pages/Settings/SettingsPage';
import type {
  QueueItem,
  AnalyzeMeta,
  AnalysisStatus
} from '@/pages/Downloads/types';
import { usePreferencesStore } from '@/store/preferencesStore';
import { useRuntimeHealthStore } from '@/store/runtimeHealthStore';
import { i18n } from '@/lib/i18n';

function App() {
  const [activeView, setActiveView] = useState<AppView>('downloads');
  const [selectedQueueItem, setSelectedQueueItem] = useState<QueueItem | null>(
    null
  );
  const [analysisPreview, setAnalysisPreview] = useState<{
    status: AnalysisStatus;
    meta: AnalyzeMeta | null;
    error?: string | null;
    url: string;
  }>({ status: 'idle', meta: null, error: null, url: '' });
  const [libraryRightPane, setLibraryRightPane] = useState<ReactNode | null>(
    null
  );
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

  const handleAnalysisMetaChange = useCallback(
    (payload: {
      status: AnalysisStatus;
      meta: AnalyzeMeta | null;
      error?: string | null;
      url: string;
    }) => {
      setAnalysisPreview({
        status: payload.status,
        meta: payload.meta,
        error: payload.error ?? null,
        url: payload.url
      });
    },
    []
  );

  useShortcut('ctrl+j', () => setActiveView('downloads'));
  useShortcut('ctrl+l', () => setActiveView('library'));
  useShortcut(['ctrl+;', 'ctrl+,'], () => setActiveView('settings'));

  const handleNavigate = (view: AppView) => {
    setActiveView(view);
    if (view !== 'downloads') {
      setSelectedQueueItem(null);
    }
  };

  let mainContent: JSX.Element = <div />;
  let rightPane: ReactNode | undefined;

  switch (activeView) {
    case 'downloads':
      mainContent = (
        <DownloadsPage
          selectedItem={selectedQueueItem}
          onSelectItem={setSelectedQueueItem}
          onAnalysisMetaChange={handleAnalysisMetaChange}
        />
      );
      rightPane = (
        <DetailPane item={selectedQueueItem} analysis={analysisPreview} />
      );
      break;
    case 'library':
      mainContent = <LibraryPage onRightPaneChange={setLibraryRightPane} />;
      rightPane = libraryRightPane ?? undefined;
      break;
    case 'settings':
      mainContent = <SettingsPage />;
      rightPane = undefined;
      break;
    default:
      mainContent = (
        <DownloadsPage
          selectedItem={selectedQueueItem}
          onSelectItem={setSelectedQueueItem}
        />
      );
      rightPane = <DetailPane item={selectedQueueItem} />;
  }

  useEffect(() => {
    if (i18n.language !== language) {
      void i18n.changeLanguage(language);
    }
  }, [language]);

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

  return (
    <AppShell
      activeView={activeView}
      onNavigate={handleNavigate}
      main={mainContent}
      right={rightPane}
      mainBare={activeView === 'settings'}
    />
  );
}

export default App;
