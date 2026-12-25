import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";

const directory = new URL("../../build/PelicanDownSafariProbe/Pelican Down Safari Probe/Pelican Down Safari Probe Extension/Resources/", import.meta.url);
const html = readFileSync(new URL("popup.html", directory), "utf8");
const script = readFileSync(new URL("popup.js", directory), "utf8");
const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

async function popup(t, { detected = [], direct = [], missingFrame = false, preferences = { captureLinks: false, paused: false } } = {}) {
  const dom = new JSDOM(html, { runScripts: "outside-only", url: "https://extension.invalid/popup.html" });
  const w = dom.window;
  const messages = [];
  let listener;
  w.matchMedia = () => ({ matches: false });
  w.browser = {
    runtime: {
      onMessage: { addListener(fn) { listener = fn; } },
      async sendNativeMessage() { return { ok: true, running: true, authorized: true, app: {} }; },
      async sendMessage(message) {
        messages.push(message);
        if (message.type === "pelican-down:get-capture-preferences") return preferences;
        if (message.type === "pelican-down:set-capture-preferences") {
          preferences = { ...preferences, ...message.preferences };
          return preferences;
        }
        return message.type === "pelican-down:media" ? detected : { ok: true };
      }
    },
    tabs: {
      async query() { return [{ id: 7, url: "https://example.com/watch" }]; },
      async sendMessage() { if (missingFrame) throw new Error("No content script"); return direct; }
    }
  };
  w.eval(script);
  await settle();
  t.after(() => w.close());
  return { w, messages, setDetected(value) { detected = value; }, notify: message => listener(message) };
}

test("popup merges cached frame media with direct sources and preserves size and height", async t => {
  const p = await popup(t, {
    detected: [{ url: "https://cdn.example.com/movie.mp4", kind: "MP4", size: 5000000 }],
    direct: [{ url: "https://cdn.example.com/movie.mp4", kind: "MP4", h: 720 }]
  });
  const buttons = p.w.document.querySelectorAll("#m button");
  assert.equal(buttons.length, 1);
  assert.match(buttons[0].textContent, /720p/);
  assert.match(buttons[0].textContent, /4.8 MB/);
});

test("popup shows network media when no content script answers and uses frame referer", async t => {
  const p = await popup(t, { missingFrame: true,
    detected: [{ url: "https://cdn.example.com/stream.m3u8", kind: "TS", h: 1080, referer: "https://player.example.com/embed" }] });
  p.w.document.querySelector("#m button").click();
  await settle();
  assert.equal(p.messages.at(-1).type, "pelican-down:add");
  assert.equal(p.messages.at(-1).referer, "https://player.example.com/embed");
});

test("popup updates live and removes stale choices after navigation", async t => {
  const p = await popup(t, { detected: [{ url: "https://cdn.example.com/old.mp4", kind: "MP4" }] });
  assert.equal(p.w.document.querySelectorAll("#m button").length, 1);
  p.setDetected([]);
  assert.equal(p.notify({ type: "pelican-down:media-changed", tab: 7 }), undefined,
    "broadcast listeners must not keep the sender waiting for another cache read");
  await settle();
  assert.equal(p.w.document.querySelectorAll("#m button").length, 0);
  assert.ok(p.w.document.querySelector("#m .none"));
});

test("popup exposes opt-in link capture and a working pause switch", async t => {
  const p = await popup(t);
  const capture = p.w.document.getElementById("capture-links");
  const pause = p.w.document.getElementById("p");
  assert.equal(capture.checked, false);
  assert.equal(pause.disabled, true);
  capture.checked = true;
  capture.dispatchEvent(new p.w.Event("change"));
  await settle();
  assert.equal(pause.disabled, false);
  assert.equal(p.messages.at(-1).preferences.captureLinks, true);
  pause.checked = true;
  pause.dispatchEvent(new p.w.Event("change"));
  await settle();
  assert.equal(p.messages.at(-1).preferences.paused, true);
  assert.equal(p.w.document.getElementById("ph").hidden, false);
});
