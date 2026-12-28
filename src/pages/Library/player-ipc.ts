import { invokeCommand } from '@/lib/invokeCommand';

export type PlayerKind = 'audio' | 'video';

export type PlayerSnapshot = {
  path: string;
  kind: PlayerKind;
  state: 'idle' | 'playing' | 'paused' | 'stopped' | 'error' | 'ended';
  positionMs: number;
  durationMs: number;
  volume: number;
  usingVlc: boolean;
  engine: 'none' | 'mediaElement' | 'mpv';
  joined?: { from: string; id: string };
};

export async function playerLoad(
  path: string,
  kind: PlayerKind,
  startMs = 0,
  gainDb = 0
) {
  return invokeCommand<PlayerSnapshot>(
    'player_load',
    { payload: { path, kind, startMs, gainDb } },
    (mocks) =>
      mocks.setBrowserPlayerState({
        path,
        kind,
        state: 'paused',
        positionMs: startMs,
        durationMs: 225000,
        engine: 'mediaElement'
      })
  );
}

export async function playerPlay() {
  return invokeCommand<PlayerSnapshot>('player_play', undefined, (mocks) =>
    mocks.setBrowserPlayerState({ state: 'playing', engine: 'mediaElement' })
  );
}

export async function playerPause() {
  return invokeCommand<PlayerSnapshot>('player_pause', undefined, (mocks) =>
    mocks.setBrowserPlayerState({ state: 'paused', engine: 'mediaElement' })
  );
}

export async function playerStop() {
  return invokeCommand<PlayerSnapshot>('player_stop', undefined, (mocks) =>
    mocks.setBrowserPlayerState({
      state: 'stopped',
      positionMs: 0,
      durationMs: 0,
      path: '',
      engine: 'mediaElement'
    })
  );
}

export async function playerSeek(positionMs: number) {
  return invokeCommand<PlayerSnapshot>(
    'player_seek',
    { payload: { positionMs } },
    (mocks) =>
      mocks.setBrowserPlayerState({ positionMs, engine: 'mediaElement' })
  );
}

export async function playerSetVolume(volume: number) {
  return invokeCommand<PlayerSnapshot>(
    'player_set_volume',
    { payload: { volume } },
    (mocks) => mocks.setBrowserPlayerState({ volume, engine: 'mediaElement' })
  );
}

export async function playerState() {
  return invokeCommand<PlayerSnapshot>('player_state', undefined, (mocks) =>
    mocks.getBrowserPlayerState()
  );
}
