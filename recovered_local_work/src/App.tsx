import { useState } from "react";
import { AppShell } from "@/components/layout/AppShell";
import { useShortcut } from "@/hooks/useShortcut";
import type { AppView } from "@/types/app";
import { DownloadsPage } from "@/pages/Downloads/DownloadsPage";
import { DetailPane } from "@/pages/Downloads/DetailPane";
import { LibraryPage } from "@/pages/Library/LibraryPage";
import { SettingsPage } from "@/pages/Settings/SettingsPage";
import { HelpPage } from "@/pages/Help/HelpPage";
import type { QueueItem } from "@/pages/Downloads/types";

function App() {
  const [activeView, setActiveView] = useState<AppView>("downloads");
  const [selectedQueueItem, setSelectedQueueItem] = useState<QueueItem | null>(null);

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
  let rightPane: JSX.Element | undefined;

  switch (activeView) {
    case "downloads":
      mainContent = (
        <DownloadsPage selectedItem={selectedQueueItem} onSelectItem={setSelectedQueueItem} />
      );
      rightPane = <DetailPane item={selectedQueueItem} />;
      break;
    case "library":
      mainContent = <LibraryPage />;
      rightPane = undefined;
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

  return (
    <AppShell activeView={activeView} onNavigate={handleNavigate} main={mainContent} right={rightPane} />
  );
}

export default App;
