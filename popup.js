const ids = {
  annotationCount: document.getElementById("annotationCount"),
  clearPage: document.getElementById("clearPage"),
  historyCount: document.getElementById("historyCount"),
  modeToggle: document.getElementById("modeToggle"),
  openHistory: document.getElementById("openHistory"),
  pageLabel: document.getElementById("pageLabel"),
  status: document.getElementById("status")
};

const ACTION_ICONS = {
  enabled: {
    16: "icons/icon-enabled-16.png",
    32: "icons/icon-enabled-32.png",
    48: "icons/icon-enabled-48.png",
    128: "icons/icon-enabled-128.png"
  },
  disabled: {
    16: "icons/icon-disabled-16.png",
    32: "icons/icon-disabled-32.png",
    48: "icons/icon-disabled-48.png",
    128: "icons/icon-disabled-128.png"
  }
};

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function canUseContentScript(tab) {
  return Boolean(tab?.id && /^(https?:|file:)/i.test(tab.url || ""));
}

function isMissingReceiver(error) {
  const message = String(error?.message || "");
  return message.includes("Receiving end does not exist") || message.includes("Could not establish connection");
}

async function injectContentScript(tab) {
  if (!canUseContentScript(tab)) {
    throw new Error("\u5f53\u524d\u9875\u9762\u4e0d\u652f\u6301\u6279\u6ce8\uff0c\u8bf7\u6253\u5f00\u666e\u901a\u7f51\u9875\u540e\u518d\u8bd5");
  }

  await chrome.scripting.insertCSS({
    target: { tabId: tab.id },
    files: ["content.css"]
  });
  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    files: ["content.js"]
  });
}

async function sendToActiveTab(message) {
  const tab = await getActiveTab();
  if (!tab?.id) {
    throw new Error("\u672a\u627e\u5230\u5f53\u524d\u6807\u7b7e\u9875");
  }

  try {
    return await chrome.tabs.sendMessage(tab.id, message);
  } catch (error) {
    if (!isMissingReceiver(error)) {
      throw error;
    }

    await injectContentScript(tab);
    return chrome.tabs.sendMessage(tab.id, message);
  }
}

function setStatus(text) {
  ids.status.textContent = text;
}

async function syncActionIcon(enabled, tabId) {
  const iconState = enabled ? "enabled" : "disabled";
  const details = { path: ACTION_ICONS[iconState] };
  const titleDetails = { title: enabled ? "web-editer 已启用" : "web-editer 已关闭" };

  if (tabId) {
    details.tabId = tabId;
    titleDetails.tabId = tabId;
  }

  await chrome.action.setIcon(details);
  await chrome.action.setTitle(titleDetails);
}

async function refreshState() {
  try {
    const tab = await getActiveTab();
    ids.pageLabel.textContent = tab?.url ? new URL(tab.url).hostname : "\u5f53\u524d\u9875\u9762";
    const state = await sendToActiveTab({ type: "WEB_EDITER_GET_STATE" });
    ids.modeToggle.checked = Boolean(state.enabled);
    ids.annotationCount.textContent = String(state.annotationCount || 0);
    ids.historyCount.textContent = String(state.historyCount || 0);
    await syncActionIcon(Boolean(state.enabled), tab?.id);
    setStatus(state.canAnnotate ? "\u9009\u4e2d\u6587\u672c\u540e\u76f4\u63a5\u663e\u793a\u64cd\u4f5c\u83dc\u5355" : "\u8be5\u9875\u9762\u4e0d\u652f\u6301\u5185\u5bb9\u811a\u672c");
  } catch (error) {
    setStatus(error?.message || "\u65e0\u6cd5\u8fde\u63a5\u5f53\u524d\u9875\u9762");
  }
}

ids.modeToggle.addEventListener("change", async () => {
  try {
    const enabled = ids.modeToggle.checked;
    await sendToActiveTab({ type: "WEB_EDITER_SET_ENABLED", enabled });
    const tab = await getActiveTab();
    await syncActionIcon(enabled, tab?.id);
    setStatus(enabled ? "\u9009\u533a\u6279\u6ce8\u83dc\u5355\u5df2\u542f\u7528" : "\u9009\u533a\u6279\u6ce8\u83dc\u5355\u5df2\u5173\u95ed");
    await refreshState();
  } catch (error) {
    setStatus(error?.message || "\u5207\u6362\u5931\u8d25");
  }
});

ids.openHistory.addEventListener("click", async () => {
  try {
    await sendToActiveTab({ type: "WEB_EDITER_SHOW_HISTORY" });
    window.close();
  } catch (error) {
    setStatus(error?.message || "\u6253\u5f00\u5386\u53f2\u5931\u8d25");
  }
});

ids.clearPage.addEventListener("click", async () => {
  if (!confirm("\u6e05\u7a7a\u5f53\u524d\u9875\u9762\u7684\u6240\u6709\u6279\u6ce8\uff1f")) {
    return;
  }

  try {
    await sendToActiveTab({ type: "WEB_EDITER_CLEAR_PAGE" });
    setStatus("\u5f53\u524d\u9875\u9762\u6279\u6ce8\u5df2\u6e05\u7a7a");
    await refreshState();
  } catch (error) {
    setStatus(error?.message || "\u6e05\u7a7a\u5931\u8d25");
  }
});

refreshState();
