importScripts("safari-capture.js", "safari-media.js");

const NATIVE_APP_ID = "io.github.myominnoo.pelican-down.safari";
const MENU_ID = "pelican-down";
let waking = null;

async function sendNative(payload) {
  try {
    return await browser.runtime.sendNativeMessage(NATIVE_APP_ID, payload);
  } catch (error) {
    return { ok: false, error: String(error) };
  }
}

function wake() {
  if (!waking) waking = sendNative({ command: "wake" }).finally(() => { waking = null; });
  return waking;
}

async function withPelicanDown(payload, connection, tab, deadline = Infinity) {
  const ready = connection || await wake();
  if (!ready || !ready.ok || !ready.authorized) {
    return {
      ok: false,
      error: (ready && ready.error) || "Pelican Down is not available or authorized."
    };
  }
  if (payload.command === "add" && /^https?:/i.test(payload.url || "")) {
    try {
      let query = { url: payload.url };
      if (tab && browser.cookies.getAllCookieStores) {
        const stores = await browser.cookies.getAllCookieStores();
        const store = stores.find(store => store.tabIds?.includes(tab.id));
        if (tab.incognito && (!store || store.id === "0")) query = null;
        else if (store) query.storeId = store.id;
      } else if (tab?.incognito) query = null;
      if (query) {
        const cookies = await browser.cookies.getAll(query);
        payload = { ...payload, cookies: cookies.map(cookie => `${cookie.name}=${cookie.value}`).join("; ") };
      }
    } catch {
      // Public links still work when Safari cannot expose this site's cookies.
    }
  }
  if (Date.now() >= deadline) return { ok: false, error: "Link capture timed out before submission." };
  return sendNative(payload);
}

async function applyMenuSettings(response) {
  await browser.contextMenus.update(MENU_ID, {
    visible: !response?.app || !!response.app.menu
  }).catch(() => {});
}

async function updateMenu() {
  await applyMenuSettings(await sendNative({ command: "ping" }));
}

async function capturePreferences() {
  const stored = await browser.storage.local.get(["captureLinks", "paused"]);
  return { captureLinks: stored.captureLinks === true, paused: stored.paused === true };
}

async function saveCapturePreferences(preferences) {
  const update = {};
  for (const name of ["captureLinks", "paused"]) {
    if (typeof preferences?.[name] === "boolean") update[name] = preferences[name];
  }
  await browser.storage.local.set(update);
  const result = await capturePreferences();
  const tabs = await browser.tabs.query({ url: ["http://*/*", "https://*/*"] });
  await Promise.allSettled(tabs.map(tab => browser.tabs.sendMessage(tab.id, {
    type: "pelican-down:capture-preferences", preferences: result
  })));
  return result;
}

async function captureLink(message, sender) {
  if (!sender?.tab || sender.tab.incognito) return { ok: false, error: "Keep private downloads in Safari." };
  const initial = await capturePreferences();
  if (!initial.captureLinks || initial.paused) return { ok: false, error: "Link capture is paused or disabled." };
  const deadline = Math.min(Number.isFinite(message.deadline) ? message.deadline : Infinity, Date.now() + 15000);
  if (Date.now() >= deadline) return { ok: false, error: "Link capture has expired." };
  const ready = await wake();
  const preferences = await capturePreferences();
  if (!ready?.ok || !ready.authorized) return { ok: false, error: ready?.error || "Pelican Down is not available." };
  if (!globalThis.pelicanDownSafariCapture.allowed(message.url, message.filename, message.force === true, ready.app, preferences)) {
    return { ok: false, error: "Link capture is paused, disabled, or excluded by your settings." };
  }
  return withPelicanDown({ command: "add", url: message.url, filename: message.filename || "",
    referer: sender.url || "", ua: message.ua || "" }, ready, sender.tab, deadline);
}

async function sourceTab(message, sender) {
  if (sender?.tab) return sender.tab;
  if (Number.isInteger(message.tab)) return browser.tabs.get(message.tab).catch(() => undefined);
  return undefined;
}

