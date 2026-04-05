import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Filter, ChevronDown } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { LibraryFolder } from "@/lib/ipc";
import { cn } from "@/lib/cn";

type FolderFilterButtonProps = {
  folders: LibraryFolder[];
  activeFolderId: string;
  onChange: (folderId: string) => void;
};

export function FolderFilterButton({ folders, activeFolderId, onChange }: FolderFilterButtonProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handlePointer = (event: globalThis.MouseEvent) => {
      const target = event.target as Node;
      if (
        menuRef.current &&
        !menuRef.current.contains(target) &&
        buttonRef.current &&
        !buttonRef.current.contains(target)
      ) {
        setOpen(false);
      }
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointer);
    document.addEventListener("contextmenu", handlePointer);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handlePointer);
      document.removeEventListener("contextmenu", handlePointer);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [open]);

  const computePosition = () => {
    const width = 240;
    const estimatedHeight = Math.min(320, 120 + folders.length * 40);
    if (buttonRef.current) {
      const rect = buttonRef.current.getBoundingClientRect();
      let x = rect.left;
      if (x + width > window.innerWidth - 16) {
        x = Math.max(16, window.innerWidth - width - 16);
      }
      let y = rect.bottom + 6;
      if (y + estimatedHeight > window.innerHeight - 16) {
        y = Math.max(16, rect.top - estimatedHeight - 6);
      }
      setPosition({ x, y });
    } else {
      setPosition({ x: 24, y: 24 });
    }
  };

  const handleToggle = () => {
    if (open) {
      setOpen(false);
    } else {
      computePosition();
      setOpen(true);
    }
  };

  const resolveLabel = (id: string) => {
    if (id === "all") {
      return t("library.filters.folder.all");
    }
    if (id === "__none") {
      return t("library.filters.folder.none");
    }
    const folder = folders.find((entry) => entry.id === id);
    if (!folder) {
      return t("library.filters.folder.unknown");
    }
    const trimmedName = folder.name?.trim() ?? "";
    return trimmedName.length > 0 ? trimmedName : t("library.filters.folder.untitled");
  };

  const activeLabel = resolveLabel(activeFolderId);
  const displayLabel = activeLabel.length > 24 ? `${activeLabel.slice(0, 21).trimEnd()}…` : activeLabel;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={handleToggle}
        className={cn(
          "inline-flex h-10 w-full min-w-0 items-center gap-2 rounded-full border border-emerald/20 bg-white px-4 text-sm font-semibold text-emerald transition",
          "hover:border-emerald/40 hover:bg-mint/30",
          "sm:w-auto sm:min-w-[11rem] sm:shrink-0"
        )}
        aria-haspopup="true"
        aria-expanded={open}
      >
        <Filter className="h-4 w-4" strokeWidth={2.2} />
        <span className="flex-1 truncate text-left">{displayLabel}</span>
        <ChevronDown className="h-4 w-4" strokeWidth={2.2} />
      </button>

      {open && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={menuRef}
              style={{ top: `${position.y}px`, left: `${position.x}px` }}
              className="fixed z-[1300] w-60 overflow-hidden rounded-xl border border-emerald/15 bg-white shadow-2xl"
            >
              <div className="border-b border-emerald/10 px-4 py-3 text-xs font-semibold uppercase tracking-wide text-emerald/60">
                {t("library.filters.folder.label")}
              </div>
              <div className="max-h-64 overflow-y-auto">
                {["all", "__none"].map((id) => {
                  const label = resolveLabel(id);
                  const isActive = activeFolderId === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => {
                        onChange(id);
                        setOpen(false);
                      }}
                      className={cn(
                        "flex w-full items-center gap-2 px-4 py-2 text-sm text-ink hover:bg-mint/30",
                        isActive ? "bg-mint/20 font-semibold text-emerald" : ""
                      )}
                    >
                      <Check
                        className={cn(
                          "h-4 w-4 transition",
                          isActive ? "text-emerald opacity-100" : "text-emerald/40 opacity-0"
                        )}
                        strokeWidth={2.4}
                      />
                      <span className="truncate">{label}</span>
                    </button>
                  );
                })}
                {folders.map((folder) => {
                  const isActive = folder.id === activeFolderId;
                  const trimmedName = folder.name?.trim() ?? "";
                  const label = trimmedName.length > 0 ? trimmedName : t("library.filters.folder.untitled");
                  return (
                    <button
                      key={folder.id}
                      type="button"
                      onClick={() => {
                        onChange(folder.id);
                        setOpen(false);
                      }}
                      className={cn(
                        "flex w-full items-center justify-between px-4 py-2 text-sm text-ink hover:bg-mint/30",
                        isActive ? "bg-mint/20 font-semibold text-emerald" : ""
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <Check
                          className={cn(
                            "h-4 w-4 shrink-0 transition",
                            isActive ? "text-emerald opacity-100" : "text-emerald/40 opacity-0"
                          )}
                          strokeWidth={2.4}
                        />
                        <span className="truncate">{label}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>,
            document.body
          )
        : null}
    </>
  );
}
