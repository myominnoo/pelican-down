import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { setImmediate } from "node:timers/promises";

const script = readFileSync(new URL("../../build/PelicanDownSafariProbe/Pelican Down Safari Probe/Pelican Down Safari Probe Extension/Resources/safari-media.js", import.meta.url), "utf8");

function tracker({ storage = {}, fetchResponse, session = true } = {}) {
  const callbacks = {};
  const requests = [];
  const notifications = [];
  const event = name => ({ addListener(fn) { callbacks[name] = fn; } });
  const browser = {
    storage: session ? { session: {
      async get(key) { return structuredClone({ [key]: storage[key] }); },
      async set(value) { Object.assign(storage, structuredClone(value)); },
      async remove(key) { delete storage[key]; }
    } } : {},
    runtime: { async sendMessage(message) { notifications.push(message); } },
    tabs: { onUpdated: event("updated"), onRemoved: event("removed"), async sendMessage() {} },
    webRequest: { onHeadersReceived: event("headers") }
  };
  const context = vm.createContext({ browser, URL, AbortSignal, console,
    fetch: async (url, options) => {
      requests.push({ url, options });
      return fetchResponse ? fetchResponse(url) : { ok: true, url, async text() { return "#EXTM3U\n#EXTINF:4\npart.ts"; } };
    } });
  vm.runInContext(script, context);
  const media = vm.runInContext("safariMedia", context);
  const emit = details => callbacks.headers({ tabId: 7, frameId: 0, statusCode: 200,
    type: "media", url: "https://cdn.example.com/movie.mp4",
    responseHeaders: [{ name: "Content-Type", value: "video/mp4" }, { name: "Content-Length", value: "5000000" }], ...details });
  async function headers(details) { emit(details); await setImmediate(); }
  return { media, callbacks, emit, headers, requests, notifications, storage };
}

test("detects network media with total Content-Range size and no native app request", async () => {
  const t = tracker();
  await t.headers({ responseHeaders: [
    { name: "Content-Type", value: "video/mp4" },
    { name: "Content-Range", value: "bytes 0-999/9000000" },
    { name: "Content-Length", value: "1000" }
  ] });
  const [row] = await t.media.list(7);
  assert.equal(row.kind, "MP4");
  assert.equal(row.size, 9000000);
  assert.equal(t.requests.length, 0);
  assert.equal(t.notifications[0].tab, 7);
});

test("excludes stream pieces, tiny decorative assets and YouTube fragments", async () => {
  const t = tracker();
  for (const url of ["https://cdn.example.com/part.ts?x=1", "https://cdn.example.com/part.m4s", "https://cdn.example.com/videoplayback?id=1"]) await t.headers({ url });
  await t.headers({ responseHeaders: [{ name: "Content-Type", value: "audio/mpeg" }, { name: "Content-Length", value: "1000" }] });
  await t.headers({ statusCode: 403 });
  await t.headers({ tabId: -1 });
  assert.equal((await t.media.list(7)).length, 0);
});

test("expands HLS master playlists into sorted quality choices with relative URLs", async () => {
  const t = tracker({ fetchResponse: async url => ({ ok: true, url, async text() {
    return '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="audio.m3u8"\n#EXT-X-STREAM-INF:RESOLUTION=640x360,AUDIO="a"\nlow/list.m3u8\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080,AUDIO="a"\nhigh/list.m3u8';
  } }) });
  await t.headers({ url: "https://cdn.example.com/hls/master.m3u8?token=test", responseHeaders: [] });
  const rows = await t.media.list(7);
  assert.deepEqual(Array.from(rows, row => row.h), [1080, 360]);
  assert.equal(rows[0].url, "https://cdn.example.com/hls/high/list.m3u8");
  assert.equal(rows[0].only, true);
  assert.equal(t.requests[0].options.credentials, "include");
  await t.headers({ url: "https://cdn.example.com/hls/master.m3u8?token=test", responseHeaders: [] });
  assert.equal(t.requests.length, 1, "do not refetch a previously expanded master playlist");
});

