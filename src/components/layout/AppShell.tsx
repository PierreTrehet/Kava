import { ReactNode } from "react";
import { cn } from "@/lib/cn";
import type { ActiveTab } from "@/App";

const NAV_TABS: Array<{ id: ActiveTab; label: string; shortcut: string }> = [
  { id: "queue", label: "File d'attente", shortcut: "Ctrl+J" },
  { id: "library", label: "Bibliotheque", shortcut: "Ctrl+L" }
];

type AppShellProps = {
  children: ReactNode;
  activeTab: ActiveTab;
  onTabChange: (tab: ActiveTab) => void;
  onOpenSettings: () => void;
};

export function AppShell({ children, activeTab, onTabChange, onOpenSettings }: AppShellProps) {
  return (
    <div className="flex h-screen flex-col bg-background text-foreground">
      <header className="border-b border-white/5 bg-black/30 backdrop-blur px-4 py-3">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <span className="text-lg font-semibold tracking-tight">Ultimate Downloader</span>
            <span className="rounded-full border border-white/10 px-3 py-1 text-xs uppercase text-white/70">
              Licence : CC / Standard / Inconnue (information)
            </span>
          </div>
          <nav className="flex items-center gap-1">
            {NAV_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => onTabChange(tab.id)}
                className={cn(
                  "rounded-md px-3 py-1.5 text-sm transition",
                  activeTab === tab.id
                    ? "bg-white/15 text-white shadow"
                    : "text-white/60 hover:bg-white/10 hover:text-white"
                )}
              >
                <span className="font-medium">{tab.label}</span>
                <span className="ml-2 text-xs text-white/40">{tab.shortcut}</span>
              </button>
            ))}
          </nav>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onOpenSettings}
              className="rounded-md border border-white/10 px-3 py-1.5 text-sm text-white/80 hover:bg-white/10"
            >
              Parametres (Ctrl+,)
            </button>
          </div>
        </div>
      </header>
      <main className="flex-1 overflow-hidden px-4 py-4">
        <div className="h-full overflow-auto rounded-xl border border-white/5 bg-black/20 p-4">
          {children}
        </div>
      </main>
      <footer className="border-t border-white/5 bg-black/30 px-4 py-3 text-xs text-white/60">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>Vous etes responsable de l'usage de l'application et de la verification de vos droits sur les contenus telecharges.</span>
          <span>Raccourcis : Ctrl+V coller  -  Entree analyser/telecharger  -  Space/P lecture</span>
        </div>
      </footer>
    </div>
  );
}
