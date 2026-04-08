import * as Dialog from "@radix-ui/react-dialog";
import { Loader2, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ConversionJob } from "@/lib/ipc";
import { cn } from "@/lib/cn";

type ConversionProgressDialogProps = {
  open: boolean;
  onOpenChange: (value: boolean) => void;
  jobs: ConversionJob[];
  onCancel: (id: string) => Promise<void>;
};

export function ConversionProgressDialog({
  open,
  onOpenChange,
  jobs,
  onCancel
}: ConversionProgressDialogProps) {
  const { t } = useTranslation();
  const inProgress = jobs.filter((job) => job.status === "queued" || job.status === "running");
  const describeStatus = (status: ConversionJob["status"]) =>
    t(`conversion.progress.status.${status}`);
  const describeStage = (stage?: string | null) =>
    stage ? t(`conversion.progress.stage.${stage}`, { defaultValue: stage }) : null;

  const formatEta = (seconds?: number | null) => {
    if (seconds == null || seconds < 0) {
      return null;
    }
    const mins = Math.floor(seconds / 60);
    const secs = Math.max(0, Math.floor(seconds % 60));
    if (mins === 0) {
      return t("conversion.progress.time.seconds", { count: secs });
    }
    return t("conversion.progress.time.minutesSeconds", {
      minutes: mins,
      seconds: secs.toString().padStart(2, "0")
    });
  };

  const formatRate = (bps?: number | null) => {
    if (!bps || bps <= 0) {
      return null;
    }
    const kb = bps / 1024;
    if (kb < 1024) {
      return t("conversion.progress.rate.kbps", { value: kb.toFixed(1) });
    }
    const mb = kb / 1024;
    return t("conversion.progress.rate.mbps", { value: mb.toFixed(1) });
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/25 backdrop-blur-sm" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-full max-w-3xl -translate-x-1/2 -translate-y-1/2 rounded-[32px] bg-white p-6 shadow-2xl focus:outline-none">
          <header className="flex items-start justify-between gap-4 border-b border-emerald/10 pb-4">
            <div>
              <Dialog.Title className="text-2xl font-semibold text-ink">{t("conversion.progress.title")}</Dialog.Title>
              <Dialog.Description className="text-sm text-ink/60">{t("conversion.progress.description")}</Dialog.Description>
            </div>
            <Dialog.Close
              className="rounded-full bg-mint/30 p-2 text-emerald transition hover:bg-mint/50"
              aria-label={t("common.actions.close")}
            >
              <X className="h-4 w-4" strokeWidth={2.5} />
            </Dialog.Close>
          </header>

          <div className="mt-4 max-h-[60vh] space-y-3 overflow-y-auto pr-1">
            {inProgress.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-2xl border border-emerald/20 bg-mint/20 px-6 py-12 text-center text-sm text-emerald/70">
                <Loader2 className="mb-3 h-6 w-6 animate-spin text-emerald/60" />
                <p>{t("conversion.progress.empty.title")}</p>
                <p className="mt-1 text-xs text-emerald/50">{t("conversion.progress.empty.subtitle")}</p>
              </div>
            ) : (
              inProgress.map((job) => {
                const label = job.output_path ?? job.desired_path;
                const percent = Math.round(job.progress ?? 0);
                const eta = formatEta(job.eta_sec);
                const rate = formatRate(job.rate_bps);

                return (
                  <div
                    key={job.id}
                    className="rounded-2xl border border-emerald/20 bg-mint/20 p-4 text-sm text-ink shadow-soft"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate font-semibold" title={label}>
                          {label}
                        </p>
                        <p className="text-xs text-emerald/60">
                          {describeStage(job.stage) ?? describeStatus(job.status)} • {percent}%
                        </p>
                        <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-white/60">
                          <div
                            className="h-full rounded-full bg-emerald transition-[width]"
                            style={{ width: `${percent}%` }}
                          />
                        </div>
                        <div className="mt-2 flex flex-wrap gap-3 text-xs text-emerald/70">
                          {eta ? <span>{eta}</span> : null}
                          {rate ? <span>{rate}</span> : null}
                          <span>{job.target_container.toUpperCase()}</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await onCancel(job.id);
                          } catch (error) {
                            console.error("conversion: cancel failed", error);
                          }
                        }}
                        className={cn(
                          "rounded-full border border-emerald/30 px-3 py-1 text-xs font-semibold text-emerald transition hover:border-emerald/50 hover:bg-mint/20",
                          job.status === "queued" ? "" : ""
                        )}
                      >
                        {t("common.actions.cancel")}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
