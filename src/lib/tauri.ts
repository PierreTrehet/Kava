import { invoke, isTauri as isTauriApp } from '@tauri-apps/api/core';
import type {
  PhysicalPosition,
  Window as DesktopWindow
} from '@tauri-apps/api/window';

export { isTauriApp };

export const MINI_PLAYER = {
  width: 468,
  height: 82,
  minWidth: 292,
  maxWidth: 960
};
const desktopLimits = { minWidth: 420, minHeight: 180 };
type DesktopState = {
  size: { width: number; height: number };
  position: PhysicalPosition | null;
  maximized: boolean;
};

let desktop: DesktopState | null = null;
let miniWidth = MINI_PLAYER.width;
let transition = Promise.resolve(true);

async function logicalSize(win: DesktopWindow) {
  const [size, scale] = await Promise.all([win.innerSize(), win.scaleFactor()]);
  return size.toLogical(scale);
}

// Optional OS decorations, centering and focus must not invalidate a resize.
// In particular, older DWM versions can reject border and corner preferences.
async function optional(action: string, work: () => Promise<unknown>) {
  try {
    await work();
  } catch (error) {
    console.warn('Kava window: ' + action, error);
  }
}

function setFrame(enabled: boolean) {
  return optional('mini player frame', () =>
    invoke('window_set_mini_player_chrome', { enabled })
  );
}

export async function setWindowTransitionsDisabled(disabled: boolean) {
  if (!isTauriApp()) return true;
  try {
    await invoke('window_set_transitions_disabled', { disabled });
    return true;
  } catch (error) {
    console.warn('Kava window: transition policy', error);
    return false;
  }
}

async function resizePlayer(win: DesktopWindow) {
  const { LogicalSize } = await import('@tauri-apps/api/window');
  await setFrame(true);
  await win.setDecorations(false);
  await win.setResizable(true);
  // Change both bounds together. A desktop minimum cannot coexist with
  // the fixed height of the player, even briefly, during restoration.
  await win.setSizeConstraints({
    minWidth: MINI_PLAYER.minWidth,
    maxWidth: MINI_PLAYER.maxWidth,
    minHeight: MINI_PLAYER.height,
    maxHeight: MINI_PLAYER.height
  });
  await win.setSize(new LogicalSize(miniWidth, MINI_PLAYER.height));
  const size = await logicalSize(win);
  if (
    Math.abs(size.height - MINI_PLAYER.height) > 2 ||
    size.width < MINI_PLAYER.minWidth - 2 ||
    size.width > MINI_PLAYER.maxWidth + 2
  ) {
    throw new Error('The mini player size was not applied');
  }
  await optional('center player', () => win.center());
}

async function restoreDesktop(win: DesktopWindow, state: DesktopState) {
  const { LogicalSize } = await import('@tauri-apps/api/window');
  await win.setSizeConstraints(desktopLimits);
  await win.setDecorations(true);
  await win.setResizable(true);
  await setFrame(false);
  await win.setSize(new LogicalSize(state.size.width, state.size.height));
  const position = state.position;
  if (position)
    await optional('restore position', () => win.setPosition(position));
  if (state.maximized) await win.maximize();
}

async function applyMiniPlayer(enabled: boolean) {
  if (enabled === Boolean(desktop)) return true;
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  const win = getCurrentWindow();
  if (enabled) {
    const maximized = await win.isMaximized();
    if (maximized) await win.unmaximize();
    // Save the restored dimensions, not those of a maximized monitor.
    let state: DesktopState | undefined;
    try {
      const [size, position] = await Promise.all([
        logicalSize(win),
        win.outerPosition().catch(() => null)
      ]);
      state = { size, position, maximized };
      await resizePlayer(win);
      desktop = state;
    } catch (error) {
      if (state) await restoreDesktop(win, state);
      else if (maximized) await win.maximize();
      throw error;
    }
  } else if (desktop) {
    const size = await logicalSize(win).catch(() => null);
    if (size)
      miniWidth = Math.min(
        MINI_PLAYER.maxWidth,
        Math.max(MINI_PLAYER.minWidth, Math.round(size.width))
      );
    try {
      await restoreDesktop(win, desktop);
      desktop = null;
    } catch (error) {
      // Leave the controls accessible, so the user can retry restoration.
      await resizePlayer(win);
      throw error;
    }
  }
  await optional('focus', () => win.setFocus());
  return true;
}

export function setMiniPlayerWindow(enabled: boolean): Promise<boolean> {
  if (!isTauriApp()) return Promise.resolve(true);
  // A fast double click or a viewport change must not overwrite the snapshot
  // while the previous request is still resizing the same native window.
  transition = transition
    .then(() => applyMiniPlayer(enabled))
    .catch((error) => {
      console.error('Kava window: toggle failed', error);
      return false;
    });
  return transition;
}

export async function setWindowAlwaysOnTop(alwaysOnTop: boolean) {
  if (!isTauriApp()) {
    return true;
  }

  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().setAlwaysOnTop(alwaysOnTop);
    return true;
  } catch (error) {
    console.error('tauri: always-on-top toggle failed', error);
    return false;
  }
}

export async function startWindowDragging(edge?: 'East' | 'West') {
  if (!isTauriApp()) return false;
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    const win = getCurrentWindow();
    if (edge) await win.startResizeDragging(edge);
    else await win.startDragging();
    return true;
  } catch (error) {
    console.error('Kava window: drag failed', error);
    return false;
  }
}
