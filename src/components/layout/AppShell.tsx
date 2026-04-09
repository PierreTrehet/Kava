import { ReactNode } from "react";
import { PanelRightClose, PanelRightOpen } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import type { AppView } from "@/types/app";
import { SidebarNav } from "./SidebarNav";

type AppShellProps = {
  activeView: AppView;
  onNavigate: (view: AppView) => void;
  content: ReactNode;
  supplement?: ReactNode;
  footerPlayer?: ReactNode;
  contentBare?: boolean;
  sidebarCollapsed?: boolean;
  supplementCollapsed?: boolean;
  onToggleSupplement?: () => void;
};

export function AppShell({
  activeView,
  onNavigate,
  content,
  supplement,
  footerPlayer,
  contentBare = false,
  sidebarCollapsed = false,
  supplementCollapsed = false,
  onToggleSupplement
}: AppShellProps) {
  const { t } = useTranslation();
  const hasSupplement = Boolean(supplement);

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden px-2.5 py-2.5 sm:px-3">
      <div
        className={cn(
          "grid min-h-0 flex-1 gap-2.5",
          sidebarCollapsed
            ? "grid-cols-[68px_minmax(0,1fr)]"
            : "xl:grid-cols-[224px_minmax(0,1fr)]"
        )}
      >
        <SidebarNav
          activeView={activeView}
          onNavigate={onNavigate}
          collapsed={sidebarCollapsed}
        />

        <div
          className={cn(
            "grid min-h-0 gap-2.5",
            hasSupplement
              ? supplementCollapsed
                ? "lg:grid-cols-[minmax(0,1fr)_48px]"
                : "lg:grid-cols-[minmax(0,1fr)_320px] xl:grid-cols-[minmax(0,1fr)_344px]"
              : "grid-cols-1"
          )}
        >
          {contentBare ? (
            <main className="min-h-0 min-w-0 overflow-y-auto rounded-[28px] border border-white/45 bg-[var(--surface-1)] text-ink shadow-shell backdrop-blur-xl">
              {content}
            </main>
          ) : (
            <main className="min-h-0 min-w-0 overflow-hidden rounded-[28px] border border-white/45 bg-[var(--surface-1)] text-ink shadow-shell backdrop-blur-xl">
              <div className="flex h-full min-h-0 flex-col overflow-hidden px-5 py-5 xl:px-6 xl:py-5">
                {content}
              </div>
            </main>
          )}

          {hasSupplement ? (
            supplementCollapsed ? (
              <aside className="flex min-h-0 min-w-0 items-start justify-center overflow-hidden rounded-[26px] border border-white/45 bg-[var(--surface-1)] p-2 text-ink shadow-soft backdrop-blur-xl">
                <button
                  type="button"
                  onClick={onToggleSupplement}
                  className="mt-2 flex h-10 w-10 items-center justify-center rounded-full border border-emerald/15 bg-white/85 text-emerald transition hover:border-emerald/35 hover:bg-mint/25"
                  aria-label={t("appShell.supplement.show")}
                >
                  <PanelRightOpen className="h-4 w-4" strokeWidth={2.2} />
                </button>
              </aside>
            ) : (
              <aside className="relative min-h-0 min-w-0 overflow-hidden rounded-[26px] border border-white/45 bg-[var(--surface-1)] p-3.5 text-ink shadow-soft backdrop-blur-xl">
                {onToggleSupplement ? (
                  <button
                    type="button"
                    onClick={onToggleSupplement}
                    className="absolute right-3 top-3 z-10 flex h-9 w-9 items-center justify-center rounded-full border border-emerald/15 bg-white/85 text-emerald transition hover:border-emerald/35 hover:bg-mint/25"
                    aria-label={t("appShell.supplement.hide")}
                  >
                    <PanelRightClose className="h-4 w-4" strokeWidth={2.2} />
                  </button>
                ) : null}
                <div className="h-full min-h-0 overflow-hidden pt-7">
                  {supplement}
                </div>
              </aside>
            )
          ) : null}
        </div>
      </div>

      {footerPlayer ? <div className="mt-2.5 shrink-0">{footerPlayer}</div> : null}
    </div>
  );
}
