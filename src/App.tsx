import { useDesk, showDesk, trackListening } from '@/store/deskStore';
import { NearbyHost } from '@/components/nearby/NearbyHost';
import { useLibraryEvents } from '@/hooks/useLibraryEvents';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState
} from 'react';
import { toast } from 'sonner';
import { useLibraryNavigation } from '@/store/libraryNavigation';
import { useFavoriteStore } from '@/store/favoriteStore';
import { AppShell } from '@/components/layout/AppShell';
import { PlaybackBar } from '@/components/player/PlaybackBar';
import { useMiniPlayer } from '@/hooks/useMiniPlayer';
import { useShortcut } from '@/hooks/useShortcut';
import type { AppView } from '@/types/app';
import { DownloadsPage } from '@/pages/Downloads/DownloadsPage';
import type { DownloadJob } from '@/lib/ipc';
import { useConversionStore } from '@/store/conversionStore';
import { useBatch, useBatchAlerts } from '@/components/conversion/batch';
import { FileDrop } from '@/components/conversion/FileDrop';
import {
  useLibraryStore,
  type LibraryEntry,
  type LibrarySelection
} from '@/store/libraryStore';
import { usePreferencesStore } from '@/store/preferencesStore';
import { usePlayerStore } from '@/store/playerStore';
import { useVideoStore } from '@/store/videoStore';
import {
  hasPlatformEngine,
  checkPlatforms,
  probeOnStartup
} from '@/lib/platformChecks';
import { useQueueStore } from '@/store/queueStore';
import { usePlaylistStore } from '@/store/playlistStore';
import { useRuntimeHealthStore } from '@/store/runtimeHealthStore';
import { i18n, setAppLanguage } from '@/lib/i18n';
import { librarySource } from '@/lib/sourceLabels';
import { isTauriApp, setWindowTransitionsDisabled } from '@/lib/tauri';

const LibraryDesk = lazy(() => import('@/pages/Library/LibraryDesk'));
const QueueDrawer = lazy(() =>
  import('@/components/player/NowPlayingPanel').then((m) => ({
    default: m.QueueDrawer
  }))
);
const VideoPlayer = lazy(() => import('@/components/player/VideoPlayer'));
const ConversionBatch = lazy(
  () => import('@/components/conversion/ConversionBatch')
);
const LibraryPage = lazy(() =>
  import('@/pages/Library/LibraryPage').then((m) => ({
    default: m.LibraryPage
  }))
);
const SettingsPage = lazy(() =>
  import('@/pages/Settings/SettingsPage').then((m) => ({
    default: m.SettingsPage
  }))
);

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

const fallbackTitleFromPath = (path: string) => {
  const normalized = path.replace(/\\/g, '/');
  const filename = normalized.split('/').pop() ?? '';
  const stem = filename.replace(/\.[^.]+$/, '').trim();
  return stem || i18n.t('common.labels.untitled');
};

