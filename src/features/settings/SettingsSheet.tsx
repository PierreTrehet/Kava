import { getDiagnostics, type DiagnosticsInfo } from "@/lib/ipc";
import { Dispatch, SetStateAction, useEffect, useState } from "react";

export type SettingsSheetProps = {
  open: boolean;
  onOpenChange: Dispatch<SetStateAction<boolean>>;
};

export function SettingsSheet({ open, onOpenChange }: SettingsSheetProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [diagnostics, setDiagnostics] = useState<DiagnosticsInfo | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    refreshDiagnostics();
  }, [open]);

  const refreshDiagnostics = () => {
    setLoading(true);
    setError(null);
    getDiagnostics()
      .then((snapshot) => {
        setDiagnostics(snapshot);
        setLoading(false);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : "Impossible de recuperer les diagnostics");
        setLoading(false);
      });
  };

  if (!open) {
    return null;
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-end bg-black/60 backdrop-blur">
      <aside className="h-full w-full max-w-lg border-l border-white/10 bg-black/90 p-6 text-white">
        <header className="mb-6 flex items-center justify-between">
          <div>
            <h2 className="text-xl font-semibold">Parametres</h2>
            <p className="text-sm text-white/60">Preferences locales stockees dans SQLite.</p>
          </div>
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="rounded-md border border-white/20 px-3 py-1 text-sm text-white/70 hover:bg-white/10"
          >
            Fermer
          </button>
        </header>
        <form className="space-y-5 text-sm">
          <fieldset className="space-y-2">
            <legend className="text-xs uppercase text-white/50">Preferences de sortie</legend>
            <label className="flex flex-col gap-1">
              <span>Dossier audio par defaut</span>
              <input
                type="text"
                placeholder="%UserProfile%/Music"
                className="rounded border border-white/15 bg-black/40 px-3 py-2 text-white/80 placeholder:text-white/30"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span>Format audio par defaut</span>
              <select className="rounded border border-white/15 bg-black/40 px-3 py-2 text-white/80">
                <option value="mp3">MP3</option>
                <option value="flac">FLAC</option>
                <option value="aac">AAC</option>
                <option value="ogg">OGG</option>
                <option value="wav">WAV</option>
              </select>
            </label>
          </fieldset>

          <fieldset className="space-y-2">
            <legend className="text-xs uppercase text-white/50">Licence & Freemium</legend>
            <div className="rounded border border-white/15 bg-black/20 p-3 text-white/70">
              <p>Statut : Free  -  10 telechargements restants.</p>
              <button
                type="button"
                className="mt-2 rounded border border-white/15 px-3 py-1 text-sm hover:bg-white/10"
              >
                Activer une licence
              </button>
            </div>
          </fieldset>

          <fieldset className="space-y-2">
            <legend className="text-xs uppercase text-white/50 flex items-center gap-2">
              Diagnostics
              <button
                type="button"
                onClick={refreshDiagnostics}
                className="rounded border border-white/15 px-2 py-1 text-xs text-white/70 hover:bg-white/10"
              >
                Actualiser
              </button>
            </legend>
            {loading ? (
              <p className="text-xs text-white/60">Collecte des informations...</p>
            ) : null}
            {error ? (
              <p className="text-xs text-red-300">{error}</p>
            ) : null}
            {diagnostics ? (
              <ul className="space-y-1 text-white/60">
                <li>Application : {diagnostics.app_version}</li>
                <li>Tauri : {diagnostics.tauri_version}</li>
                <li>OS : {diagnostics.os}</li>
                <li>yt-dlp : {diagnostics.yt_dlp}</li>
                <li>FFmpeg : {diagnostics.ffmpeg}</li>
                <li>libVLC : {diagnostics.libvlc}</li>
              </ul>
            ) : null}
          </fieldset>
        </form>
      </aside>
    </div>
  );
}
