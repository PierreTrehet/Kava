// Each click authorizes one document in the active tab. Only the document
// token and a possible ordinal reach storage, never the page or media URL.
const activations = new Map();
const opening = new Map();
const panelUrl = chrome.runtime.getURL('panel.html');
const popupUrl = (source) => panelUrl + '?source=' + source;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A Chrome app window may resolve open() without ever displaying a panel.
// Call open synchronously within the gesture, then ask the visible document.
async function openPanel(windowId) {
  let rejected = false;
  try {
    chrome.sidePanel.open({ windowId }).catch(() => {
      rejected = true;
    });
  } catch {
    rejected = true;
  }
  const win = await chrome.windows.get(windowId).catch(() => null);
  if (!win) return false;
  const deadline = Date.now() + (win.type === 'normal' ? 1500 : 250);
  do {
    const visible = await chrome.runtime
      .sendMessage({ kind: 'kava-panel-visible', windowId })
      .catch(() => false);
    if (visible === true) return true;
    if (rejected) return false;
    await wait(60);
  } while (Date.now() < deadline);
  return false;
}

// Only our own extension tab can be reused or closed. Chrome keeps these
// contexts across service-worker restarts. Never open a copy of the page.
async function detached(source) {
  const [context] = await chrome.runtime.getContexts({
    contextTypes: ['TAB'],
    documentUrls: [popupUrl(source)]
  });
  return context;
}

async function closeDetached(source) {
  const popup = await detached(source);
  if (popup) await chrome.tabs.remove(popup.tabId).catch(() => {});
}

async function openDetached(source) {
  const popup = await detached(source);
  if (popup) {
    try {
      const win = await chrome.windows.get(popup.windowId);
      await chrome.windows.update(popup.windowId, {
        ...(win.state === 'minimized' && { state: 'normal' }),
        focused: true
      });
      await chrome.tabs.update(popup.tabId, { active: true });
      return popup.windowId;
    } catch {
      // The user closed the window while the action was being handled.
    }
  }
  const win = await chrome.windows.create({
    type: 'popup',
    url: popupUrl(source),
    width: 460,
    height: 780,
    focused: true
  });
  return win.id;
}

function showDetached(source) {
  if (!opening.has(source))
    opening.set(
      source,
      openDetached(source).finally(() => opening.delete(source))
    );
  return opening.get(source);
}

async function activate(tab, info) {
  if (
    !tab?.active ||
    !Number.isInteger(tab.id) ||
    tab.url?.startsWith(panelUrl)
  )
    return;
  const panel = openPanel(tab.windowId);
  const activation = crypto.randomUUID();
  activations.set(tab.windowId, activation);
  let documentId, focus;
  try {
    const expected = info?.pageUrl || tab.url;
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [0] },
      func: (token, page) => {
        if (!page || page !== location.href) return false;
        // Hold the check in Chrome's isolated world for the first inspection.
        // A pushState can change the URL without changing documentId.
        const key = '__kavaFirstInspection';
        const check = (value) => token === value && page === location.href;
        globalThis[key] = check;
        setTimeout(() => {
          if (globalThis[key] === check) delete globalThis[key];
        }, 30000);
        return true;
      },
      args: [activation, expected || '']
    });
    if (frame?.result) documentId = frame.documentId;
  } catch {
    // A restricted or already replaced document must not fall through
    // to a scan of whatever page is open when the panel finishes loading.
  }
  if (info && documentId) {
    const media = ['audio', 'video'].includes(info.mediaType);
    const frame = info.frameId || 0;
    try {
      const [point] = await chrome.scripting.executeScript({
        target: frame
          ? { tabId: tab.id, frameIds: [frame] }
          : { tabId: tab.id, documentIds: [documentId] },
        func: (media, url) => {
          const nodes = document.querySelectorAll(
            media ? 'audio,video' : 'a[href]'
          );
          const node = [...nodes].find((el) =>
            media
              ? el.currentSrc === url ||
                el.src === url ||
                [...el.querySelectorAll('source')].some(
                  (src) => src.src === url
                )
              : el.href === url
          );
          return node ? [...nodes].indexOf(node) : -1;
        },
        args: [media, (media ? info.srcUrl : info.linkUrl) || '']
      });
      if (point?.result >= 0) focus = { frame, media, index: point.result };
    } catch {
      // An external player first needs a separate, domain-specific grant.
    }
  }
  const source = tab.windowId;
  const active = () => activations.get(source) === activation;
  try {
    const visible = await panel;
    if (!active()) return;
    const original = await chrome.tabs.get(tab.id);
    if (!active() || original.windowId !== source || !original.active) return;
    if (visible) await closeDetached(source);
    const panelId = visible ? source : await showDetached(source);
    if (!active()) return;
    await chrome.storage.session.set({
      ['scan-' + source]: {
        tabId: tab.id,
        panelId,
        activation,
        ...(documentId ? { documentId, bound: true } : { blocked: true }),
        focus
      }
    });
  } catch {
    // The tab or its window disappeared during startup. Never retarget.
  } finally {
    if (active()) activations.delete(source);
  }
}
chrome.action.onClicked.addListener((tab) => activate(tab));
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: 'kava-add',
    title: 'Ajouter à Kava…',
    contexts: ['link', 'audio', 'video'],
    documentUrlPatterns: ['https://*/*', 'http://*/*']
  });
});
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'kava-add') void activate(tab, info);
});
chrome.windows.onRemoved.addListener(
  (id) => {
    activations.delete(id);
    void closeDetached(id);
    return chrome.storage.session.remove(['scan-' + id, 'receipts-' + id]);
  },
  { windowTypes: ['normal', 'popup', 'app'] }
);

