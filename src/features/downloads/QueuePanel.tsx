import { useEffect, useMemo } from "react";

import { cn } from "@/lib/cn";
import type { DownloadJob } from "@/lib/ipc";
import { useQueueStore } from "@/store/queueStore";

const STATE_LABELS: Record<DownloadJob["state"], string> = {
  queued: "En file",
  probing: "Analyse",
  downloading: "Telechargement",
  postproc: "Post-traitement",
  done: "Termine",
  error: "Erreur",
  paused: "En pause"
};

const formatRate = (rateBps?: number) => {
  if (!rateBps) {
    return "--";
  }
  const kb = rateBps / 1000;
  if (kb > 1000) {
    return `${(kb / 1000).toFixed(1)} MB/s`;
  }
  return `${Math.round(kb)} kB/s`;
};

const formatEta = (etaSec?: number) => {
  if (!etaSec) {
    return "--";
  }
  if (etaSec < 60) {
    return `${etaSec}s`;
  }
  const minutes = Math.floor(etaSec / 60);
  const seconds = etaSec % 60;
  return `${minutes}m ${seconds}s`;
};

export function QueuePanel() {
  const { jobs, loading, error, refresh, enqueue, pause, resume, cancel, remove } = useQueueStore(
    (state) => ({
      jobs: state.jobs,
      loading: state.loading,
      error: state.error,
      refresh: state.refresh,
      enqueue: state.enqueue,
      pause: state.pause,
      resume: state.resume,
      cancel: state.cancel,
      remove: state.remove
    })
  );

  useEffect(() => {
    refresh().catch((err) => console.error(err));
  }, [refresh]);

  const sortedJobs = useMemo(() => {
    return [...jobs].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }, [jobs]);

  const handleSimulate = async () => {
    try {
      await enqueue({ url: "https://example.com/audio", target: "audio" });
    } catch (err) {
      console.error(err);
    }
  };

  const hasJobs = sortedJobs.length > 0;

  return (
    <section className="rounded-xl border border-white/5 bg-white/5 p-4 shadow-sm">
      <header className="mb-4 flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold">File d'attente</h2>
          <p className="text-xs text-white/50">
            Pause/Resume/Annuler disponibles pour les telechargements actifs.
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs text-white/50">
          {loading ? <span className="animate-pulse">Actualisation...</span> : null}
          <button
            type="button"
            onClick={refresh}
            className="rounded border border-white/15 px-2 py-1 text-white/70 hover:bg-white/10"
          >
            Rafraichir
          </button>
          <button
            type="button"
            onClick={handleSimulate}
            className="rounded border border-white/15 px-2 py-1 text-white/70 hover:bg-white/10"
          >
            Simuler un job
          </button>
        </div>
      </header>
      {error ? (
        <div className="mb-3 rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200">
          {error}
        </div>
      ) : null}
      <div className="space-y-3">
        {hasJobs ? (
          sortedJobs.map((item) => (
            <JobCard
              key={item.id}
              job={item}
              onPause={pause}
              onResume={resume}
              onCancel={cancel}
              onRemove={remove}
            />
          ))
        ) : (
          <div className="rounded-lg border border-white/10 bg-black/30 p-4 text-sm text-white/60">
            Aucun telechargement. Lancez une analyse pour ajouter un job.
          </div>
        )}
      </div>
    </section>
  );
}

type JobCardProps = {
  job: DownloadJob;
  onPause: (id: string) => Promise<void>;
  onResume: (id: string) => Promise<void>;
  onCancel: (id: string) => Promise<void>;
  onRemove: (id: string, deleteFile?: boolean) => Promise<void>;
};

function JobCard({ job, onPause, onResume, onCancel, onRemove }: JobCardProps) {
  const disableControls = job.state === "done" || job.state === "error";

  const withJob = (action: (id: string) => Promise<void>) => () => {
    action(job.id).catch((err) => console.error(err));
  };

  const withRemove = (deleteFile?: boolean) => () => {
    onRemove(job.id, deleteFile).catch((err) => console.error(err));
  };

  return (
    <article className="rounded-lg border border-white/10 bg-black/30 p-3 text-sm text-white/70">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-medium text-white">{job.title ?? job.url}</p>
          <p className="text-xs text-white/40">Source : {job.source}</p>
        </div>
        <span
          className={cn(
            "rounded-full border px-3 py-1 text-xs uppercase",
            job.state === "done"
              ? "border-emerald-400/40 text-emerald-200"
              : job.state === "error"
              ? "border-red-400/40 text-red-200"
              : job.state === "paused"
              ? "border-amber-400/40 text-amber-200"
              : "border-white/20 text-white/60"
          )}
        >
          {STATE_LABELS[job.state]}
        </span>
      </div>
      <div className="mt-2 grid gap-4 text-xs text-white/50 md:grid-cols-4">
        <span>Progression : {Math.round(job.progress)}%</span>
        <span>Debit : {formatRate(job.rate_bps)}</span>
        <span>ETA : {formatEta(job.eta_sec)}</span>
        <span>Mise a jour : {new Date(job.updated_at).toLocaleTimeString()}</span>
      </div>
      <div className="mt-2 h-2 overflow-hidden rounded bg-white/10">
        <div className="h-full bg-white/60" style={{ width: `${Math.min(job.progress, 100)}%` }} />
      </div>
      {job.error ? (
        <p className="mt-2 text-xs text-red-200">Erreur : {job.error}</p>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-2 text-xs">
        <button
          type="button"
          onClick={withJob(onPause)}
          disabled={disableControls || job.state === "paused"}
          className="rounded border border-white/15 px-3 py-1 text-white/70 hover:bg-white/10 disabled:opacity-40"
        >
          Pause
        </button>
        <button
          type="button"
          onClick={withJob(onResume)}
          disabled={disableControls || job.state === "queued"}
          className="rounded border border-white/15 px-3 py-1 text-white/70 hover:bg-white/10 disabled:opacity-40"
        >
          Reprendre
        </button>
        <button
          type="button"
          onClick={withJob(onCancel)}
          disabled={disableControls}
          className="rounded border border-red-400/40 px-3 py-1 text-red-200 hover:bg-red-500/10 disabled:opacity-40"
        >
          Annuler
        </button>
        <button
          type="button"
          onClick={withRemove(false)}
          className="rounded border border-white/15 px-3 py-1 text-white/50 hover:bg-white/10"
        >
          Retirer
        </button>
      </div>
    </article>
  );
}