test("a media playlist or failed fetch remains a downloadable playlist", async () => {
  const t = tracker({ fetchResponse: async () => { throw new Error("Unavailable"); } });
  await t.headers({ url: "https://cdn.example.com/live.m3u8", responseHeaders: [] });
  const [row] = await t.media.list(7);
  assert.equal(row.url, "https://cdn.example.com/live.m3u8");
  assert.equal(row.kind, "TS");
});

test("combines DOM and network media from embedded frames without duplicate URLs", async () => {
  const t = tracker();
  await t.headers({ frameId: 3 });
  await t.media.publish({ items: [{ url: "https://cdn.example.com/movie.mp4", kind: "MP4", h: 720 }] },
    { tab: { id: 7 }, frameId: 3, url: "https://player.example.com/embed" });
  await t.media.publish({ items: [{ url: "https://cdn.example.com/audio.mp3", kind: "MP3" }] },
    { tab: { id: 7 }, frameId: 4, url: "https://player.example.com/audio" });
  const rows = await t.media.list(7);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].h, 720);
  assert.equal(rows[0].size, 5000000);
  assert.equal(rows[0].referer, "https://player.example.com/embed");
  await t.media.publish({ items: [] }, { tab: { id: 7 }, frameId: 4, url: "https://player.example.com/audio" });
  assert.equal((await t.media.list(7)).length, 1);
});

test("session cache survives worker restart; older Safari can use memory only", async () => {
  const t = tracker();
  await t.headers({});
  const restarted = tracker({ storage: t.storage });
  assert.equal((await restarted.media.list(7)).length, 1);
  const fallback = tracker({ session: false });
  await fallback.headers({});
  assert.equal((await fallback.media.list(7)).length, 1);
});

test("blob-only embedded players supply the correct referring page to detected streams", async () => {
  const t = tracker();
  await t.headers({ frameId: 3 });
  await t.media.publish({ items: [] }, { tab: { id: 7 }, frameId: 3, url: "https://player.example.com/embed" });
  assert.equal((await t.media.list(7))[0].referer, "https://player.example.com/embed");
});

test("HTML navigation clears media while downloading a file preserves the list", async () => {
  const t = tracker();
  await t.headers({});
  await t.headers({ type: "main_frame", responseHeaders: [{ name: "Content-Type", value: "application/zip" }] });
  assert.equal((await t.media.list(7)).length, 1);
  await t.headers({ type: "main_frame", url: "https://example.com/new", responseHeaders: [{ name: "Content-Type", value: "text/html" }] });
  assert.equal((await t.media.list(7)).length, 0);
});

test("late playlist results cannot repopulate a new page or a closed tab", async () => {
  let resolve;
  const t = tracker({ fetchResponse: () => new Promise(done => { resolve = done; }) });
  t.emit({ url: "https://cdn.example.com/live.m3u8", responseHeaders: [] });
  await setImmediate();
  await t.headers({ type: "main_frame", url: "https://example.com/new", responseHeaders: [{ name: "Content-Type", value: "text/html" }] });
  resolve({ ok: false });
  await setImmediate();
  assert.equal((await t.media.list(7)).length, 0);
  await t.headers({});
  t.callbacks.removed(7);
  await setImmediate();
  assert.equal((await t.media.list(7)).length, 0);
  assert.equal(t.storage["pelican-down:media:7"], undefined);
});

test("deduplicates network observations and caps popup choices at twenty", async () => {
  const t = tracker();
  for (let i = 0; i < 25; i++) await t.headers({ url: `https://cdn.example.com/${i}.mp4` });
  await t.headers({ url: "https://cdn.example.com/24.mp4" });
  const rows = await t.media.list(7);
  assert.equal(rows.length, 20);
  assert.equal(rows[0].url, "https://cdn.example.com/5.mp4");
});
