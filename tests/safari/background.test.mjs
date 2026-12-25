import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const script = readFileSync(new URL("../../build/PelicanDownSafariProbe/Pelican Down Safari Probe/Pelican Down Safari Probe Extension/Resources/safari-background.js", import.meta.url), "utf8");
const mediaScript = readFileSync(new URL("../../build/PelicanDownSafariProbe/Pelican Down Safari Probe/Pelican Down Safari Probe Extension/Resources/safari-media.js", import.meta.url), "utf8");
const captureScript = readFileSync(new URL("../../build/PelicanDownSafariProbe/Pelican Down Safari Probe/Pelican Down Safari Probe Extension/Resources/safari-capture.js", import.meta.url), "utf8");

function background() {
  const callbacks = {};
  const native = [];
  const tabMessages = [];
  const menus = [];
  const updates = [];
  const cookieQueries = [];
  const injections = [];
  const stored = {};
  let stores = [{ id: "0", tabIds: [7] }];
  let ready = { ok: true, authorized: true, app: { menu: true } };
  let links = ["https://example.com/one", "https://example.com/two"];
  const event = name => ({ addListener(fn) { callbacks[name] = fn; } });
  const browser = {
    storage: { local: {
      async get() { return { ...stored }; },
      async set(value) { Object.assign(stored, value); }
    } },
    scripting: { async executeScript(options) { injections.push(options); } },
    cookies: {
      async getAllCookieStores() { return stores; },
      async getAll(query) {
        cookieQueries.push(query);
        return [{ name: "session", value: "test-value" }];
      }
    },
    runtime: {
      onInstalled: event("installed"),
      onStartup: event("startup"),
      onMessage: event("message"),
      async sendMessage() {},
      async sendNativeMessage(id, message) {
        native.push(message);
        return ["wake", "ping"].includes(message.command) ? ready : { ok: true };
      }
    },
    contextMenus: {
      onClicked: event("click"),
      async removeAll() {},
      create(menu) { menus.push(menu); },
      async update(id, change) { updates.push(change); }
    },
    tabs: {
      onActivated: event("activated"),
      onUpdated: event("updated"),
      onRemoved: event("removed"),
      async query() { return [{ id: 7 }, { id: 8, discarded: true }]; },
      async get(id) { return { id }; },
      async sendMessage(id, message, options) {
        tabMessages.push({ id, message, options });
        return links;
      }
    }
  };
  const context = vm.createContext({ browser, URL, navigator: { userAgent: "Safari test" }, console: { error() {} } });
  context.importScripts = (...files) => { for (const file of files) vm.runInContext(file === "safari-capture.js" ? captureScript : mediaScript, context); };
  vm.runInContext(script, context);
  const click = info => callbacks.click({ menuItemId: "pelican-down", pageUrl: "https://example.com/page", ...info }, { id: 7 });
  return { callbacks, native, tabMessages, menus, updates, cookieQueries, injections, stored, click,
    setStores(value) { stores = value; },
    setReady(value) { ready = value; }, setLinks(value) { links = value; } };
}

test("one Chrome-style menu covers pages, frames, links, media and selections", async () => {
  const b = background();
  await b.callbacks.installed();
  assert.equal(b.menus.length, 1);
  assert.equal(b.menus[0].title, "Download with Pelican Down");
  assert.deepEqual(Array.from(b.menus[0].contexts), ["page", "frame", "link", "image", "video", "audio", "selection"]);
  assert.equal(b.injections.length, 1);
  assert.equal(b.injections[0].target.tabId, 7);
  assert.equal(b.injections[0].target.allFrames, true);
});

test("image downloads prefer the source over a wrapping hyperlink and retain frame referer", async () => {
  const b = background();
  await b.click({ srcUrl: "https://cdn.example.com/image.png", linkUrl: "https://example.com/article", frameUrl: "https://example.com/frame" });
  assert.equal(b.native[0].command, "wake");
  assert.equal(b.native[1].url, "https://cdn.example.com/image.png");
  assert.equal(b.native[1].referer, "https://example.com/frame");
  assert.equal(b.cookieQueries[0].url, "https://cdn.example.com/image.png");
  assert.equal(b.native[1].cookies, "session=test-value");
  assert.equal(b.tabMessages.length, 0);
});

test("selected page links are gathered from the clicked frame", async () => {
  const b = background();
  await b.click({ selectionText: "One Two", frameId: 3 });
  assert.equal(b.tabMessages[0].message.type, "pelican-down:get-links");
  assert.equal(b.tabMessages[0].message.selection, true);
  assert.equal(b.tabMessages[0].options.frameId, 3);
  assert.deepEqual(Array.from(b.native[1].links), ["https://example.com/one", "https://example.com/two"]);
  assert.equal(b.native[1].url, "");
  assert.equal(b.cookieQueries.length, 0, "bulk requests must not mix cookies from different sites");
});

