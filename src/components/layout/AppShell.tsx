import { ReactNode } from "react";
import { cn } from "@/lib/cn";
import type { AppView } from "@/types/app";
import type { LucideIcon } from "lucide-react";
import { Download, Library, Settings, LifeBuoy } from "lucide-react";

const NAV_ITEMS: Array<{ id: AppView; label: string; description: string; icon: LucideIcon }>
 = [
  { id: "downloads", label: "Downloads", description: "Analyse & file d'attente", icon: Download },
  { id: "library", label: "Library", description: "Bibliothèque locale", icon: Library },
  { id: "settings", label: "Settings", description: "Préférences & diagnostics", icon: Settings },
  { id: "help", label: "Help", description: "Assistance & FAQ", icon: LifeBuoy }
];

type AppShellProps = {
  activeView: AppView;
  onNavigate: (view: AppView) => void;
  main: ReactNode;
  right?: ReactNode;
};

export function AppShell({ activeView, onNavigate, main, right }: AppShellProps) {
  const hasRight = Boolean(right);

  return (
    <div className="grid min-h-dvh w-full grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden">
      <header className="row-start-1 row-end-2 px-4 pt-6 sm:px-6 xl:px-8" />

      <div className="row-start-2 row-end-3 min-h-0 h-full overflow-hidden px-4 xl:px-6">
        <div
          className={cn(
            "main-container grid min-h-0 h-full w-full gap-x-6 rounded-[24px] bg-white/35 p-6 shadow-soft backdrop-blur-md backdrop-saturate-[120%]",
            hasRight
              ? "grid-cols-[240px_minmax(0,1fr)_360px]"
              : "grid-cols-[240px_minmax(0,1fr)]"
          )}
        >
          <aside className="sidebar relative flex min-h-0 flex-col overflow-y-auto rounded-2xl bg-gradient-to-b from-sage to-mint p-6 text-ink shadow-soft">
            <div className="relative z-10">
              <div className="mb-8 flex items-center gap-3">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white/60 text-emerald shadow-inner">
                  <span className="text-2xl font-semibold">K</span>
                </div>
                <div>
                  <p className="text-xs uppercase tracking-[0.2em] text-emerald/70">Kava</p>
                  <p className="text-lg font-semibold text-emerald">Ultimate Downloader</p>
                </div>
              </div>
              <nav className="space-y-2">
                {NAV_ITEMS.map((item) => {
                  const Icon = item.icon;
                  const isActive = activeView === item.id;

                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onNavigate(item.id)}
                      className={cn(
                        "flex w-full items-center justify-between rounded-xl px-4 py-3 text-left transition-transform duration-200",
                        "hover:-translate-y-[2px]",
                        isActive
                          ? "bg-white/70 text-emerald shadow-soft"
                          : "bg-white/20 text-emerald/80 hover:bg-white/30"
                      )}
                    >
                      <span className="flex items-center gap-3">
                        <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-mint/50 text-emerald">
                          <Icon className="h-5 w-5" strokeWidth={2.2} />
                        </span>
                        <span>
                          <span className="block text-sm font-semibold">{item.label}</span>
                          <span className="block text-xs text-emerald/70">{item.description}</span>
                        </span>
                      </span>
                    </button>
                  );
                })}
              </nav>
            </div>

            <div className="relative z-10 mt-10 rounded-2xl bg-white/20 p-4 text-xs text-emerald/80 shadow-innerSoft">
              <p className="font-semibold text-emerald">Freemium : 10 téléchargements restants</p>
              <p className="mt-2 leading-relaxed text-emerald/70">
                Licence : CC / Standard / Inconnue (information)
              </p>
            </div>

            <div className="pointer-events-none absolute inset-0 z-0 after:absolute after:inset-0 after:bg-[url('/textures/hibiscus.svg')] after:bg-[length:140%] after:bg-bottom after:bg-no-repeat after:opacity-[0.04]" />
          </aside>

          <main className="h-full min-h-0 min-w-0 overflow-y-auto rounded-2xl bg-white/70 px-6 text-ink shadow-soft">
            <div className="flex min-h-full flex-col pt-6 pb-8">{main}</div>
          </main>

          {hasRight ? (
            <aside className="relative hidden min-h-0 overflow-y-auto rounded-2xl bg-white/60 p-6 text-ink shadow-soft xl:block">
              {right}
            </aside>
          ) : null}
        </div>
      </div>

      <footer className="row-start-3 row-end-4 border-t border-black/5 px-4 py-4 text-center text-xs text-ink/70 sm:px-6 xl:px-8">
        Kava ne bloque pas les téléchargements selon la licence du contenu. L’utilisateur est responsable de vérifier ses
        droits d’utilisation.
      </footer>
    </div>
  );
}
