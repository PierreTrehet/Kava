import { invoke } from "@tauri-apps/api/tauri";
import {
  getBrowserPlayerState,
  setBrowserPlayerState
} from "@/lib/browserMocks";
import { isTauriApp } from "@/lib/tauri";

export type PlayerKind = "audio" | "video";

export type PlayerSnapshot = {
  path: string;
  kind: PlayerKind;
  state: "idle" | "playing" | "paused" | "stopped" | "error";
  positionMs: number;
  durationMs: number;
  volume: number;
  usingVlc: boolean;
  engine: "none" | "mediaElement" | "mpv";
};

const invokeCommand = async <T>(
  command: string,
  args?: Record<string, unknown>,
  browserFallback?: () => T | Promise<T>
) => {
  if (isTauriApp()) {
    return invoke<T>(command, args);
  }
  if (browserFallback) {
    return browserFallback();
  }
  throw new Error(`TAURI_UNAVAILABLE:${command}`);
};

export async function playerLoad(path: string, kind: PlayerKind) {
  return invokeCommand<PlayerSnapshot>(
    "player_load",
    { payload: { path, kind } },
    () =>
      setBrowserPlayerState({
        path,
        kind,
        state: "paused",
        positionMs: 0,
        durationMs: 225000,
        engine: "mediaElement"
      })
  );
}

export async function playerPlay() {
  return invokeCommand<PlayerSnapshot>("player_play", undefined, () =>
    setBrowserPlayerState({ state: "playing", engine: "mediaElement" })
  );
}

export async function playerPause() {
  return invokeCommand<PlayerSnapshot>("player_pause", undefined, () =>
    setBrowserPlayerState({ state: "paused", engine: "mediaElement" })
  );
}

export async function playerStop() {
  return invokeCommand<PlayerSnapshot>("player_stop", undefined, () =>
    setBrowserPlayerState({
      state: "stopped",
      positionMs: 0,
      durationMs: 0,
      path: "",
      engine: "mediaElement"
    })
  );
}

export async function playerSeek(positionMs: number) {
  return invokeCommand<PlayerSnapshot>(
    "player_seek",
    { payload: { positionMs } },
    () => setBrowserPlayerState({ positionMs, engine: "mediaElement" })
  );
}

export async function playerSetVolume(volume: number) {
  return invokeCommand<PlayerSnapshot>(
    "player_set_volume",
    { payload: { volume } },
    () => setBrowserPlayerState({ volume, engine: "mediaElement" })
  );
}

export async function playerState() {
  return invokeCommand<PlayerSnapshot>("player_state", undefined, () =>
    getBrowserPlayerState()
  );
}