// Submit in the worker. Closing a side panel destroys its JS context even
// though the Windows app has already accepted the batch. Save its opaque
// receipt here, before returning the result to the (possibly closed) panel.
let storageWrite = Promise.resolve();
function rememberReceipt(windowId, request, answer) {
  const queue = request.action === 'queue';
  const id = queue ? answer?.receipt : answer?.mobile;
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,120}$/.test(id)) return;
  const count = queue
    ? (answer.results || []).filter((result) => result === 'queued').length
    : request.action === 'savepage'
      ? 1
      : (answer.results || []).filter((result) => result === 'saved').length;
  const key = 'receipts-' + windowId;
  const record = { id, kind: queue ? 'queue' : 'mobile', count };
  storageWrite = storageWrite
    .then(async () => {
      const saved = (await chrome.storage.session.get(key))[key] || [];
      // A closed window no longer owns a history.
      await chrome.windows.get(windowId);
      await chrome.storage.session.set({
        [key]: [record, ...saved.filter((r) => r.id !== id)].slice(0, 6)
      });
    })
    .catch(() => {});
  return storageWrite;
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (
    sender.id !== chrome.runtime.id ||
    message?.kind !== 'kava-transfer' ||
    !Number.isSafeInteger(message.windowId) ||
    (sender.url !== panelUrl && sender.url !== popupUrl(message.windowId))
  )
    return;
  const { windowId, request } = message;
  if (
    !['queue', 'mobile'].includes(request?.action) &&
    !(request?.action === 'savepage' && request.mobile === true)
  )
    return;
  void (async () => {
    try {
      const answer = await chrome.runtime.sendNativeMessage(
        'com.kava.desktop',
        request
      );
      await rememberReceipt(windowId, request, answer);
      return answer;
    } catch {
      return { error: 'host' };
    }
  })().then(respond);
  return true;
});

// Several panels may use the same host simultaneously. A pre-existing
// permission is never owned by Kava just because a reader uses it.
const readers = new Map();
const frameOrigin = /^https?:\/\/[\w.-]+\/\*$/;
async function pendingKey(origin) {
  const bytes = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(origin)
  );
  return 'pending-frame-' + Array.from(new Uint8Array(bytes)).join('-');
}

async function release(origin, unanswered) {
  const key = await pendingKey(origin);
  // The browser prompt can outlive both the panel and this worker. Keep only
  // an opaque, session-scoped marker when no response reached the panel.
  if (unanswered) await chrome.storage.session.set({ [key]: true });
  if (readers.has(origin)) return;
  const removed = await chrome.permissions.remove({ origins: [origin] });
  if (removed || !unanswered) await chrome.storage.session.remove(key);
}

chrome.permissions.onAdded.addListener(async ({ origins }) => {
  for (const origin of origins || []) {
    if (!frameOrigin.test(origin) || readers.has(origin)) continue;
    const key = await pendingKey(origin);
    if ((await chrome.storage.session.get(key))[key])
      await release(origin, false);
  }
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'kava-frame') return;
  let origin,
    lease,
    pending = false;
  port.onMessage.addListener((message) => {
    if (lease) {
      if (pending && typeof message?.granted === 'boolean') {
        lease.temporary ||= message.granted;
        pending = false;
      }
      return;
    }
    if (
      typeof message?.origin !== 'string' ||
      !frameOrigin.test(message.origin)
    )
      return;
    origin = message.origin;
    pending = message.requested === true;
    lease = readers.get(origin) || {
      count: 0,
      temporary: false,
      unanswered: false
    };
    lease.count++;
    readers.set(origin, lease);
  });
  port.onDisconnect.addListener(() => {
    if (!lease) return;
    const last = lease;
    lease = undefined;
    last.unanswered ||= pending;
    if (--last.count) return;
    readers.delete(origin);
    if (last.temporary || last.unanswered)
      return release(origin, last.unanswered).catch(() => {});
  });
});
