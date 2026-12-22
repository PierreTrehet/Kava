import { useEffect, useRef, useState, type ReactNode } from "react";
import { isTauriApp as isTauriWindow } from "@/lib/tauri";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Maximize2, Minimize2, Minus, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import type { AppView } from "@/types/app";

type WindowChromeProps = {
  activeView: AppView;
  title: string;
  subtitle: string;
};

export function WindowChrome({
  activeView,
  title,
  subtitle
}: WindowChromeProps) {
  const { t } = useTranslation();
  const [isMaximized, setIsMaximized] = useState(false);
  const resizeSyncTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isTauriWindow()) {
      return;
    }

    let mounted = true;
    let unlisten: (() => void) | undefined;

    const syncMaximized = async () => {
      try {
        const value = await getCurrentWindow().isMaximized();
        if (mounted) {
          setIsMaximized(value);
        }
      } catch (error) {
        console.error("chrome: unable to resolve maximized state", error);
      }
    };

    const scheduleSyncMaximized = () => {
      if (resizeSyncTimerRef.current !== null) {
        window.clearTimeout(resizeSyncTimerRef.current);
      }

      resizeSyncTimerRef.current = window.setTimeout(() => {
        resizeSyncTimerRef.current = null;
        void syncMaximized();
      }, 90);
    };

    syncMaximized();
    getCurrentWindow()
      .onResized(() => {
        scheduleSyncMaximized();
      })
      .then((dispose) => {
        unlisten = dispose;
      })
      .catch((error) => {
        console.error("chrome: unable to listen to resize events", error);
      });

    return () => {
      mounted = false;
      if (resizeSyncTimerRef.current !== null) {
        window.clearTimeout(resizeSyncTimerRef.current);
      }
      unlisten?.();
    };
  }, []);

  const handleMinimize = () => {
    if (!isTauriWindow()) {
      return;
    }
    void getCurrentWindow().minimize();
  };

  const handleToggleMaximize = () => {
    if (!isTauriWindow()) {
      return;
    }
    void getCurrentWindow().toggleMaximize().then(async () => {
      setIsMaximized(await getCurrentWindow().isMaximized());
    });
  };

  const handleClose = () => {
    if (!isTauriWindow()) {
      return;
    }
    void getCurrentWindow().close();
  };

  return (
    <header
      data-tauri-drag-region
      onDoubleClick={handleToggleMaximize}
      className="relative flex h-16 shrink-0 items-center justify-between rounded-[28px] border border-white/50 bg-[var(--surface-0)] px-4 shadow-shell backdrop-blur-xl"
    >
      <div
        data-tauri-drag-region
        className="flex min-w-0 items-center gap-4"
      >
        <div className="rounded-full border border-emerald/15 bg-white/60 px-3 py-1 text-[10px] font-bold uppercase tracking-[0.26em] text-emerald/75">
          Kava
        </div>
        <div className="min-w-0">
          <p className="truncate text-lg font-semibold text-ink">{title}</p>
          <p className="truncate text-xs text-ink/55">{subtitle}</p>
        </div>
      </div>

      <div
        data-tauri-drag-region
        className="hidden items-center gap-2 rounded-full border border-emerald/10 bg-white/55 px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.2em] text-emerald/65 lg:flex"
      >
        <span
          className={cn(
            "inline-flex h-2.5 w-2.5 rounded-full",
            activeView === "downloads" && "bg-coral",
            activeView === "library" && "bg-emerald",
            activeView === "settings" && "bg-sun"
          )}
        />
        {t(`appShell.nav.${activeView}.label`)}
      </div>

      <div className="flex items-center gap-2">
        <WindowButton
          label={t("appShell.chrome.minimize")}
          onClick={handleMinimize}
        >
          <Minus className="h-4 w-4" strokeWidth={2.1} />
        </WindowButton>
        <WindowButton
          label={t(
            isMaximized
              ? "appShell.chrome.restore"
              : "appShell.chrome.maximize"
          )}
          onClick={handleToggleMaximize}
        >
          {isMaximized ? (
            <Minimize2 className="h-4 w-4" strokeWidth={2.1} />
          ) : (
            <Maximize2 className="h-4 w-4" strokeWidth={2.1} />
          )}
        </WindowButton>
        <WindowButton
          label={t("appShell.chrome.close")}
          onClick={handleClose}
          destructive
        >
          <X className="h-4 w-4" strokeWidth={2.1} />
        </WindowButton>
      </div>
    </header>
  );
}

type WindowButtonProps = {
  label: string;
  onClick: () => void;
  destructive?: boolean;
  children: ReactNode;
};

function WindowButton({
  label,
  onClick,
  destructive = false,
  children
}: WindowButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className={cn(
        "flex h-10 w-10 items-center justify-center rounded-full border transition",
        destructive
          ? "border-coral/20 bg-white/70 text-coral hover:bg-coral hover:text-white"
          : "border-emerald/10 bg-white/70 text-ink/70 hover:border-emerald/20 hover:bg-white hover:text-emerald"
      )}
    >
      {children}
    </button>
  );
}
