// Observe media without blocking or changing the browser's requests.
const safariMedia = (() => {
  const memory = new Map();
  const closed = new Set();
  const pending = new Set();
  let writes = Promise.resolve();
  const key = tab => `pelican-down:media:${tab}`;
  const http = value => {
    try { return ["http:", "https:"].includes(new URL(value).protocol); } catch { return false; }
  };

  async function load(tab) {
    if (memory.has(tab)) return memory.get(tab);
    let stored;
    try { stored = await browser.storage?.session?.get(key(tab)); } catch { /* Use memory if session storage is unavailable. */ }
    const state = stored?.[key(tab)] || { generation: 0, rows: [], frames: {}, page: "" };
    memory.set(tab, state);
    return state;
  }

  function change(tab, update) {
    if (!Number.isInteger(tab) || tab < 0 || closed.has(tab)) return Promise.resolve();
    const work = writes.then(async () => {
      if (closed.has(tab)) return;
      const state = await load(tab);
      const next = update(state);
      if (!next) return;
      memory.set(tab, next);
      try { await browser.storage?.session?.set({ [key(tab)]: next }); } catch { /* Keep the in-memory list usable. */ }
      await Promise.allSettled([
        browser.tabs.sendMessage(tab, { type: "pelican-down:media-changed" }),
        browser.runtime.sendMessage({ type: "pelican-down:media-changed", tab })
      ]);
    });
    writes = work.catch(() => {});
    return writes;
  }

  async function list(tab) {
    await writes;
    if (!Number.isInteger(tab) || tab < 0 || closed.has(tab)) return [];
    const state = await load(tab);
    const items = new Map();
    // Network sizes and DOM heights complement each other for the same URL.
    for (const original of state.rows) {
      const row = { ...original, referer: original.referer || state.frames?.[original.frame] || "" };
      const prior = items.get(row.url);
      items.set(row.url, prior ? {
        ...prior, ...row, h: row.h || prior.h, size: row.size || prior.size,
        referer: row.referer || prior.referer
      } : row);
    }
    return [...items.values()].slice(-20);
  }

  function publish(message, sender) {
    const tab = sender?.tab?.id;
    const frame = sender?.frameId ?? 0;
    if (!http(sender?.url)) return Promise.resolve();
    const rows = (Array.isArray(message.items) ? message.items : []).filter(item => http(item?.url))
      .slice(0, 20).map(item => ({
        url: item.url, kind: String(item.kind || "VIDEO").slice(0, 16),
        h: Math.max(0, Number(item.h) || 0), size: Math.max(0, Number(item.size) || 0),
        frame, referer: sender.url, source: "dom", at: Date.now()
      }));
    return change(tab, state => ({ ...state,
      frames: Object.fromEntries(Object.entries({ ...state.frames, [frame]: sender.url }).slice(-100)),
      rows: [...state.rows.filter(row => row.source !== "dom" || row.frame !== frame), ...rows].slice(-100)
    }));
  }

  const header = (details, name) => (details.responseHeaders || [])
    .find(item => item.name.toLowerCase() === name)?.value || "";

  function mediaKind(type, url) {
    const mime = type.split(";")[0].trim();
    const known = { "audio/mpeg": "MP3", "audio/mp4": "M4A", "video/mp4": "MP4",
      "video/quicktime": "MOV", "video/x-matroska": "MKV" };
    const extension = new URL(url).pathname.split(".").pop().toLowerCase();
    return known[mime] || (/^(mp4|webm|mkv|mov|mp3|m4a|ogg|flv)$/.test(extension)
      ? extension.toUpperCase() : mime.split("/")[1]?.replace(/^x-/, "").toUpperCase() || "VIDEO");
  }

  async function variants(url) {
    const response = await fetch(url, { credentials: "include", signal: AbortSignal.timeout(6000) });
    if (!response.ok) return [];
    const text = await response.text();
    if (text.length > 2_000_000 || !text.trimStart().startsWith("#EXTM3U")) return [];
    const lines = text.split(/\r?\n/).map(line => line.trim());
    const separateAudio = lines.some(line => /^#EXT-X-MEDIA:.*TYPE=AUDIO.*URI=/.test(line));
    const result = [];
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (!line.startsWith("#EXT-X-STREAM-INF:")) continue;
      const next = lines.slice(index + 1).find(value => value && !value.startsWith("#"));
      if (!next) continue;
      const target = new URL(next, response.url || url).href;
      if (!http(target)) continue;
      const h = Number(/RESOLUTION=\d+x(\d+)/.exec(line)?.[1]) || 0;
      result.push({ url: target, kind: "TS", h, size: 0, only: separateAudio && /AUDIO=/.test(line) });
    }
    return result.sort((a, b) => b.h - a.h).filter((row, index, rows) =>
      rows.findIndex(other => other.h === row.h) === index);
  }

  async function received(details) {
    if (details.tabId < 0 || !http(details.url)) return;
    const type = header(details, "content-type").toLowerCase();
    if (details.type === "main_frame") {
      if (/html/.test(type) && !/^attachment/i.test(header(details, "content-disposition"))) {
        await change(details.tabId, state => ({ generation: state.generation + 1, rows: [], frames: {}, page: details.url }));
      }
      return;
    }
    if (details.statusCode >= 300) return;
    const playlist = /mpegurl/.test(type) || /\.m3u8$/i.test(new URL(details.url).pathname);
    const size = Number(header(details, "content-range").split("/")[1] || header(details, "content-length")) || 0;
    const direct = /^(video|audio)\//.test(type) && !/mp2t|iso\.segment/.test(type) &&
      !/\.(ts|m4s)$/i.test(new URL(details.url).pathname) && size > 200000 &&
      !/\/videoplayback\?/.test(details.url);
    if (!playlist && !direct) return;
    await writes;
    if (closed.has(details.tabId)) return;
    const state = await load(details.tabId);
    const generation = state.generation;
    const request = `${details.tabId}|${generation}|${details.url}`;
    if (pending.has(request) || state.rows.some(row => row.source === "network" &&
        (row.url === details.url || row.from === details.url))) return;
    pending.add(request);
    try {
      let rows;
      if (playlist) {
        try { rows = await variants(details.url); } catch { rows = []; }
        if (!rows.length) rows = [{ url: details.url, kind: "TS", h: 0, size: 0 }];
      } else {
        rows = [{ url: details.url, kind: mediaKind(type, details.url), h: 0, size }];
      }
      await change(details.tabId, current => {
        if (current.generation !== generation) return null;
        const referer = current.frames?.[details.frameId] || "";
        const added = rows.map(row => ({ ...row, from: playlist ? details.url : "", frame: details.frameId,
          referer, source: "network", at: Date.now() }));
        return { ...current, rows: [...current.rows.filter(row => !added.some(item =>
          item.url === row.url && row.source === "network")), ...added].slice(-100) };
      });
    } finally {
      pending.delete(request);
    }
  }

  // Safari 18+ can wake a Manifest V3 background worker for webRequest events.
  if (browser.webRequest?.onHeadersReceived) {
    const listener = details => { received(details).catch(() => {}); };
    const filter = { urls: ["http://*/*", "https://*/*"], types: ["main_frame", "media", "xmlhttprequest", "other"] };
    try {
      browser.webRequest.onHeadersReceived.addListener(listener, filter, ["responseHeaders"]);
    } catch {
      try { browser.webRequest.onHeadersReceived.addListener(listener, filter); } catch { /* DOM discovery still works. */ }
    }
  }
  browser.tabs.onUpdated.addListener((tab, changes) => {
    if (!changes.url) return;
    const page = changes.url.split("#")[0];
    change(tab, state => {
      if (state.page.split("#")[0] === page) return null;
      return { generation: state.generation + 1, page, frames: {},
        rows: state.rows.filter(row => row.at > Date.now() - 3000) };
    });
  });
  browser.tabs.onRemoved.addListener(tab => {
    closed.add(tab);
    const work = writes.then(async () => {
      memory.delete(tab);
      await browser.storage?.session?.remove(key(tab));
    });
    writes = work.catch(() => {});
  });
  return { list, publish };
})();
