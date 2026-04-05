import { invoke } from "@tauri-apps/api/tauri";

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

export async function playerLoad(path: string, kind: PlayerKind) {
  return invoke<PlayerSnapshot>("player_load", { payload: { path, kind } });
}

export async function playerPlay() {
  return invoke<PlayerSnapshot>("player_play");
}

export async function playerPause() {
  return invoke<PlayerSnapshot>("player_pause");
}

export async function playerStop() {
  return invoke<PlayerSnapshot>("player_stop");
}

export async function playerSeek(positionMs: number) {
  return invoke<PlayerSnapshot>("player_seek", { payload: { positionMs } });
}

export async function playerSetVolume(volume: number) {
  return invoke<PlayerSnapshot>("player_set_volume", { payload: { volume } });
}

export async function playerState() {
  return invoke<PlayerSnapshot>("player_state");
}
