function installFileDrop(origin, invokeKey) {
  'use strict';
  // Installed in the local main window only. Keep the IPC key inside this
  // closure, as Tauri does in its own postMessage implementation.
  if (
    window !== window.top ||
    location.origin !== origin ||
    window.__KAVA_DROP__
  )
    return;
  const webview = window.chrome?.webview;
  const ipc = window.__TAURI_INTERNALS__;
  if (!webview?.postMessageWithAdditionalObjects || !ipc) return;
  const send = webview.postMessageWithAdditionalObjects.bind(webview);
  const stringify = JSON.stringify.bind(JSON);
  Object.defineProperty(window, '__KAVA_DROP__', {
    value(event) {
      if (
        !(event instanceof DragEvent) ||
        !event.isTrusted ||
        event.type !== 'drop' ||
        event.currentTarget !== window ||
        !event.dataTransfer?.files.length
      ) {
        throw new Error('A file drop is required');
      }
      const ticket = crypto.randomUUID();
      const callback = ipc.transformCallback(() => {}, true);
      try {
        send(
          stringify({
            __proto__: null,
            cmd: 'drop_status',
            callback,
            error: callback,
            payload: { __proto__: null, ticket },
            __TAURI_INVOKE_KEY__: invokeKey
          }),
          event.dataTransfer.files
        );
        return ticket;
      } catch (e) {
        ipc.unregisterCallback(callback);
        throw e;
      }
    }
  });
}