async function injectOpenTabs() {
  const tabs = await browser.tabs.query({ url: ["http://*/*", "https://*/*"] });
  await Promise.allSettled(tabs.filter(tab => !tab.discarded).map(tab =>
    browser.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ["safari-capture.js", "safari-content.js"] })));
}

browser.runtime.onInstalled.addListener(async () => {
  try {
    await browser.contextMenus.removeAll();
    browser.contextMenus.create({
      id: MENU_ID,
      title: "Download with Pelican Down",
      contexts: ["page", "frame", "link", "image", "video", "audio", "selection"],
      documentUrlPatterns: ["http://*/*", "https://*/*"]
    });
    await updateMenu();
    await injectOpenTabs();
  } catch (error) {
    console.error("Pelican Down Safari: failed to create context-menu items.", error);
  }
});
browser.tabs.onActivated.addListener(updateMenu);
browser.runtime.onStartup.addListener(() => { injectOpenTabs().catch(() => {}); });

browser.runtime.onMessage.addListener((message, sender) => {
  if (!message || typeof message.type !== "string") {
    return undefined;
  }
  if (message.type === "pelican-down:get-capture-preferences") return capturePreferences();
  if (message.type === "pelican-down:set-capture-preferences" && !sender?.tab) return saveCapturePreferences(message.preferences);
  if (message.type === "pelican-down:capture-link") return captureLink(message, sender);
  if (message.type === "pelican-down:publish-media") {
    return safariMedia.publish(message, sender).then(() => true);
  }
  if (message.type === "pelican-down:media") {
    return safariMedia.list(sender?.tab?.id ?? message.tab);
  }

  if (message.type === "pelican-down:video") {
    return sendNative({ command: "video", url: message.url });
  }
  if (message.type === "pelican-down:add") {
    return sourceTab(message, sender).then(tab => withPelicanDown({
      command: "add",
      url: message.url,
      referer: message.referer || "",
      filename: message.filename || "",
      ua: message.ua || ""
    }, null, tab));
  }
  if (message.type === "pelican-down:add-all") {
    return withPelicanDown({
      command: "add",
      url: "",
      links: Array.isArray(message.links) ? message.links.slice(0, 2000) : [],
      referer: message.referer || "",
      ua: message.ua || ""
    });
  }
  if (message.type === "pelican-down:wake") {
    return wake();
  }
  if (message.type === "pelican-down:settings") {
    return sendNative({ command: "ping" }).then(async response => {
      await applyMenuSettings(response);
      const preferences = await capturePreferences();
      const stored = await browser.storage.local.get("captureApp");
      let captureApp = stored.captureApp;
      if (response?.app) {
        captureApp = Object.fromEntries(["capture", "exts", "skip", "addrs", "prevent", "force"].map(name => [name, response.app[name]]));
        await browser.storage.local.set({ captureApp });
      }
      return { ...response, capturePreferences: { ...preferences, private: !!sender?.tab?.incognito }, captureApp };
    });
  }
  return undefined;
});
browser.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== MENU_ID) return;
  const referer = info.frameUrl || info.pageUrl || tab?.url || "";
  const url = [info.srcUrl, info.linkUrl].find(value => /^(https?|ftp):/i.test(value || "")) || "";

  try {
    const links = url ? [] : await browser.tabs.sendMessage(tab.id, {
      type: "pelican-down:get-links",
      selection: !!info.selectionText
    }, { frameId: info.frameId || 0 });
    if (!url && (!Array.isArray(links) || !links.length)) {
      throw new Error("No links found. Select links or right-click a download link.");
    }
    const response = await withPelicanDown({
      command: "add",
      url,
      links: links.slice(0, 2000),
      referer,
      ua: navigator.userAgent || ""
    }, null, tab);
    if (!response || !response.ok) {
      throw new Error(response?.error || "Could not send this download to Pelican Down.");
    }
  } catch (error) {
    console.error("Pelican Down Safari: context-menu submission failed.", error);
    if (tab?.id != null) {
      await browser.tabs.sendMessage(tab.id, {
        type: "pelican-down:notice",
        text: String(error)
      }, { frameId: info.frameId || 0 }).catch(() => {});
    }
  }
});
