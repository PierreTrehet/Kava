import { ReactNode, useMemo } from "react";
import { cn } from "@/lib/cn";
import type { AppView } from "@/types/app";
import type { LucideIcon } from "lucide-react";
import { Download, Library, Settings, LifeBuoy } from "lucide-react";
import { useTranslation } from "react-i18next";

type NavItem = { id: AppView; label: string; description: string; icon: LucideIcon };

type AppShellProps = {
  activeView: AppView;
  onNavigate: (view: AppView) => void;
  main: ReactNode;
  right?: ReactNode;
};

export function AppShell({ activeView, onNavigate, main, right }: AppShellProps) {
  const { t } = useTranslation();
  const hasRight = Boolean(right);
  const navItems: NavItem[] = useMemo(
    () => [
      {
        id: "downloads",
        label: t("appShell.nav.downloads.label"),
        description: t("appShell.nav.downloads.description"),
        icon: Download
      },
      {
        id: "library",
        label: t("appShell.nav.library.label"),
        description: t("appShell.nav.library.description"),
        icon: Library
      },
      {
        id: "settings",
        label: t("appShell.nav.settings.label"),
        description: t("appShell.nav.settings.description"),
        icon: Settings
      },
      {
        id: "help",
        label: t("appShell.nav.help.label"),
        description: t("appShell.nav.help.description"),
        icon: LifeBuoy
      }
    ],
    [t]
  );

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
                  <p className="text-xs uppercase tracking-[0.2em] text-emerald/70">{t("appShell.brand.name")}</p>
                  <p className="text-lg font-semibold text-emerald">{t("appShell.brand.tagline")}</p>
                </div>
              </div>
              <nav className="space-y-2">
                {navItems.map((item) => {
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
              <p className="font-semibold text-emerald">{t("appShell.freemiumNotice", { count: 10 })}</p>
              <p className="mt-2 leading-relaxed text-emerald/70">{t("appShell.licenseBadge")}</p>
            </div>

            <div className="pointer-events-none absolute inset-0 z-0 after:absolute after:inset-0 after:bg-[url('/textures/hibiscus.svg')] after:bg-[length:140%] after:bg-bottom after:bg-no-repeat after:opacity-[0.04]" />
          </aside>

          <main className="h-full min-h-0 min-w-0 overflow-y-auto rounded-2xl bg-white/70 px-6 text-ink shadow-soft">
            <div className="flex min-h-full flex-col pt-6 pb-8">{main}</div>
          </main>

          {hasRight ? (
            <aside className="relative hidden min-h-0 min-w-0 overflow-y-auto overflow-x-hidden break-words rounded-2xl bg-white/60 p-6 text-ink shadow-soft xl:block">
              {right}
            </aside>
          ) : null}
        </div>
      </div>

      <footer className="row-start-3 row-end-4 border-t border-black/5 px-4 py-4 text-center text-xs text-ink/70 sm:px-6 xl:px-8">
        {t("appShell.footerDisclaimer")}
      </footer>
    </div>
  );
}