test("empty page links show a notice and do not wake the app", async () => {
  const b = background();
  b.setLinks([]);
  await b.click({});
  assert.equal(b.native.length, 0);
  assert.equal(b.tabMessages.at(-1).message.type, "pelican-down:notice");
  assert.match(b.tabMessages.at(-1).message.text, /No links found/);
});

test("unauthorized native connection prevents submission and shows the reason", async () => {
  const b = background();
  b.setReady({ ok: true, authorized: false, error: "Token required" });
  await b.click({ linkUrl: "https://example.com/file.zip" });
  assert.equal(b.native.length, 1);
  assert.match(b.tabMessages[0].message.text, /Token required/);
});

test("refreshed settings apply the app's context-menu preference", async () => {
  const b = background();
  b.setReady({ ok: true, authorized: true, app: { menu: false } });
  const response = await b.callbacks.message({ type: "pelican-down:settings" });
  assert.equal(response.app.menu, false);
  assert.equal(b.updates.at(-1).visible, false);
});

test("bulk requests respect the 2000-link cap", async () => {
  const b = background();
  await b.callbacks.message({ type: "pelican-down:add-all", links: Array(2001).fill("https://example.com/file") });
  assert.equal(b.native[1].links.length, 2000);
});

test("capture stays off by default and preference changes are broadcast to pages", async () => {
  const b = background();
  assert.equal((await b.callbacks.message({ type: "pelican-down:get-capture-preferences" })).captureLinks, false);
  await b.callbacks.message({ type: "pelican-down:set-capture-preferences", preferences: { captureLinks: true, paused: true } });
  assert.equal(b.stored.captureLinks, true);
  assert.equal(b.stored.paused, true);
  assert.equal(b.tabMessages[0].message.type, "pelican-down:capture-preferences");
});

test("capture rejects paused and private requests before waking the app", async () => {
  const b = background();
  b.stored.captureLinks = true;
  b.stored.paused = true;
  const message = { type: "pelican-down:capture-link", url: "https://example.com/file.zip" };
  assert.equal((await b.callbacks.message(message, { tab: { id: 7 } })).ok, false);
  b.stored.paused = false;
  assert.equal((await b.callbacks.message(message, { tab: { id: 7, incognito: true } })).ok, false);
  assert.equal(b.native.length, 0);
});

test("expired link capture does not start the app or submit a download", async () => {
  const b = background();
  b.stored.captureLinks = true;
  const response = await b.callbacks.message({ type: "pelican-down:capture-link", url: "https://example.com/file.zip", deadline: 0 },
    { tab: { id: 7 }, url: "https://example.com/page" });
  assert.equal(response.ok, false);
  assert.equal(b.native.length, 0);
});

test("capture rechecks current app exclusions before sending a URL", async () => {
  const b = background();
  b.stored.captureLinks = true;
  b.setReady({ ok: true, authorized: true, app: { capture: true, exts: "zip", skip: "example.com" } });
  const sender = { tab: { id: 7 }, url: "https://example.com/page" };
  const message = { type: "pelican-down:capture-link", url: "https://example.com/file.zip" };
  assert.equal((await b.callbacks.message(message, sender)).ok, false);
  assert.equal(b.native.filter(message => message.command === "add").length, 0);
  assert.equal((await b.callbacks.message({ ...message, force: true }, sender)).ok, true);
  assert.equal(b.native.at(-1).referer, sender.url);
});

test("content scripts cannot change the user's capture preferences", async () => {
  const b = background();
  assert.equal(b.callbacks.message({ type: "pelican-down:set-capture-preferences", preferences: { captureLinks: true } },
    { tab: { id: 7 } }), undefined);
  assert.equal(b.stored.captureLinks, undefined);
});

test("manual downloads use the cookie store assigned to the source tab", async () => {
  const b = background();
  b.setStores([{ id: "regular", tabIds: [1] }, { id: "private-test-store", tabIds: [7] }]);
  await b.callbacks.message({ type: "pelican-down:add", url: "https://example.com/file.zip" }, { tab: { id: 7, incognito: true } });
  assert.equal(b.cookieQueries[0].storeId, "private-test-store");
});

test("private downloads never fall back to cookies from a default or unidentified store", async () => {
  for (const stores of [[], [{ id: "0", tabIds: [7] }]]) {
    const b = background();
    b.setStores(stores);
    await b.callbacks.message({ type: "pelican-down:add", url: "https://example.com/file.zip" }, { tab: { id: 7, incognito: true } });
    assert.equal(b.cookieQueries.length, 0);
    assert.equal(b.native.at(-1).command, "add");
    assert.equal(b.native.at(-1).cookies, undefined);
  }
});
