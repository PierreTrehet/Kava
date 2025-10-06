import { useState } from "react";
import { AppShell } from "@/components/layout/AppShell";
import { AnalysisPanel } from "@/features/analysis/AnalysisPanel";
import { QueuePanel } from "@/features/downloads/QueuePanel";
import { LibraryPanel } from "@/features/library/LibraryPanel";
import { PlayerPanel } from "@/features/player/PlayerPanel";
import { SettingsSheet } from "@/features/settings/SettingsSheet";
import { useShortcut } from "@/hooks/useShortcut";

export type ActiveTab = "queue" | "library";

function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>("queue");
  const [settingsOpen, setSettingsOpen] = useState(false);

  useShortcut("ctrl+j", () => setActiveTab("queue"));
  useShortcut(["ctrl+,", "ctrl+;"], () => setSettingsOpen(true));
  useShortcut("ctrl+l", () => setActiveTab("library"));

  return (
    <AppShell
      activeTab={activeTab}
      onTabChange={setActiveTab}
      onOpenSettings={() => setSettingsOpen(true)}
    >
      <div className="grid h-full grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <div className="flex flex-col gap-4">
          <AnalysisPanel onShowLibrary={() => setActiveTab("library")} />
          <QueuePanel />
        </div>
        <div className="flex flex-col gap-4">
          <LibraryPanel />
          <PlayerPanel />
        </div>
      </div>
      <SettingsSheet open={settingsOpen} onOpenChange={setSettingsOpen} />
    </AppShell>
  );
}

export default App;
