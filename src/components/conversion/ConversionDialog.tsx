import { useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Loader2, Settings2, X } from "lucide-react";
import type { LibraryEntry } from "@/store/libraryStore";
import {
  convertEnqueue,
  convertPrepare,
  type ConversionPlanPayload,
  type ConversionPreparation
} from "@/lib/ipc";
import type { DefaultDownloadPaths } from "@/lib/ipc";
import { toast } from "sonner";
import { cn } from "@/lib/cn";
import { useTranslation } from "react-i18next";

const AUDIO_BITRATES = [128, 160, 192, 224, 256, 320];
const VIDEO_PRESETS = ["ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow", "slower", "veryslow"] as const;
const VIDEO_RESOLUTIONS = ["source", 2160, 1440, 1080, 720, 540, 480, 360] as const;
const VIDEO_FPS = ["source", 60, 50, 48, 30, 25, 24] as const;
const DEFAULT_TEMPLATE = "%(uploader)s - %(title)s [conv-%(fmt)s].%(ext)s";

const sanitizeName = (value: string) => value.replace(/[\\/:*?"<>|]/g, "_").replace(/\s+/g, " ").trim();

const applyReplacements = (input: string, replacements: Record<string, string>) => {
  let result = input;
  for (const [token, value] of Object.entries(replacements)) {
    result = result.split(token).join(value);
  }
  return result;
};

const formatDuration = (seconds?: number | null) => {
  if (!seconds || seconds <= 0) {
    return "0:00";
  }
  const minutes = Math.floor(seconds / 60);
  const sec = Math.floor(seconds % 60);
  return `${minutes}:${sec.toString().padStart(2, "0")}`;
};

type ConversionDialogProps = {
  open: boolean;
  entry: LibraryEntry | null;
  defaultPaths?: DefaultDownloadPaths | null;
  onOpenChange: (value: boolean) => void;
  onSuccess?: (jobId: string) => void;
};

export function ConversionDialog({ open, entry, defaultPaths, onOpenChange, onSuccess }: ConversionDialogProps) {
  const { t } = useTranslation();
  const [preparation, setPreparation] = useState<ConversionPreparation | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [audioBitrate, setAudioBitrate] = useState<number>(320);
  const [videoCrf, setVideoCrf] = useState<number>(20);
  const [videoPreset, setVideoPreset] = useState<string>("medium");
  const [videoHeight, setVideoHeight] = useState<typeof VIDEO_RESOLUTIONS[number]>("source");
  const [videoFps, setVideoFps] = useState<typeof VIDEO_FPS[number]>("source");
  const [loudnorm, setLoudnorm] = useState(false);
  const [remux, setRemux] = useState(false);
  const [copySubs, setCopySubs] = useState(false);
  const [copyChapters, setCopyChapters] = useState(false);
  const [overwrite, setOverwrite] = useState(false);
  const [outputDir, setOutputDir] = useState<string>("");
  const [template, setTemplate] = useState<string>(DEFAULT_TEMPLATE);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) {
      setPreparation(null);
      setError(null);
      setSelectedId(null);
      setAudioBitrate(320);
      setVideoCrf(20);
      setVideoPreset("medium");
      setVideoHeight("source");
      setVideoFps("source");
      setLoudnorm(false);
      setRemux(false);
      setCopySubs(false);
      setCopyChapters(false);
      setOverwrite(false);
      setTemplate(DEFAULT_TEMPLATE);
      setBusy(false);
      return;
    }

    if (!entry?.path) {
      setError(t("conversion.dialog.errors.pathMissing"));
      return;
    }

    setLoading(true);
    setError(null);
    convertPrepare(entry.path)
      .then((result) => {
        setPreparation(result);
        const first = result.suggestions[0];
        setSelectedId(first?.id ?? null);
        if (first?.kind === "audio") {
          setAudioBitrate(first.audio_codec === "aac" ? 192 : 320);
        }
        setRemux(first?.mode === "remux");
      })
      .catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        setError(message);
      })
      .finally(() => setLoading(false));
  }, [open, entry]);

  useEffect(() => {
    if (!entry) {
      return;
    }
    if (entry.folderPath) {
      setOutputDir(entry.folderPath);
    } else if (defaultPaths) {
      setOutputDir(entry.kind === "video" ? defaultPaths.video : defaultPaths.audio);
    }
  }, [entry, defaultPaths, open]);

  const selectedSuggestion = useMemo(() => {
    if (!selectedId || !preparation) {
      return null;
    }
    return preparation.suggestions.find((suggestion) => suggestion.id === selectedId) ?? null;
  }, [selectedId, preparation]);

  useEffect(() => {
    if (!selectedSuggestion) {
      return;
    }
    if (selectedSuggestion.kind === "audio") {
      setRemux(false);
    } else {
      setRemux(selectedSuggestion.mode === "remux");
    }
  }, [selectedSuggestion?.id]);

  const previewPath = useMemo(() => {
    if (!entry || !selectedSuggestion) {
      return "";
    }
    const dir = (outputDir.trim() || (entry.kind === "video" ? defaultPaths?.video : defaultPaths?.audio) || "").trim();
    if (!dir) {
      return "";
    }
    const ext = selectedSuggestion.container.toLowerCase();
    const replacements: Record<string, string> = {
      "%(title)s": sanitizeName(preparation?.meta.title ?? entry.title),
      "%(uploader)s": sanitizeName(preparation?.meta.artist ?? entry.uploader ?? ""),
      "%(id)s": entry.id,
      "%(container)s": ext,
      "%(fmt)s": ext,
      "%(ext)s": ext
    };
    let rendered = applyReplacements(template.trim() || DEFAULT_TEMPLATE, replacements);
    if (!rendered.includes(".")) {
      rendered += `.${ext}`;
    }
    return `${dir.replace(/\\$/, "")}/${sanitizeName(rendered)}`;
  }, [entry, preparation, selectedSuggestion, outputDir, template, defaultPaths]);

  const handleSubmit = async () => {
    if (!entry || !entry.path) {
      toast.error(t("conversion.dialog.errors.fileMissing"));
      return;
    }
    if (!selectedSuggestion) {
      toast.error(t("conversion.dialog.errors.noFormat"));
      return;
    }
    if (!outputDir.trim()) {
      toast.error(t("conversion.dialog.errors.noDirectory"));
      return;
    }

    const plan: ConversionPlanPayload = {
      sourcePath: entry.path,
      target: {
        container: selectedSuggestion.container,
        vcodec: selectedSuggestion.video_codec,
        acodec: selectedSuggestion.audio_codec,
        params: {}
      },
      out: {
        dir: outputDir.trim(),
        template: template.trim() || DEFAULT_TEMPLATE,
        overwrite
      },
      options: {
        remux,
        loudnorm,
        copySubs,
        copyChapters,
        maxHeight: typeof videoHeight === "number" ? videoHeight : undefined,
        fps: typeof videoFps === "number" ? videoFps : undefined,
        crf: selectedSuggestion.kind === "video" ? videoCrf : undefined,
        preset: selectedSuggestion.kind === "video" ? videoPreset : undefined,
        abitrate: selectedSuggestion.kind === "audio" ? audioBitrate : undefined
      }
    };

    if (selectedSuggestion.kind === "video") {
      plan.target.params = {
        videoCrf: videoCrf,
        videoPreset,
        maxHeight: typeof videoHeight === "number" ? videoHeight : undefined,
        fps: typeof videoFps === "number" ? videoFps : undefined
      };
    } else {
      plan.target.params = {
        audioBitrate
      };
    }

    setBusy(true);
    try {
      const response = await convertEnqueue(plan);
      toast.success(t("conversion.dialog.toasts.enqueued"), { description: entry.title });
      onOpenChange(false);
      onSuccess?.(response.jobId);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      toast.error(t("conversion.dialog.toasts.failed"), { description: message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/25 backdrop-blur-sm" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-full max-w-3xl -translate-x-1/2 -translate-y-1/2 rounded-[32px] bg-white p-6 shadow-2xl focus:outline-none">
          <header className="flex items-start justify-between gap-4 border-b border-emerald/10 pb-4">
            <div>
              <Dialog.Title className="text-2xl font-semibold text-ink">{t("conversion.dialog.title")}</Dialog.Title>
              <Dialog.Description className="text-sm text-ink/60">
                {t("conversion.dialog.subtitle", { title: entry?.title ?? t("conversion.dialog.unknownTitle") })}
              </Dialog.Description>
            </div>
            <Dialog.Close
              className="rounded-full bg-mint/30 p-2 text-emerald transition hover:bg-mint/50"
              aria-label={t("common.actions.close")}
              disabled={busy}
            >
              <X className="h-4 w-4" strokeWidth={2.5} />
            </Dialog.Close>
          </header>

          <div className="mt-4 space-y-4">
            {loading ? (
              <div className="flex items-center justify-center py-12 text-emerald/70">
                <Loader2 className="mr-2 h-5 w-5 animate-spin" /> {t("conversion.dialog.loading")}
              </div>
            ) : null}

            {error ? (
              <div className="rounded-2xl border border-coral/30 bg-coral/10 px-4 py-3 text-sm text-coral">{error}</div>
            ) : null}

            {!loading && !error && preparation ? (
              <div className="grid gap-4 md:grid-cols-2">
                <div className="rounded-2xl border border-emerald/20 bg-mint/20 p-4">
                  <h3 className="text-sm font-semibold text-ink">{t("conversion.dialog.source.title")}</h3>
                  <dl className="mt-3 space-y-1 text-xs text-ink/70">
                    <div className="flex justify-between gap-4">
                      <dt className="font-medium">{t("conversion.dialog.source.name")}</dt>
                      <dd className="truncate text-right" title={entry?.title}>{entry?.title}</dd>
                    </div>
                    <div className="flex justify-between gap-4">
                      <dt className="font-medium">{t("conversion.dialog.source.path")}</dt>
                      <dd className="truncate text-right" title={entry?.path}>{entry?.path}</dd>
                    </div>
                    <div className="flex justify-between gap-4">
                      <dt className="font-medium">{t("conversion.dialog.source.duration")}</dt>
                      <dd>{formatDuration(preparation.meta.duration_sec)}</dd>
                    </div>
                    <div className="flex justify-between gap-4">
                      <dt className="font-medium">{t("conversion.dialog.source.container")}</dt>
                      <dd>{preparation.meta.container ?? t("conversion.dialog.source.unknown")}</dd>
                    </div>
                  </dl>
                </div>
                <div className="rounded-2xl border border-emerald/20 bg-mint/20 p-4">
                  <h3 className="text-sm font-semibold text-ink">{t("conversion.dialog.suggestions.title")}</h3>
                  <div className="mt-3 space-y-2 text-xs text-ink/70">
                    {preparation.suggestions.map((suggestion) => {
                      const isSelected = suggestion.id === selectedSuggestion?.id;
                      return (
                        <button
                          key={suggestion.id}
                          type="button"
                          onClick={() => setSelectedId(suggestion.id)}
                          className={cn(
                            "flex w-full items-center justify-between rounded-xl border px-3 py-2 transition",
                            isSelected ? "border-emerald/60 bg-emerald/10 text-emerald" : "border-emerald/20 hover:border-emerald/40 hover:bg-mint/20"
                          )}
                        >
                          <span className="text-left text-sm font-medium">{suggestion.label}</span>
                          <span className="text-[11px] uppercase text-emerald/60">{suggestion.container}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            ) : null}

            {selectedSuggestion ? (
              <div className="rounded-2xl border border-emerald/20 bg-white p-4 shadow-soft">
                <h3 className="flex items-center gap-2 text-sm font-semibold text-ink">
                  <Settings2 className="h-4 w-4 text-emerald" /> {t("conversion.dialog.parameters.title")}
                </h3>
                <div className="mt-4 grid gap-3 md:grid-cols-2">
                  {selectedSuggestion.kind === "audio" ? (
                    <label className="space-y-1 text-sm text-ink">
                      {t("conversion.dialog.parameters.audio.bitrate")}
                      <select
                        value={audioBitrate}
                        onChange={(event) => setAudioBitrate(Number(event.target.value) || 320)}
                        className="w-full rounded-lg border border-emerald/30 px-3 py-2 text-sm outline-none focus:border-emerald/50 focus:ring-2 focus:ring-emerald/20"
                      >
                        {AUDIO_BITRATES.map((value) => (
                          <option key={value} value={value}>
                            {value}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : (
                    <>
                      <label className="space-y-1 text-sm text-ink">
                        {t("conversion.dialog.parameters.video.crf")}
                        <input
                          type="number"
                          min={0}
                          max={40}
                          value={videoCrf}
                          onChange={(event) => setVideoCrf(Number(event.target.value) || 20)}
                          className="w-full rounded-lg border border-emerald/30 px-3 py-2 text-sm outline-none focus:border-emerald/50 focus:ring-2 focus:ring-emerald/20"
                        />
                      </label>
                      <label className="space-y-1 text-sm text-ink">
                        {t("conversion.dialog.parameters.video.preset")}
                        <select
                          value={videoPreset}
                          onChange={(event) => setVideoPreset(event.target.value)}
                          className="w-full rounded-lg border border-emerald/30 px-3 py-2 text-sm outline-none focus:border-emerald/50 focus:ring-2 focus:ring-emerald/20"
                        >
                          {VIDEO_PRESETS.map((preset) => (
                            <option key={preset} value={preset}>
                              {preset}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="space-y-1 text-sm text-ink">
                        {t("conversion.dialog.parameters.video.maxResolution")}
                        <select
                          value={videoHeight}
                          onChange={(event) => {
                            const value = event.target.value;
                            setVideoHeight(value === "source" ? "source" : Number(value) as typeof VIDEO_RESOLUTIONS[number]);
                          }}
                          className="w-full rounded-lg border border-emerald/30 px-3 py-2 text-sm outline-none focus:border-emerald/50 focus:ring-2 focus:ring-emerald/20"
                        >
                          {VIDEO_RESOLUTIONS.map((value) => (
                            <option key={value} value={value}>
                              {value === "source" ? t("conversion.dialog.parameters.video.source") : `${value}p`}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="space-y-1 text-sm text-ink">
                        {t("conversion.dialog.parameters.video.fps")}
                        <select
                          value={videoFps}
                          onChange={(event) => {
                            const value = event.target.value;
                            setVideoFps(value === "source" ? "source" : Number(value) as typeof VIDEO_FPS[number]);
                          }}
                          className="w-full rounded-lg border border-emerald/30 px-3 py-2 text-sm outline-none focus:border-emerald/50 focus:ring-2 focus:ring-emerald/20"
                        >
                          {VIDEO_FPS.map((value) => (
                            <option key={value} value={value}>
                              {value === "source" ? t("conversion.dialog.parameters.video.source") : `${value} fps`}
                            </option>
                          ))}
                        </select>
                      </label>
                    </>
                  )}
                  <label className="inline-flex items-center gap-2 text-sm text-ink">
                    <input type="checkbox" checked={remux} onChange={(event) => setRemux(event.target.checked)} />
                    {t("conversion.dialog.parameters.video.remux")}
                  </label>
                  <label className="inline-flex items-center gap-2 text-sm text-ink">
                    <input type="checkbox" checked={loudnorm} onChange={(event) => setLoudnorm(event.target.checked)} />
                    {t("conversion.dialog.parameters.audio.loudnorm")}
                  </label>
                  <label className="inline-flex items-center gap-2 text-sm text-ink">
                    <input type="checkbox" checked={copySubs} onChange={(event) => setCopySubs(event.target.checked)} />
                    {t("conversion.dialog.parameters.common.copySubs")}
                  </label>
                  <label className="inline-flex items-center gap-2 text-sm text-ink">
                    <input type="checkbox" checked={copyChapters} onChange={(event) => setCopyChapters(event.target.checked)} />
                    {t("conversion.dialog.parameters.common.copyChapters")}
                  </label>
                  <label className="inline-flex items-center gap-2 text-sm text-ink">
                    <input type="checkbox" checked={overwrite} onChange={(event) => setOverwrite(event.target.checked)} />
                    {t("conversion.dialog.parameters.common.overwrite")}
                  </label>
                </div>
              </div>
            ) : null}

            <div className="rounded-2xl border border-emerald/20 bg-white p-4 shadow-soft">
              <h3 className="text-sm font-semibold text-ink">{t("conversion.dialog.output.title")}</h3>
              <div className="mt-3 grid gap-3 md:grid-cols-2">
                <label className="space-y-1 text-sm text-ink">
                  {t("conversion.dialog.output.directory")}
                  <input
                    type="text"
                    value={outputDir}
                    onChange={(event) => setOutputDir(event.target.value)}
                    placeholder={t("conversion.dialog.output.directoryPlaceholder")}
                    className="w-full rounded-lg border border-emerald/30 px-3 py-2 text-sm outline-none focus:border-emerald/50 focus:ring-2 focus:ring-emerald/20"
                  />
                </label>
                <label className="space-y-1 text-sm text-ink">
                  {t("conversion.dialog.output.template")}
                  <input
                    type="text"
                    value={template}
                    onChange={(event) => setTemplate(event.target.value)}
                    className="w-full rounded-lg border border-emerald/30 px-3 py-2 text-sm outline-none focus:border-emerald/50 focus:ring-2 focus:ring-emerald/20"
                  />
                  <p className="text-xs text-emerald/60">{t("conversion.dialog.output.templateHint")}</p>
                </label>
              </div>
              {previewPath ? (
                <p className="mt-3 text-xs text-emerald/70">
                  {t("conversion.dialog.output.preview", { path: previewPath })}
                </p>
              ) : null}
            </div>
          </div>

          <footer className="mt-6 flex items-center justify-end gap-3 border-t border-emerald/10 pt-4">
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="rounded-full border border-emerald/30 px-4 py-2 text-sm font-semibold text-emerald transition hover:border-emerald/50 hover:bg-mint/20"
              disabled={busy}
            >
              {t("common.actions.cancel")}
            </button>
            <button
              type="button"
              onClick={handleSubmit}
              className="inline-flex items-center gap-2 rounded-full bg-emerald px-4 py-2 text-sm font-semibold text-white transition hover:bg-emerald/90 disabled:opacity-60"
              disabled={busy || !selectedSuggestion}
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {t("conversion.dialog.actions.convert")}
            </button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