const createLibraryEntryFromDownloadJob = (
  job: DownloadJob
): LibraryEntry | null => {
  if (job.state !== 'done' || !job.path?.trim()) {
    return null;
  }

  const webpageUrl = job.webpage_url ?? job.url ?? undefined;

  return {
    id: job.id,
    videoId: job.video_id ?? job.id,
    ...librarySource(job.source, webpageUrl),
    kind: job.target,
    title: job.title?.trim() || fallbackTitleFromPath(job.path),
    uploader: job.uploader?.trim() || '',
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
  const [landing] = useState(() =>
    !isTauriApp() && window.location.hash ? null : useDesk.getState().landing
  );
  const [activeView, setActiveView] = useState<AppView>(() =>
    !landing
      ? resolveBrowserView(window.location.hash)
      : landing === 'downloads'
        ? 'downloads'
        : 'library'
  );
  const desk = useDesk((s) => s.request);
  useEffect(trackListening, []);
  useEffect(() => {
    if (landing === 'resume') showDesk('Reprendre');
  }, [landing]);
  const navigate = useCallback((view: AppView) => {
    const video = useVideoStore.getState();
    if (video.current && video.mode === 'viewer') video.setMode('bar');
    setActiveView(view);
  }, []);
  useLibraryEvents(navigate);
  const videoOpen = useVideoStore((state) => Boolean(state.current));
  const videoForeground = useVideoStore(
    (state) => Boolean(state.current) && state.mode === 'viewer'
  );
  const [queueOpen, setQueueOpen] = useState(false);
  const showQueue = useCallback(() => setQueueOpen(true), []);
  useEffect(() => {
    if (videoForeground) setQueueOpen(false);
  }, [videoForeground]);
  const showCurrent = useCallback(() => {
    const video = useVideoStore.getState();
    if (video.current) {
      if (document.pictureInPictureElement)
        void document.exitPictureInPicture().catch(() => undefined);
      video.setMode('viewer');
      setQueueOpen(false);
      return;
    }
    useLibraryNavigation.getState().go({ type: 'listening' });
    navigate('library');
    setQueueOpen(false);
  }, [navigate]);
  const goToDownloads = useCallback(() => navigate('downloads'), [navigate]);
  useEffect(() => {
    void useFavoriteStore
      .getState()
      .hydrate()
      .catch(() => toast.error(i18n.t('library.page.errors.loadFailed')));
  }, []);
  const [librarySelection, setLibrarySelection] =
    useState<LibrarySelection | null>(null);
  const [libraryVisited, setLibraryVisited] = useState(false);
  const [settingsVisited, setSettingsVisited] = useState(false);
  const [systemRequest, setSystemRequest] = useState(0);
  const [downloadsRequest, setDownloadsRequest] = useState(0);
  const openDownloadSettings = useCallback(() => {
    navigate('settings');
    setDownloadsRequest((value) => value + 1);
  }, [navigate]);
  const openTools = useCallback(() => {
    navigate('settings');
    setSystemRequest((value) => value + 1);
  }, [navigate]);
  const completedDownloadIdsRef = useRef<Set<string> | null>(null);
  const completedConversionIdsRef = useRef<Set<string> | null>(null);

  const currentPlaybackId = usePlayerStore((state) => state.currentId);
  const mini = useMiniPlayer(Boolean(currentPlaybackId), videoOpen);
  const hydrateLibrary = useLibraryStore((state) => state.hydrate);
  const libraryReady = useLibraryStore((state) => state.hydrated);
  const needsRescan = useLibraryStore((state) => state.needsRescan);
  const rescanLibrary = useLibraryStore((state) => state.rescanInBackground);
  const initialScan = useRef(false);
  const upsertLibraryEntry = useLibraryStore((state) => state.upsert);
  const markLibraryRescanNeeded = useLibraryStore(
    (state) => state.markRescanNeeded
  );
  const language = usePreferencesStore((state) => state.language);
  const updatesAuto = usePreferencesStore((state) => state.updatesAuto);
  const hydratePreferences = usePreferencesStore((state) => state.hydrate);
  const preferencesHydrated = usePreferencesStore((state) => state.hydrated);
  const queueJobs = useQueueStore((state) => state.completed);
  const conversionJobs = useConversionStore((state) => state.completed);
  const batch = useBatch((state) => state.request);
  useBatchAlerts();
  const maintain = useRuntimeHealthStore((state) => state.maintain);
  useShortcut('ctrl+k', () => {
    setQueueOpen(false);
    showDesk('Rechercher');
  });
  useShortcut('ctrl+j', () => navigate('downloads'));
  useShortcut('ctrl+l', () => {
    useLibraryNavigation.getState().go({ type: 'media' });
    navigate('library');
  });
  useShortcut(['ctrl+;', 'ctrl+,'], () => navigate('settings'));

  const panelClass = (view: AppView) =>
    !videoForeground && activeView === view
      ? 'absolute inset-0 flex min-h-0 flex-col'
      : 'invisible pointer-events-none absolute inset-0 flex min-h-0 flex-col';
  const fallback = <p role="status">{i18n.t('common.states.loading')}</p>;
  const content = (
    <div className="relative flex h-full min-h-0 flex-1">
      <div
        className={panelClass('downloads')}
        inert={videoForeground || activeView !== 'downloads'}
      >
        <DownloadsPage
          onOpenTools={openTools}
          active={activeView === 'downloads'}
          onOpenSettings={openDownloadSettings}
        />
      </div>
      {(libraryVisited || activeView === 'library') && (
        <div
          className={panelClass('library')}
          inert={videoForeground || activeView !== 'library'}
        >
          <Suspense fallback={fallback}>
            <LibraryPage
              onOpenQueue={showQueue}
              onDownloads={goToDownloads}
              onMiniPlayer={mini.toggle}
              onPrimarySelectionChange={setLibrarySelection}
            />
          </Suspense>
        </div>
      )}
      {(settingsVisited || activeView === 'settings') && (
        <div
          className={panelClass('settings')}
          inert={videoForeground || activeView !== 'settings'}
        >
          <Suspense fallback={fallback}>
            <SettingsPage
              active={activeView === 'settings'}
              onManageFolders={() => {
                useLibraryNavigation.getState().go({ type: 'folders' });
                navigate('library');
              }}
              systemRequest={systemRequest}
              downloadsRequest={downloadsRequest}
            />
          </Suspense>
        </div>
      )}
    </div>
  );

  useEffect(() => {
    if (activeView === 'library') {
      setLibraryVisited(true);
    } else if (activeView === 'settings') {
      setSettingsVisited(true);
    }
  }, [activeView]);

  useEffect(() => {
    void setAppLanguage(language).catch((error) =>
      console.error('Language unavailable', error)
    );
  }, [language]);

  useEffect(() => {
    if (!isTauriApp()) {
      return;
    }

    void setWindowTransitionsDisabled(true);
  }, []);

  useEffect(() => {
    if (isTauriApp()) {
      return undefined;
    }

    const handleHashChange = () => {
      navigate(resolveBrowserView(window.location.hash));
    };

    window.addEventListener('hashchange', handleHashChange);
    return () => {
      window.removeEventListener('hashchange', handleHashChange);
    };
  }, [navigate]);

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
    if (!libraryReady || (initialScan.current && !needsRescan)) return;
    // Coalesce completions that arrive in quick succession. Keep first paint
    // independent of folder enumeration and delay disk work until hydration.
    const timer = window.setTimeout(() => {
      initialScan.current = true;
      void rescanLibrary({ force: true });
    }, 800);
    return () => window.clearTimeout(timer);
  }, [libraryReady, needsRescan, rescanLibrary]);

  useEffect(() => {
    if (!queueJobs) return;
    const completedIds = new Set(queueJobs.map((job) => job.id));
    if (completedDownloadIdsRef.current === null) {
      completedDownloadIdsRef.current = completedIds;
      return;
    }

    const previousCompletedIds = completedDownloadIdsRef.current;
    const newCompletedJobs = queueJobs.filter(
      (job) => !previousCompletedIds.has(job.id)
    );
    completedDownloadIdsRef.current = completedIds;
    if (newCompletedJobs.length > 0) {
      if (
        newCompletedJobs.some((job) => job.playlist_total || job.playlist_id)
      ) {
        void usePlaylistStore
          .getState()
          .refresh()
          .catch((error) => {
            console.error('app: failed to refresh downloaded playlists', error);
          });
      }
      for (const job of newCompletedJobs) {
        const entry = createLibraryEntryFromDownloadJob(job);
        // A single completed download already carries every display field.
        // Playlist jobs have multiple files and need one coalesced disk scan.
        if (entry && libraryReady) {
          const original = useLibraryStore
            .getState()
            .items.find((i) => i.id === entry.id);
          upsertLibraryEntry(
            original?.savedLink
              ? {
                  ...entry,
                  savedLink: true,
                  part: original.part,
                  createdAt: original.createdAt,
                  title: original.title,
                  uploader: original.uploader || entry.uploader,
                  webpageUrl: original.webpageUrl
                }
              : entry
          );
        } else markLibraryRescanNeeded();
        if (job.playlist_total) markLibraryRescanNeeded();
      }
    }
  }, [libraryReady, markLibraryRescanNeeded, queueJobs, upsertLibraryEntry]);

  useEffect(() => {
    if (!conversionJobs) return;
    const completedIds = new Set(conversionJobs.map((job) => job.id));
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
    if (!preferencesHydrated || !hasPlatformEngine()) return;
    // One local check per launch. Only refresh public notices automatically
    // when the user accepts background updates.
    const id = window.setTimeout(() => checkPlatforms(updatesAuto), 1250);
    // Additional sample URLs are only contacted when explicitly opted in.
    const samples = window.setTimeout(probeOnStartup, 15000);
    return () => {
      window.clearTimeout(id);
      window.clearTimeout(samples);
    };
  }, [preferencesHydrated, updatesAuto]);

  useEffect(() => {
    if (!preferencesHydrated || !isTauriApp()) return;
    if (!updatesAuto) {
      void maintain('status').catch(() => undefined);
      return;
    }
    let stopped = false;
    let timer: number;
    const run = async () => {
      if (stopped) return;
      try {
        const result = await maintain('automatic');
        if (stopped) return;
        // Rust owns eligibility, including the one-hour retry for an offline source.
        const next = result.nextCheckAt;
        if (next)
          timer = window.setTimeout(
            run,
            Math.min(
              7 * 86400000,
              Math.max(60000, next * 1000 - Date.now() + 1000)
            )
          );
      } catch (error) {
        if (!stopped && (error as Error).message !== 'UPDATE_CANCELLED')
          timer = window.setTimeout(run, 3600000);
      }
    };
    timer = window.setTimeout(run, 4500);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [maintain, preferencesHydrated, updatesAuto]);

  return (
    <>
      <AppShell
        activeView={activeView}
        onNavigate={navigate}
        videoForeground={videoForeground}
        video={
          videoOpen && (
            <Suspense fallback={fallback}>
              <VideoPlayer />
            </Suspense>
          )
        }
        mini={mini.useNativeFrame}
        content={content}
        footerPlayer={
          <PlaybackBar
            onOpenQueue={showQueue}
            onListen={showCurrent}
            miniMode={mini.active}
            miniModeForced={mini.requested}
            onToggleMiniMode={mini.toggle}
            miniPlayerAlwaysOnTop={mini.pinned}
            onToggleMiniPlayerAlwaysOnTop={mini.togglePin}
            preferredSelection={
              activeView === 'library' ? librarySelection : null
            }
          />
        }
      />
      <NearbyHost />
      <FileDrop compact={mini.useNativeFrame} />
      {batch && (
        <Suspense fallback={null}>
          <ConversionBatch
            key={batch.id}
            request={batch}
            onHistory={() => {
              setQueueOpen(false);
              useLibraryNavigation.getState().go({ type: 'conversions' });
              navigate('library');
            }}
          />
        </Suspense>
      )}
      {desk && !mini.useNativeFrame && (
        <Suspense fallback={fallback}>
          <LibraryDesk request={desk} navigate={navigate} />
        </Suspense>
      )}
      {queueOpen && !videoForeground && !mini.useNativeFrame && (
        <Suspense fallback={null}>
          <QueueDrawer
            onClose={() => setQueueOpen(false)}
            onListen={showCurrent}
          />
        </Suspense>
      )}
    </>
  );
}

export default App;
