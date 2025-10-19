import { useCallback, useEffect, useState, type ReactNode } from "react";
import { AppShell } from "@/components/layout/AppShell";
import { useShortcut } from "@/hooks/useShortcut";
import type { AppView } from "@/types/app";
import { DownloadsPage } from "@/pages/Downloads/DownloadsPage";
import { DetailPane } from "@/pages/Downloads/DetailPane";
import { LibraryPage } from "@/pages/Library/LibraryPage";
import { SettingsPage } from "@/pages/Settings/SettingsPage";
import { HelpPage } from "@/pages/Help/HelpPage";
import type { QueueItem, AnalyzeMeta, AnalysisStatus } from "@/pages/Downloads/types";
import { usePreferencesStore } from "@/store/preferencesStore";
import { i18n } from "@/lib/i18n";

function App() {
  const [activeView, setActiveView] = useState<AppView>("downloads");
  const [selectedQueueItem, setSelectedQueueItem] = useState<QueueItem | null>(null);
  const [analysisPreview, setAnalysisPreview] = useState<{
    status: AnalysisStatus;
    meta: AnalyzeMeta | null;
    error?: string | null;
    url: string;
  }>({ status: "idle", meta: null, error: null, url: "" });
  const [libraryRightPane, setLibraryRightPane] = useState<ReactNode | null>(null);
  const language = usePreferencesStore((state) => state.language);
  const hydratePreferences = usePreferencesStore((state) => state.hydrate);
  const preferencesHydrated = usePreferencesStore((state) => state.hydrated);

  const handleAnalysisMetaChange = useCallback(
    (payload: { status: AnalysisStatus; meta: AnalyzeMeta | null; error?: string | null; url: string }) => {
      setAnalysisPreview({
        status: payload.status,
        meta: payload.meta,
        error: payload.error ?? null,
        url: payload.url
      });
    },
    []
  );

  useShortcut("ctrl+j", () => setActiveView("downloads"));
  useShortcut("ctrl+l", () => setActiveView("library"));
  useShortcut(["ctrl+;", "ctrl+,"], () => setActiveView("settings"));
  useShortcut(["f1", "ctrl+shift+?"], () => setActiveView("help"));

  const handleNavigate = (view: AppView) => {
    setActiveView(view);
    if (view !== "downloads") {
      setSelectedQueueItem(null);
    }
  };

  let mainContent: JSX.Element = <div />;
  let rightPane: ReactNode | undefined;

  switch (activeView) {
    case "downloads":
      mainContent = (
        <DownloadsPage
          selectedItem={selectedQueueItem}
          onSelectItem={setSelectedQueueItem}
          onAnalysisMetaChange={handleAnalysisMetaChange}
        />
      );
      rightPane = <DetailPane item={selectedQueueItem} analysis={analysisPreview} />;
      break;
    case "library":
      mainContent = <LibraryPage onRightPaneChange={setLibraryRightPane} />;
      rightPane = libraryRightPane ?? undefined;
      break;
    case "settings":
      mainContent = <SettingsPage />;
      rightPane = undefined;
      break;
    case "help":
      mainContent = <HelpPage />;
      rightPane = undefined;
      break;
    default:
      mainContent = <DownloadsPage selectedItem={selectedQueueItem} onSelectItem={setSelectedQueueItem} />;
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
        console.error("app: failed to hydrate preferences", error);
      });
    }
  }, [hydratePreferences, preferencesHydrated]);

  return (
    <AppShell
      activeView={activeView}
      onNavigate={handleNavigate}
      main={mainContent}
      right={rightPane}
      mainBare={activeView === "settings"}
    />
  );
}

export default App;
