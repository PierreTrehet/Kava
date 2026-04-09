import { invoke } from "@tauri-apps/api/tauri";

export const isTauriApp = () =>
  typeof window !== "undefined" &&
  typeof (window as typeof window & { __TAURI_IPC__?: unknown }).__TAURI_IPC__ ===
    "function";

type LogicalWindowSize = {
  width: number;
  height: number;
};

type DesktopWindowState = {
  size: LogicalWindowSize;
  maximized: boolean;
};

let previousDesktopWindowState: DesktopWindowState | null = null;

const DEFAULT_DESKTOP_SIZE: LogicalWindowSize = {
  width: 1280,
  height: 800
};

const DEFAULT_MIN_SIZE: LogicalWindowSize = {
  width: 420,
  height: 180
};

const MINI_PLAYER_SIZE: LogicalWindowSize = {
  width: 520,
  height: 104
};

const MINI_PLAYER_MIN_SIZE: LogicalWindowSize = {
  width: 292,
  height: 104
};

const MINI_PLAYER_MAX_SIZE: LogicalWindowSize = {
  width: 960,
  height: 104
};

const getCurrentWindow = async () => {
  const windowApi = await import("@tauri-apps/api/window");
  const currentWindow =
    "getCurrent" in windowApi && typeof windowApi.getCurrent === "function"
      ? windowApi.getCurrent()
      : windowApi.appWindow;

  return {
    LogicalSize: windowApi.LogicalSize,
    currentWindow
  };
};

const runWindowMutation = async (
  label: string,
  mutation: () => Promise<void>
) => {
  try {
    await mutation();
    return true;
  } catch (error) {
    console.error(`tauri: unable to ${label}`, error);
    return false;
  }
};

const syncMiniPlayerChrome = async (enabled: boolean) => {
  if (!isTauriApp()) {
    return true;
  }

  try {
    await invoke("window_set_mini_player_chrome", { enabled });
    return true;
  } catch (error) {
    console.error("tauri: mini player chrome sync failed", error);
    return false;
  }
};

export async function setWindowTransitionsDisabled(disabled: boolean) {
  if (!isTauriApp()) {
    return true;
  }

  try {
    await invoke("window_set_transitions_disabled", { disabled });
    return true;
  } catch (error) {
    console.error("tauri: window transition policy sync failed", error);
    return false;
  }
}

export async function setMiniPlayerWindow(enabled: boolean) {
  if (!isTauriApp()) {
    return true;
  }

  try {
    const { LogicalSize, currentWindow } = await getCurrentWindow();
    let success = true;

    if (enabled) {
      const scaleFactor = await currentWindow.scaleFactor().catch(() => 1);
      const innerSize = await currentWindow.innerSize().catch(() => null);
      const currentSize = innerSize ? innerSize.toLogical(scaleFactor) : null;
      const isMaximized = await currentWindow.isMaximized().catch(() => false);

      if (
        currentSize &&
        (currentSize.width > MINI_PLAYER_SIZE.width + 40 ||
          currentSize.height > MINI_PLAYER_SIZE.height + 40)
      ) {
        previousDesktopWindowState = {
          size: {
            width: currentSize.width,
            height: currentSize.height
          },
          maximized: isMaximized
        };
      }
      if (isMaximized) {
        success =
          (await runWindowMutation("restore a maximized window", () =>
            currentWindow.unmaximize()
          )) && success;
      }

      success = (await syncMiniPlayerChrome(true)) && success;
      success =
        (await runWindowMutation("restore a minimized window", () =>
          currentWindow.unminimize()
        )) && success;
      success =
        (await runWindowMutation("hide window decorations", () =>
          currentWindow.setDecorations(false)
        )) && success;
      success =
        (await runWindowMutation("enable mini player resizing", () =>
          currentWindow.setResizable(true)
        )) && success;
      success =
        (await runWindowMutation("apply mini player minimum size", () =>
          currentWindow.setMinSize(
            new LogicalSize(MINI_PLAYER_MIN_SIZE.width, MINI_PLAYER_MIN_SIZE.height)
          )
        )) && success;
      success =
        (await runWindowMutation("apply mini player maximum size", () =>
          currentWindow.setMaxSize(
            new LogicalSize(MINI_PLAYER_MAX_SIZE.width, MINI_PLAYER_MAX_SIZE.height)
          )
        )) && success;
      success =
        (await runWindowMutation("set mini player size", () =>
          currentWindow.setSize(
            new LogicalSize(MINI_PLAYER_SIZE.width, MINI_PLAYER_SIZE.height)
          )
        )) && success;
      success =
        (await runWindowMutation("center the mini player", () =>
          currentWindow.center()
        )) && success;
      success =
        (await runWindowMutation("focus the mini player", () =>
          currentWindow.setFocus()
        )) && success;
      return success;
    }

    const nextWindowState = previousDesktopWindowState ?? {
      size: DEFAULT_DESKTOP_SIZE,
      maximized: true
    };
    success = (await syncMiniPlayerChrome(false)) && success;
    success =
      (await runWindowMutation("restore window decorations", () =>
        currentWindow.setDecorations(true)
      )) && success;
    success =
      (await runWindowMutation("restore window resizing", () =>
        currentWindow.setResizable(true)
      )) && success;
    success =
      (await runWindowMutation("restore desktop minimum size", () =>
        currentWindow.setMinSize(
          new LogicalSize(DEFAULT_MIN_SIZE.width, DEFAULT_MIN_SIZE.height)
        )
      )) && success;
    success =
      (await runWindowMutation("restore desktop maximum size", () =>
        currentWindow.setMaxSize(null)
      )) && success;
    success =
      (await runWindowMutation("restore desktop size", () =>
        currentWindow.setSize(
          new LogicalSize(nextWindowState.size.width, nextWindowState.size.height)
        )
      )) && success;
    if (nextWindowState.maximized) {
      success =
        (await runWindowMutation("maximize the desktop window", () =>
          currentWindow.maximize()
        )) && success;
    }
    success =
      (await runWindowMutation("center the desktop window", () =>
        nextWindowState.maximized ? Promise.resolve() : currentWindow.center()
      )) && success;
    success =
      (await runWindowMutation("focus the desktop window", () =>
        currentWindow.setFocus()
      )) && success;
    return success;
  } catch (error) {
    console.error("tauri: mini player window toggle failed", error);
    return false;
  }
}

export async function setWindowAlwaysOnTop(alwaysOnTop: boolean) {
  if (!isTauriApp()) {
    return true;
  }

  try {
    const { currentWindow } = await getCurrentWindow();
    await currentWindow.setAlwaysOnTop(alwaysOnTop);
    return true;
  } catch (error) {
    console.error("tauri: always-on-top toggle failed", error);
    return false;
  }
}

export async function startWindowDragging() {
  if (!isTauriApp()) {
    return false;
  }

  try {
    const { currentWindow } = await getCurrentWindow();
    await currentWindow.startDragging();
    return true;
  } catch (error) {
    console.error("tauri: window dragging failed", error);
    return false;
  }
}
