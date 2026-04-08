import { useMemo } from "react";
import { Download, Library, Settings } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import type { AppView } from "@/types/app";

const kavaLogo = new URL("../../assets/Kava logo.svg", import.meta.url).href;

type SidebarNavProps = {
  activeView: AppView;
  onNavigate: (view: AppView) => void;
  collapsed?: boolean;
};

type NavItem = {
  id: AppView;
  icon: typeof Download;
  label: string;
};

export function SidebarNav({
  activeView,
  onNavigate,
  collapsed = false
}: SidebarNavProps) {
  const { t } = useTranslation();

  const navItems = useMemo<NavItem[]>(
    () => [
      {
        id: "downloads",
        icon: Download,
        label: t("appShell.nav.downloads.label")
      },
      {
        id: "library",
        icon: Library,
        label: t("appShell.nav.library.label")
      },
      {
        id: "settings",
        icon: Settings,
        label: t("appShell.nav.settings.label")
      }
    ],
    [t]
  );

  if (collapsed) {
    return (
      <aside className="flex min-h-0 flex-col items-center gap-4 rounded-[28px] bg-[linear-gradient(180deg,rgba(15,36,30,0.96),rgba(22,61,47,0.92))] p-3 text-white shadow-shell">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-white/12 bg-white/85 shadow-innerSoft">
          <img src={kavaLogo} alt={t("appShell.brand.name")} className="h-8 w-auto" />
        </div>

        <nav className="flex min-h-0 flex-1 flex-col gap-2 pt-2">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeView === item.id;

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onNavigate(item.id)}
                className={cn(
                  "flex h-12 w-12 items-center justify-center rounded-2xl border transition",
                  isActive
                    ? "border-white/20 bg-[linear-gradient(135deg,rgba(230,179,74,0.16),rgba(29,107,79,0.28))] text-sand"
                    : "border-white/10 bg-white/[0.04] text-white/75 hover:border-white/15 hover:bg-white/[0.08]"
                )}
                aria-label={item.label}
              >
                <Icon className="h-5 w-5" strokeWidth={2.1} />
              </button>
            );
          })}
        </nav>
      </aside>
    );
  }

  return (
    <aside className="flex min-h-0 flex-col gap-4 rounded-[28px] bg-[linear-gradient(180deg,rgba(15,36,30,0.96),rgba(22,61,47,0.92))] p-4 text-white shadow-shell">
      <div className="rounded-[24px] border border-white/10 bg-white/5 p-3">
        <div className="flex h-14 w-14 items-center justify-center rounded-[20px] border border-white/12 bg-white/85 shadow-innerSoft">
          <img src={kavaLogo} alt={t("appShell.brand.name")} className="h-9 w-auto" />
        </div>
      </div>

      <nav className="flex min-h-0 flex-1 flex-col gap-2">
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = activeView === item.id;

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onNavigate(item.id)}
              className={cn(
                "group flex items-center justify-between rounded-[24px] border px-4 py-4 text-left transition duration-200",
                isActive
                  ? "border-white/20 bg-[linear-gradient(135deg,rgba(230,179,74,0.16),rgba(29,107,79,0.28))] text-white shadow-card"
                  : "border-white/10 bg-white/[0.04] text-white/80 hover:border-white/15 hover:bg-white/[0.08]"
              )}
            >
                <span className="flex min-w-0 items-center gap-3">
                <span
                  className={cn(
                    "flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border transition",
                    isActive
                      ? "border-white/15 bg-white/[0.12] text-sand"
                      : "border-white/10 bg-white/5 text-white/75 group-hover:text-sand"
                  )}
                >
                  <Icon className="h-5 w-5" strokeWidth={2.1} />
                </span>
                <span className="block truncate text-sm font-semibold">
                  {item.label}
                </span>
              </span>
            </button>
          );
        })}
      </nav>
    </aside>
  );
}
