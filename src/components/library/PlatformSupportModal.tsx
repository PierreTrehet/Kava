import { useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { AlertTriangle, Search, X } from "lucide-react";
import { MAJOR_PLATFORMS, searchPlatforms } from "@/data/platforms";
import { useTranslation } from "react-i18next";

type PlatformSupportModalProps = {
  open: boolean;
  onOpenChange: (value: boolean) => void;
};

export function PlatformSupportModal({ open, onOpenChange }: PlatformSupportModalProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const results = useMemo(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      return [];
    }
    return searchPlatforms(trimmed, 60);
  }, [query]);

  useEffect(() => {
    if (!open) {
      setQuery("");
    }
  }, [open]);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/30 backdrop-blur-sm" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-full max-w-4xl -translate-x-1/2 -translate-y-1/2 rounded-[32px] bg-white shadow-2xl focus:outline-none max-h-[calc(100vh-2rem)]">
          <div className="flex max-h-[calc(100vh-4rem)] flex-col overflow-hidden p-8">
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-2">
                <Dialog.Title className="text-3xl font-semibold text-ink">{t("platforms.modal.title")}</Dialog.Title>
                <Dialog.Description className="text-sm text-ink/60">
                  {t("platforms.modal.subtitle")}
                </Dialog.Description>
              </div>
              <Dialog.Close
                className="rounded-full bg-mint/30 p-2 text-emerald transition hover:bg-mint/50"
                aria-label={t("common.actions.close")}
              >
                <X className="h-5 w-5" strokeWidth={2.2} />
              </Dialog.Close>
            </div>

            <div className="mt-8 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {MAJOR_PLATFORMS.map((platform) => (
                <div
                  key={platform.id}
                  className="flex items-center gap-3 rounded-2xl border border-emerald/10 bg-mint/15 px-4 py-3 shadow-soft"
                >
                  <div className="flex h-10 w-10 items-center justify-center overflow-hidden rounded-xl bg-white/90 shadow-inner">
                    <img src={platform.icon} alt={t(`platforms.major.${platform.id}.title`)} className="h-6 w-6 object-contain" />
                  </div>
                  <div className="space-y-0.5">
                    <p className="text-sm font-semibold text-ink">{t(`platforms.major.${platform.id}.label`)}</p>
                    <p className="text-xs text-emerald/60">{t(`platforms.major.${platform.id}.description`)}</p>
                  </div>
                </div>
              ))}
            </div>

            <div className="mt-10 flex flex-1 flex-col space-y-4 overflow-hidden">
              <div>
                <p className="text-base font-semibold text-ink">{t("platforms.modal.searchTitle")}</p>
                <p className="text-sm text-ink/60">{t("platforms.modal.searchSubtitle")}</p>
              </div>

              <label className="flex items-center gap-3 rounded-full border border-emerald/20 bg-white px-4 py-2 shadow-soft focus-within:border-emerald/40 focus-within:ring-2 focus-within:ring-emerald/20">
                <Search className="h-4 w-4 text-emerald/70" strokeWidth={2.4} />
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  type="search"
                  placeholder={t("platforms.modal.searchPlaceholder")}
                  className="w-full bg-transparent text-sm text-ink outline-none placeholder:text-ink/40"
                />
              </label>

              <div className="flex-1 overflow-y-auto pr-2">
                {results.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-emerald/20 bg-mint/20 px-6 py-10 text-center text-sm text-emerald/70">
                    {query.trim() ? (
                      <>
                        <p>{t("platforms.modal.noResults", { query })}</p>
                        <p className="mt-2 text-xs text-emerald/50">{t("platforms.modal.noResultsHint")}</p>
                      </>
                    ) : (
                      <p>{t("platforms.modal.emptySearch")}</p>
                    )}
                  </div>
                ) : (
                  <ul className="space-y-2">
                    {results.map((entry) => (
                      <li
                        key={entry.id}
                        className="flex items-center justify-between rounded-2xl border border-emerald/10 bg-white px-4 py-3 text-sm text-ink shadow-soft"
                      >
                        <span>{entry.name}</span>
                        {entry.broken ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-coral/15 px-3 py-1 text-xs font-semibold text-coral">
                            <AlertTriangle className="h-3.5 w-3.5" strokeWidth={2.2} />
                            {t("platforms.modal.badge.broken")}
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
