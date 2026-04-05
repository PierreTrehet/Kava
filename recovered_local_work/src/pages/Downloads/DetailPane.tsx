import type { DownloadState, QueueItem } from "./types";

const STATE_LABELS: Record<DownloadState, string> = {
  queued: "En file",
  analyzing: "Analyse",
  ready: "Prêt",
  downloading: "Téléchargement",
  postprocessing: "Post-traitement",
  completed: "Terminé",
  paused: "En pause",
  canceled: "Annulé",
  error: "Erreur"
};

const formatDuration = (seconds?: number) => {
  if (!seconds) {
    return "--";
  }
  const minutes = Math.floor(seconds / 60);
  const remaining = seconds % 60;
  return `${minutes}:${remaining.toString().padStart(2, "0")}`;
};

const formatEta = (seconds?: number) => {
  if (!seconds) {
    return "--";
  }
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${minutes}m ${rest.toString().padStart(2, "0")}s`;
};

const formatRate = (value?: number) => {
  if (!value) {
    return "--";
  }
  if (value >= 1000) {
    return `${(value / 1000).toFixed(1)} MB/s`;
  }
  return `${Math.round(value)} kB/s`;
};

type DetailPaneProps = {
  item: QueueItem | null;
};

export function DetailPane({ item }: DetailPaneProps) {
  if (!item) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 rounded-2xl bg-white/60 p-6 text-center text-ink/70 shadow-innerSoft">
        <p className="text-lg font-semibold">Sélectionnez un téléchargement</p>
        <p className="text-sm leading-relaxed">
          Les métadonnées, la licence et la progression détaillée apparaîtront ici dès que vous choisirez un élément de
          la file.
        </p>
      </div>
    );
  }

  const { meta, progress = 0 } = item;
  const progressValue = Math.min(progress, 100);
  const infoRows = [
    { label: "État", value: STATE_LABELS[item.state] ?? item.state },
    { label: "Format", value: item.format.toUpperCase() },
    { label: "Durée", value: formatDuration(meta?.duration) },
    { label: "Licence", value: meta?.license ?? "Unknown" }
  ];

  return (
    <div className="flex h-full flex-col gap-6">
      <div className="rounded-[24px] bg-white/80 p-5 shadow-soft">
        <div className="aspect-square w-full overflow-hidden rounded-2xl bg-mint/40">
          {meta?.thumbUrl ? (
            <img src={meta.thumbUrl} alt={meta.title} className="h-full w-full object-cover" loading="lazy" />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-4xl font-semibold text-emerald/80">
              {meta?.title?.slice(0, 1).toUpperCase() ?? "?"}
            </div>
          )}
        </div>
        <h3 className="mt-4 text-2xl font-semibold text-ink">{meta?.title ?? item.url}</h3>
        <p className="text-sm text-ink/70">{meta?.uploader ?? "Inconnu"}</p>

        <dl className="mt-5 space-y-3 text-sm text-ink/70">
          {infoRows.map((row) => (
            <div key={row.label} className="flex items-center justify-between rounded-xl bg-mint/20 px-3 py-2">
              <dt className="font-medium text-emerald/70">{row.label}</dt>
              <dd className="text-emerald">{row.value}</dd>
            </div>
          ))}
        </dl>

        <div className="mt-5 space-y-2">
          <div className="flex items-center justify-between text-sm text-emerald/80">
            <span>Progression</span>
            <span>{Math.round(progressValue)}%</span>
          </div>
          <div className="h-3 overflow-hidden rounded-full bg-mint/30">
            <div
              className="h-full rounded-full bg-emerald/70 transition-[width] duration-300"
              style={{ width: `${progressValue}%` }}
            />
          </div>
          <div className="flex items-center justify-between text-xs text-emerald/60">
            <span>Débit {formatRate(item.rateKBps)}</span>
            <span>ETA {formatEta(item.etaSec)}</span>
          </div>
        </div>
      </div>

      <div className="rounded-2xl bg-mint/20 p-4 text-sm text-emerald/80 shadow-innerSoft">
        <p className="font-semibold text-emerald">Conseil</p>
        <p className="mt-2 leading-relaxed">
          Vous pouvez mettre en pause ou reprendre un job depuis la liste principale. Les téléchargements terminés
          apparaîtront dans votre bibliothèque.
        </p>
      </div>
    </div>
  );
}
