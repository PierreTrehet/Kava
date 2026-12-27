// A click grants activeTab to this tab only. Keep just the activation and
// tab ID in memory, never the URLs or results of a previous browsing session.
chrome.action.onClicked.addListener(async (tab) => {
  const panel = chrome.sidePanel.open({ windowId: tab.windowId });
  await chrome.storage.session.set({
    ['scan-' + tab.windowId]: { tabId: tab.id, activation: crypto.randomUUID() }
  });
  await panel;
});
chrome.windows.onRemoved.addListener((id) =>
  chrome.storage.session.remove('scan-' + id)
);
