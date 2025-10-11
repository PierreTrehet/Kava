import type { AnalyzeMeta, AnalysisStatus, DownloadState, QueueItem } from "./types";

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
  analysis?: {
    status: AnalysisStatus;
    meta: AnalyzeMeta | null;
    error?: string | null;
    url?: string;
  };
};

export function DetailPane({ item, analysis }: DetailPaneProps) {
  if (!item) {
    return <AnalysisPreview analysis={analysis} />;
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

type AnalysisPreviewProps = {
  analysis?: {
    status: AnalysisStatus;
    meta: AnalyzeMeta | null;
    error?: string | null;
    url?: string;
  };
};

function AnalysisPreview({ analysis }: AnalysisPreviewProps) {
  const status = analysis?.status ?? "idle";

  if (status === "loading") {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 rounded-2xl bg-white/60 p-6 text-center text-emerald/70 shadow-innerSoft">
        <p className="text-sm font-medium text-emerald">Analyse en cours…</p>
        <p className="text-xs text-emerald/60">Extraction des métadonnées depuis {analysis?.url ?? "votre lien"}.</p>
      </div>
    );
  }

  if (status === "error") {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 rounded-2xl bg-white/60 p-6 text-center text-coral shadow-innerSoft">
        <p className="text-sm font-semibold">Analyse impossible</p>
        <p className="text-xs text-coral/70">{analysis?.error ?? "Vérifiez le lien et réessayez."}</p>
      </div>
    );
  }

  if (status === "success" && analysis?.meta) {
    const meta = analysis.meta;
    const displayThumb = meta.thumbUrl ?? meta.playlist?.thumbUrl;
    return (
      <div className="flex h-full flex-col gap-6">
        <div className="rounded-[24px] bg-white/80 p-5 shadow-soft">
          <div className="aspect-square w-full overflow-hidden rounded-2xl bg-mint/40">
            {displayThumb ? (
              <img src={displayThumb} alt={meta.title} className="h-full w-full object-cover" loading="lazy" />
            ) : (
              <div className="flex h-full w-full items-center justify-center text-4xl font-semibold text-emerald/80">
                {meta.title.slice(0, 1).toUpperCase()}
              </div>
            )}
          </div>
          <h3 className="mt-4 text-2xl font-semibold text-ink">{meta.title}</h3>
          <p className="text-sm text-ink/70">{meta.uploader}</p>

          <dl className="mt-5 space-y-3 text-sm text-ink/70">
            <div className="flex items-center justify-between rounded-xl bg-mint/20 px-3 py-2">
              <dt className="font-medium text-emerald/70">Durée</dt>
              <dd className="text-emerald">{formatDuration(meta.duration)}</dd>
            </div>
            <div className="flex items-center justify-between rounded-xl bg-mint/20 px-3 py-2">
              <dt className="font-medium text-emerald/70">Licence</dt>
              <dd className="text-emerald">{meta.license}</dd>
            </div>
          </dl>
        </div>

        {meta.kind === "playlist" && meta.playlist ? (
          <div className="rounded-2xl bg-white/70 p-4 text-sm text-ink shadow-innerSoft">
            <header className="mb-3 flex items-center justify-between">
              <h4 className="text-base font-semibold text-ink">Playlist</h4>
              <span className="rounded-full bg-mint/30 px-3 py-1 text-xs font-semibold text-emerald">
                {meta.playlist.count} titres
              </span>
            </header>
            {meta.playlist.entries.length === 0 ? (
              <p className="text-xs text-ink/60">Les détails des pistes seront disponibles après le téléchargement.</p>
            ) : (
              <>
                <ol className="space-y-2">
                  {meta.playlist.entries.slice(0, 6).map((entry, index) => (
                    <li
                      key={entry.videoId}
                      className="flex items-start justify-between gap-3 rounded-xl bg-mint/15 px-3 py-2"
                    >
                      <span className="text-xs font-semibold text-emerald/70">{index + 1}</span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-ink">{entry.title}</p>
                        <p className="truncate text-xs text-ink/60">{entry.uploader ?? meta.uploader}</p>
                      </div>
                      <span className="text-xs text-emerald/70">{formatDuration(entry.duration)}</span>
                    </li>
                  ))}
                </ol>
                {meta.playlist.entries.length > 6 ? (
                  <p className="mt-3 text-xs text-ink/60">… et {meta.playlist.entries.length - 6} autres titres.</p>
                ) : null}
              </>
            )}
          </div>
        ) : null}

        <div className="rounded-2xl bg-mint/20 p-4 text-sm text-emerald/80 shadow-innerSoft">
          <p className="font-semibold text-emerald">Prêt à télécharger</p>
          <p className="mt-2 leading-relaxed">
            Cliquez sur « Download » pour ajouter ce média à la file. Les progrès s’afficheront ici dès le démarrage du
            téléchargement.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 rounded-2xl bg-white/60 p-6 text-center text-ink/70 shadow-innerSoft">
      <p className="text-lg font-semibold">Aucun élément sélectionné</p>
      <p className="text-sm leading-relaxed">
        Collez un lien pour analyser automatiquement la source, ou choisissez un téléchargement existant dans la file.
      </p>
    </div>
  );
}
