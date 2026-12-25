import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { JSDOM } from "jsdom";

const script = readFileSync(new URL("../../build/PelicanDownSafariProbe/Pelican Down Safari Probe/Pelican Down Safari Probe Extension/Resources/safari-capture.js", import.meta.url), "utf8");
const context = vm.createContext({ URL });
vm.runInContext(script, context);
const policy = context.pelicanDownSafariCapture;
const app = { capture: true, exts: "zip mp4 r0*", skip: "*.excluded.example", addrs: "*blocked*", prevent: "Alt", force: "Ctrl" };
const preferences = { captureLinks: true, paused: false };
const click = { isTrusted: true, cancelable: true, button: 0 };

test("capture requires explicit opt-in and respects pause, private mode and the app switch", () => {
  for (const flags of [{}, { ...preferences, paused: true }, { ...preferences, private: true }]) {
    assert.equal(policy.allowed("https://example.com/file.zip", "", false, app, flags), false);
  }
  assert.equal(policy.allowed("https://example.com/file.zip", "", false, { ...app, capture: false }, preferences), false);
  assert.equal(policy.allowed("https://example.com/file.zip", "", false, app, preferences), true);
});

test("uses configured filename extensions, wildcards, site exclusions and URL exclusions", () => {
  assert.equal(policy.allowed("https://example.com/download", "archive.zip", false, app, preferences), true);
  assert.equal(policy.allowed("https://example.com/archive.r01", "", false, app, preferences), true);
  assert.equal(policy.allowed("https://example.com/archive%2Ezip", "", false, app, preferences), true);
  for (const url of ["https://example.com/page", "https://example.com/file.pdf", "https://excluded.example/file.zip",
    "https://sub.excluded.example/file.zip", "https://example.com/blocked.zip", "blob:https://example.com/file.zip",
    "ftp://example.com/file.zip", "javascript:alert(1)"]) {
    assert.equal(policy.allowed(url, "", false, app, preferences), false, url);
  }
});

test("force can override file filters but cannot override pause or unsupported URL schemes", () => {
  assert.equal(policy.allowed("https://excluded.example/download", "", true, app, preferences), true);
  assert.equal(policy.allowed("https://example.com/download", "", true, app, { ...preferences, paused: true }), false);
  assert.equal(policy.allowed("blob:https://example.com/file.zip", "", true, app, preferences), false);
});

test("preserves modified, synthetic and already-handled clicks", t => {
  const dom = new JSDOM('<a href="https://example.com/file.zip">File</a>');
  t.after(() => dom.window.close());
  const anchor = dom.window.document.querySelector("a");
  for (const event of [{ isTrusted: false }, { cancelable: false }, { defaultPrevented: true }, { button: 1 },
    { metaKey: true }, { altKey: true }, { shiftKey: true }, { altKey: true, ctrlKey: true }]) {
    assert.equal(policy.choose(anchor, { ...click, ...event }, app, preferences), null);
  }
  anchor.href = "https://example.com/download";
  assert.equal(policy.choose(anchor, { ...click, ctrlKey: true }, app, preferences).force, true);
});

test("leaves form links and inline JavaScript download handlers to Safari", t => {
  const dom = new JSDOM('<form><a href="https://example.com/form.zip">Form</a></form><a onclick="return false" href="https://example.com/script.zip">Script</a>');
  t.after(() => dom.window.close());
  for (const anchor of dom.window.document.links) assert.equal(policy.choose(anchor, click, app, preferences), null);
});
