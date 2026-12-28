import { inspectPage } from './detect.js';

const $ = (id) => document.getElementById(id);
const WINDOW_MS = 30_000;

// A controller belongs to one activation of one tab. No content script, event
// monitor, resource list or tab-specific grant survives the observation.
export function observeTab(
  session,
  { current, refresh, acceptFrame, suspend }
) {
  let since = null;
  let until = Date.now() + WINDOW_MS;
  let tick;
  let disposed = false;
  let paused = false;
  let initialized = false;
  let generation = 0;
  const frames = new Map();
  const domains = new Set();
  const controls = new Set();
  const usable = () => !disposed && !paused && current() && !session.stale;
  const note = (text) => {
    if (!disposed && current()) $('capture-note').textContent = text;
  };
  const active = async () => {
    const [tab] = await chrome.tabs.query({
      windowId: session.windowId,
      active: true
    });
    return (
      usable() &&
      tab?.id === session.tabId &&
      (!tab.url || tab.url === session.page)
    );
  };
  function display() {
    if (disposed || !current()) return;
    const button = $('observe');
    button.disabled = !usable() || !session.generic;
    button.setAttribute('aria-pressed', String(!!since));
    button.textContent = since
      ? 'Arrêter · ' +
        Math.max(0, Math.ceil((until - Date.now()) / 1000)) +
        ' s'
      : 'Repérer pendant la lecture';
  }
  function release() {
    for (const port of frames.values()) port?.disconnect();
    frames.clear();
    domains.clear();
  }
  function stop(reason = '') {
    generation++;
    clearTimeout(tick);
    until = 0;
    since = null;
    release();
    if (reason) note(reason);
    display();
  }
  async function readFrame(origin) {
    const id = generation;
    if (!(await active()) || id !== generation) return;
    const responses = await chrome.scripting.executeScript({
      target: { tabId: session.tabId, allFrames: true },
      func: inspectPage,
      args: [
        null,
        false,
        { origin, observeSince: since, domains: [...domains] }
      ]
    });
    if (id !== generation || !(await active()) || id !== generation) return;
    let count = 0;
    for (const { result, frameId } of responses) {
      if (!result?.page || new URL(result.page).origin !== origin) continue;
      count += result.items.length;
      acceptFrame({
        ...result,
        frameId,
        items: result.items.map((item) => ({
          ...item,
          frameId,
          frame: origin,
          key: item.temporary ? 'frame:' + frameId + ':' + item.key : item.key
        }))
      });
      offerDomains(result);
    }
    return count;
  }
  async function permit(origin, frame) {
    if (!usable() || !/^https?:\/\/[\w.-]+$/.test(origin)) return;
    const label = new URL(origin).hostname;
    const key = (frame ? 'frame:' : 'resource:') + origin;
    if (controls.has(key)) return;
    controls.add(key);
    const origins = [origin + '/*'];
    if (!usable()) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.origin = origin;
    button.textContent =
      (frame ? 'Examiner le lecteur sur ' : 'Inclure les flux de ') + label;
    button.onclick = async () => {
      const id = generation;
      if (!usable()) return;
      if (!frame) {
        // Resource Timing already exposes the host to this document. Never
        // request permission to inject code into a CDN to use that clue.
        if (!since || Date.now() >= until) {
          note(
            'Relance « Repérer pendant la lecture » avant d’inclure ce domaine.'
          );
          return;
        }
        domains.add(origin);
        note('Flux de ' + label + ' inclus pour cette recherche.');
        return;
      }
      button.disabled = true;
      let port;
      try {
        // Another window may have closed its last reader since the button
        // was drawn. Recheck on this click, including already open frames.
        const existing = await chrome.permissions.contains({ origins });
        if (!usable() || id !== generation) return;
        if (!existing && frames.has(origin)) {
          frames.get(origin)?.disconnect();
          frames.delete(origin);
        }
        if (!frames.has(origin)) {
          // Tell the worker before asking. The permission prompt may still
          // be visible when the user closes this panel.
          port = chrome.runtime.connect({ name: 'kava-frame' });
          port.postMessage({ origin: origins[0], requested: !existing });
          if (!existing) {
            const granted = await chrome.permissions.request({ origins });
            port.postMessage({ granted });
            if (!granted) {
              note(
                'Accès refusé à ' +
                  label +
                  '. Les autres titres restent disponibles.'
              );
              return;
            }
          }
        }
        if (id !== generation || !(await active()) || id !== generation) return;
        const count = await readFrame(origin);
        if (id !== generation) return;
        if (since && Date.now() < until && !frames.has(origin)) {
          frames.set(origin, port);
          port = null;
        }
        note(
          count
            ? 'Lecteur examiné sur ' + label + '.'
            : 'Aucun média accessible sur ' +
                label +
                '. Essaie pendant la lecture.'
        );
      } catch {
        note(
          'Accès au lecteur impossible. Vérifie les autorisations de Chrome.'
        );
      } finally {
        port?.disconnect();
        button.disabled = !usable();
      }
    };
    $('frames').append(button);
  }
  function offerDomains(result) {
    for (const origin of result.frames || []) void permit(origin, true);
    for (const origin of result.resources || []) void permit(origin, false);
  }
  function schedule() {
    clearTimeout(tick);
    const id = generation;
    if (!usable() || !session.generic || !until) return;
    if (Date.now() >= until) {
      stop(
        since ? 'Recherche terminée. Les résultats restent disponibles.' : ''
      );
      return;
    }
    tick = setTimeout(
      async () => {
        if (!usable() || id !== generation) return;
        if (Date.now() >= until) {
          stop(
            since
              ? 'Recherche terminée. Les résultats restent disponibles.'
              : ''
          );
          return;
        }
        display();
        if (!session.walk && !session.connecting) {
          await refresh();
          if (id !== generation || !usable()) return;
          for (const [origin, port] of frames) {
            if (id !== generation || !usable()) return;
            try {
              // Extension service workers may sleep after 30 s of inactivity.
              port.postMessage({ active: true });
            } catch {
              frames.delete(origin);
              continue;
            }
            await readFrame(origin).catch(() => {});
          }
        }
        if (id === generation) schedule();
      },
      Math.min(since ? 900 : 1800, until - Date.now())
    );
  }
  $('observe').onclick = () => {
    if (!usable()) return;
    if (since) {
      stop('Recherche arrêtée.');
      return;
    }
    generation++;
    since = Date.now();
    until = since + WINDOW_MS;
    note(
      'Lance la lecture dans cet onglet. Seuls les nouveaux flux sont recherchés pendant 30 s.'
    );
    display();
    schedule();
  };
  function pause() {
    if (!usable()) return;
    paused = true;
    stop(
      'Recherche arrêtée. Clique à nouveau sur Kava dans l’onglet à examiner.'
    );
    suspend();
  }
  const onTab = ({ tabId, windowId }) => {
    if (windowId === session.windowId && tabId !== session.tabId) pause();
  };
  const onUpdate = (tabId, change) => {
    if (
      tabId === session.tabId &&
      (change.status === 'loading' ||
        (change.url && change.url !== session.page))
    )
      pause();
  };
  const onClose = (tabId) => {
    if (tabId === session.tabId) pause();
  };
  chrome.tabs.onActivated.addListener(onTab);
  chrome.tabs.onUpdated.addListener(onUpdate);
  chrome.tabs.onRemoved.addListener(onClose);
  chrome.tabs.onDetached.addListener(onClose);
  window.addEventListener('pagehide', pause);
  $('frames').replaceChildren();
  $('capture').hidden = true;
  $('capture').open = false;
  note('');
  display();
  return {
    stop,
    options: () => ({
      observeSince: since,
      domains: [...domains],
      activation: session.bound && !session.page ? session.activation : null,
      focus: session.focus?.frame === 0 ? session.focus : null
    }),
    generation: () => generation,
    accept(result) {
      if (!usable()) return;
      $('capture').hidden = !result.generic;
      if (result.generic) {
        if (!initialized) {
          $('capture').open = !result.items.length;
          if (!result.stablePage)
            note(
              'La page n’a pas d’adresse durable. Seuls les médias publics peuvent être retenus.'
            );
          initialized = true;
        }
        offerDomains(result);
        if (!tick) schedule();
      }
      display();
    },
    pause,
    dispose() {
      stop();
      disposed = true;
      chrome.tabs.onActivated.removeListener(onTab);
      chrome.tabs.onUpdated.removeListener(onUpdate);
      chrome.tabs.onRemoved.removeListener(onClose);
      chrome.tabs.onDetached.removeListener(onClose);
      window.removeEventListener('pagehide', pause);
    }
  };
}
