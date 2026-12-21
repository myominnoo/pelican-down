// Firefox MV3 background capture engine for Pelican Down.
import {
  api,
  detectRival,
  fetchVideoVersions,
  hasHostPermission,
  ping,
  postAdd,
  sendDownload,
  wake,
} from "./bridge-client.js";
import { getLastError, installGlobalErrorHandlers, logEvent, sanitizeUrl } from "./logger.js";

installGlobalErrorHandlers("capture");

const OFF = "Pelican Down did not start. Start Pelican Down. Then try again.";
const MAX_CACHE = 500;
const MAX_M3U8_BYTES = 2 * 1024 * 1024;
const DEFAULT_EXTS = "3gp 7z aac ace aif apk arj asf avi bin bz2 exe gz gzip img iso lzh m4a m4v mkv mov mp3 mp4 mpa mpe mpeg mpg msi msu ogg ogv pdf plj pps ppt qt r0* r1* ra rar rm rmvb sea sit sitx tar tif tiff wav wma wmv z zip";
const BINARY_MIMES = new Set([
  "application/octet-stream",
  "application/force-download",
  "application/x-download",
  "application/x-iso9660-image",
]);
const INLINE_SKIP_RE = /^(?:text\/(?:html|plain|css|javascript)|application\/(?:xhtml\+xml|javascript|json|xml)|image\/|font\/)/i;
const MIME_EXT = {
  "application/zip": "zip",
  "application/x-zip-compressed": "zip",
  "application/pdf": "pdf",
  "application/x-7z-compressed": "7z",
  "application/vnd.rar": "rar",
  "application/x-rar-compressed": "rar",
  "application/gzip": "gz",
  "application/x-gzip": "gz",
  "application/x-bzip2": "bz2",
  "application/x-tar": "tar",
  "application/x-msdownload": "exe",
  "application/vnd.microsoft.portable-executable": "exe",
  "application/x-msi": "msi",
  "application/vnd.android.package-archive": "apk",
  "application/x-iso9660-image": "iso",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/x-matroska": "mkv",
  "video/quicktime": "mov",
  "video/x-msvideo": "avi",
  "video/mpeg": "mpg",
  "video/ogg": "ogv",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/aac": "aac",
  "audio/wav": "wav",
  "audio/ogg": "ogg",
  "audio/x-ms-wma": "wma",
};

let keys = { name: "", at: 0 };

// ---- linear wildcard and filter helpers (ReDoS-free, parity with src/model.rs) ----
const fileName = p => (p || "").split(/[\\/]/).pop() || "";
const extOf = s => {
  try {
    const p = new URL(s).pathname;
    const i = p.lastIndexOf(".");
    return i < 0 ? "" : p.slice(i + 1).toLowerCase();
  } catch {
    return "";
  }
};
const extOfName = name => {
  const i = (name || "").lastIndexOf(".");
  return i > 0 ? name.slice(i + 1).toLowerCase() : "";
};
const extFromMime = mime => MIME_EXT[(mime || "").split(";")[0].trim().toLowerCase()] || "";

function wild(pattern, text) {
  const parts = pattern.split("*");
  if (parts.length === 1) return pattern === text;
  if (!text.startsWith(parts[0])) return false;
  let pos = parts[0].length;
  for (let i = 1; i < parts.length - 1; i++) {
    const idx = text.indexOf(parts[i], pos);
    if (idx < 0) return false;
    pos = idx + parts[i].length;
  }
  const tail = parts[parts.length - 1];
  return text.length - pos >= tail.length && text.endsWith(tail);
}

function onSite(host, list) {
  const h = (host || "").toLowerCase();
  if (!h) return false;
  return (list || "").split(/\s+/).filter(Boolean).some(raw => {
    const x = raw.replace(/^https?:\/\//i, "").replace(/^\*\./, "").split("/")[0].toLowerCase();
    if (!x) return false;
    return x.includes("*") ? wild(x, h) : h === x || h.endsWith("." + x);
  });
}

function onAddr(url, list) {
  const u = (url || "").toLowerCase();
  return (list || "").split(/\r?\n/).map(x => x.trim().toLowerCase()).filter(Boolean)
    .some(p => wild(p, u));
}

// Matches Pelican Down's ext_in: "r0*" matches r00, r01, etc.
function listedExt(ext, list) {
  const e = (ext || "").toLowerCase();
  if (!e) return false;
  return (list || "").toLowerCase().split(/\s+/).some(x =>
    x && (x === e || (x.endsWith("*") && e.startsWith(x.slice(0, -1)) && e.length === x.length)));
}

function parseDispositionFilename(header) {
  if (!header) return "";
  const star = /filename\*\s*=\s*(?:utf-8''|UTF-8'')?([^;\r\n]+)/i.exec(header);
  if (star) {
    try { return fileName(decodeURIComponent(star[1].trim().replace(/^["']|["']$/g, ""))); } catch {}
  }
  const plain = /filename\s*=\s*(?:"([^"\r\n]+)"|([^;\r\n]+))/i.exec(header);
  return plain ? fileName((plain[1] || plain[2] || "").trim()) : "";
}

function pruneMap(map, ttlMs) {
  const cutoff = Date.now() - ttlMs;
  for (const [k, v] of map) if (v.at < cutoff) map.delete(k);
  while (map.size > MAX_CACHE) map.delete(map.keys().next().value);
}

// ---- in-memory capture state (keeps blocking onHeadersReceived synchronous) ----
let cachedState = { paused: false, app: null, minSize: 0 };
let stateLoaded = false;
const stateReady = api.storage.local.get(["paused", "app", "minSize"])
  .then(st => {
    cachedState = {
      paused: !!st.paused,
      app: st.app || null,
      minSize: Number(st.minSize) || 0,
    };
    stateLoaded = true;
    return cachedState;
  })
  .catch(() => {
    stateLoaded = true;
    return cachedState;
  });

if (api.storage && api.storage.onChanged) {
  api.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.paused) cachedState.paused = !!changes.paused.newValue;
    if (changes.app) cachedState.app = changes.app.newValue || null;
    if (changes.minSize) cachedState.minSize = Number(changes.minSize.newValue) || 0;
  });
}

const recentCaptures = new Map();
const redirectReferers = new Map();

function logCapture(level, source, url, mime, decision, reason, extra) {
  return logEvent(level, "capture", `Download ${decision} (${source}: ${reason})`, {
    source,
    url: sanitizeUrl(url),
    mime: (mime || "").split(";")[0].trim().toLowerCase(),
    decision,
    reason,
    ...(extra || {}),
  });
}

function evaluateCapture({ url, filename, mime, size, incognito, isAttachment, type, source }, st) {
  const baseMime = (mime || "").split(";")[0].trim().toLowerCase();
  const app = st && st.app;
  const key = Date.now() - keys.at < 4000 ? keys.name : "";
  const prevent = (app && app.prevent) || "Alt";
  const force = (app && app.force) || "Ctrl";
  const isForced = !!(key && key === force);
  const ext = extOfName(filename) || extOf(url) || extFromMime(baseMime);
  const exts = (app && app.exts) || DEFAULT_EXTS;
  const isListed = listedExt(ext, exts);
  const isBinary = BINARY_MIMES.has(baseMime) || Boolean(extFromMime(baseMime));

  if (source === "webRequest") {
    const isCandidate = type === "other"
      ? isAttachment
      : (isAttachment || (!INLINE_SKIP_RE.test(baseMime) && baseMime !== "application/pdf" && (isListed || isBinary)));
    if (!isCandidate && !isForced) return { candidate: false, intercept: false, reason: "" };
  }

  if (incognito) return { candidate: true, intercept: false, reason: "incognito" };
  if (st && st.paused) return { candidate: true, intercept: false, reason: "extension_paused" };
  if (app && app.capture === false) return { candidate: true, intercept: false, reason: "app_capture_disabled" };
  if (fromForm(url)) return { candidate: true, intercept: false, reason: "post_form" };
  if (key && key === prevent) return { candidate: true, intercept: false, reason: "prevent_key" };

  if (!isForced) {
    let host = "";
    try { host = new URL(url).hostname; } catch {}
    if (onSite(host, app && app.skip)) return { candidate: true, intercept: false, reason: "skip_site" };
    if (onAddr(url, app && app.addrs)) return { candidate: true, intercept: false, reason: "skip_addr" };
    const minSize = Number(st && st.minSize) || 0;
    if (minSize > 0 && size > 0 && size < minSize) return { candidate: true, intercept: false, reason: "below_min_size" };
    if (source === "downloads" && !isListed && !isBinary) {
      return { candidate: true, intercept: false, reason: "unlisted_extension" };
    }
  }

  const reason = isForced
    ? "force_key"
    : isAttachment
      ? "content_disposition_attachment"
      : isBinary
        ? "downloadable_mime"
        : "listed_extension";
  return { candidate: true, intercept: true, reason };
}

// ---- POST-form tracker, redirect referer cache & blocking onHeadersReceived ----
const forms = new Map();
const headerHints = new Map();

api.webRequest.onBeforeRequest.addListener(d => {
  if (d.method !== "POST") return;
  forms.set(d.requestId, { url: d.url, at: Date.now() });
  pruneMap(forms, 120000);
}, { urls: ["http://*/*", "https://*/*"], types: ["main_frame", "sub_frame", "other"] });

api.webRequest.onBeforeRedirect.addListener(d => {
  forms.delete(d.requestId);
  if (!redirectReferers.has(d.requestId)) {
    const referer = d.originUrl || d.documentUrl || d.url || "";
    if (referer) {
      redirectReferers.set(d.requestId, { referer, at: Date.now() });
      pruneMap(redirectReferers, 60000);
    }
  }
}, { urls: ["http://*/*", "https://*/*"], types: ["main_frame", "sub_frame", "other"] });

const fromForm = url => [...forms.values()].some(v => v.url === url && v.at > Date.now() - 120000);

function handleHeadersReceived(d, st) {
  const h = n => ((d.responseHeaders || []).find(x => x.name.toLowerCase() === n) || {}).value || "";
  const cd = h("content-disposition");
  const ct = h("content-type").split(";")[0].trim().toLowerCase();
  const cl = Number(h("content-length")) || 0;
  const isAttachment = /^\s*attachment\b/i.test(cd);
  const dispName = parseDispositionFilename(cd);
  const storeHint = () => {
    if (cd || (ct && !ct.includes("text/html"))) {
      headerHints.set(d.url, { filename: dispName, mime: ct, size: cl, tabId: d.tabId, at: Date.now() });
      pruneMap(headerHints, 60000);
    }
  };
  const evalRes = evaluateCapture({
    url: d.url,
    filename: dispName,
    mime: ct,
    size: cl,
    incognito: !!d.incognito,
    isAttachment,
    type: d.type,
    source: "webRequest",
  }, st);
  if (!evalRes.candidate) {
    storeHint();
    return {};
  }
  if (!evalRes.intercept) {
    storeHint();
    logCapture("INFO", "webRequest", d.url, ct, "skipped", evalRes.reason);
    return {};
  }
  const prev = recentCaptures.get(d.url);
  if (prev && Date.now() - prev.at < 4000) {
    logCapture("INFO", "webRequest", d.url, ct, "deduped", "recent_capture");
    return { cancel: true };
  }
  recentCaptures.set(d.url, { at: Date.now(), source: "webRequest" });
  pruneMap(recentCaptures, 15000);
  logCapture("INFO", "webRequest", d.url, ct, "intercepted", evalRes.reason, dispName ? { filename: dispName } : undefined);
  const savedRef = redirectReferers.get(d.requestId);
  redirectReferers.delete(d.requestId);
  const initReferer = (savedRef && savedRef.referer) || d.originUrl || d.documentUrl || "";
  const initStoreId = d.cookieStoreId || "";
  // Non-blocking handoff so { cancel: true } returns immediately before Firefox opens its download UI.
  (async () => {
    const ctx = await resolveContext({ referrer: initReferer }, { tabId: d.tabId });
    const ok = await sendDownload({
      url: d.url,
      referer: ctx.referer || initReferer,
      filename: dispName,
      storeId: initStoreId || ctx.storeId,
    });
    if (!ok) {
      await logCapture("ERROR", "webRequest", d.url, ct, "intercepted", "handoff_failed");
      if (d.tabId >= 0) await tell({ id: d.tabId }, OFF);
    }
  })().catch(() => {});
  return { cancel: true };
}

api.webRequest.onHeadersReceived.addListener(d => {
  if (d.statusCode < 200 || d.statusCode >= 300 || d.method !== "GET") return {};
  if (!stateLoaded) return stateReady.then(st => handleHeadersReceived(d, st));
  return handleHeadersReceived(d, cachedState);
}, { urls: ["http://*/*", "https://*/*"], types: ["main_frame", "sub_frame", "other"] }, ["blocking", "responseHeaders"]);

// ---- Firefox download interception (deduplicated fallback on downloads.onCreated) ----
const wanted = d => /^https?:\/\//i.test(d.finalUrl || d.url || "") && !d.incognito && !d.byExtensionId;
const held = new Map();

async function release(id) {
  const h = held.get(id);
  held.delete(id);
  if (!h || !await h) return;
  try { await api.downloads.resume(id); } catch {}
}

async function resolveContext(d, hint) {
  let storeId = "";
  let referer = d.referrer || "";
  const tryTab = async tabId => {
    if (tabId < 0) return;
    try {
      const tab = await api.tabs.get(tabId);
      if (tab) {
        if (!storeId && tab.cookieStoreId) storeId = tab.cookieStoreId;
        if (!referer && tab.url && /^https?:\/\//i.test(tab.url)) referer = tab.url;
      }
    } catch {}
  };
  if (hint && hint.tabId >= 0) await tryTab(hint.tabId);
  if (!storeId || !referer) {
    try {
      const [active] = await api.tabs.query({ active: true, lastFocusedWindow: true });
      if (active) {
        if (!storeId && active.cookieStoreId) storeId = active.cookieStoreId;
        if (!referer && active.url && /^https?:\/\//i.test(active.url)) referer = active.url;
      }
    } catch {}
  }
  return { storeId, referer };
}

async function take(d) {
  const url = d.finalUrl || d.url;
  if (!wanted(d)) return false;
  const st = await stateReady;
  const hint = headerHints.get(url);
  const name = fileName(d.filename) || (hint && hint.filename) || "";
  const mime = d.mime || (hint && hint.mime) || "";
  const size = d.fileSize > 0 ? d.fileSize : (hint ? hint.size : 0);
  const evalRes = evaluateCapture({
    url,
    filename: name,
    mime,
    size,
    incognito: !!d.incognito,
    isAttachment: false,
    type: "other",
    source: "downloads",
  }, st);
  if (!evalRes.intercept) {
    await logCapture("INFO", "downloads", url, mime, "skipped", evalRes.reason);
    return false;
  }
  recentCaptures.set(url, { at: Date.now(), source: "downloads" });
  pruneMap(recentCaptures, 15000);
  await logCapture("INFO", "downloads", url, mime, "fallback", evalRes.reason, name ? { filename: name } : undefined);
  const { storeId, referer } = await resolveContext(d, hint);
  return sendDownload({ url, referer, filename: name, storeId });
}

api.downloads.onCreated.addListener(d => {
  if (d.state !== "in_progress" || (d.startTime && Date.parse(d.startTime) < Date.now() - 10000) || !wanted(d)) return;
  const url = d.finalUrl || d.url;
  const prev = recentCaptures.get(url);
  if (prev && Date.now() - prev.at < 10000) {
    logCapture("INFO", "downloads", url, d.mime, "deduped", "already_captured_by_webRequest");
    api.downloads.cancel(d.id).catch(() => {});
    api.downloads.erase({ id: d.id }).catch(() => {});
    return;
  }
  const pauseP = api.downloads.pause(d.id).then(() => true, () => false);
  held.set(d.id, pauseP);
  const guard = setTimeout(() => release(d.id), 20000);
  (async () => {
    try {
      await pauseP;
      const ok = await take(d);
      clearTimeout(guard);
      if (ok) {
        held.delete(d.id);
        await api.downloads.cancel(d.id).catch(err => logEvent("WARN", "capture", "Failed to cancel browser download", { id: d.id, error: err && err.message ? err.message : getLastError() }));
        await api.downloads.erase({ id: d.id }).catch(() => {});
      } else {
        await release(d.id);
      }
    } catch (err) {
      clearTimeout(guard);
      await logEvent("ERROR", "capture", "Download interception failed", { url: sanitizeUrl(url), error: err && err.message ? err.message : String(err), lastError: getLastError() || undefined });
      await release(d.id);
    }
  })();
});

// ---- context menu (single link, media, selection or page batch links) ----
async function createMenus() {
  try {
    await api.contextMenus.removeAll();
    api.contextMenus.create({
      id: "pelican-down",
      title: "Download with Pelican Down",
      contexts: ["page", "frame", "link", "image", "video", "audio", "selection"],
      documentUrlPatterns: ["http://*/*", "https://*/*"],
    });
  } catch {}
}

api.runtime.onInstalled.addListener(createMenus);
api.runtime.onStartup.addListener(createMenus);

// Backfill content.js into already-open tabs once per browser session.
(async () => {
  try {
    if ((await api.storage.session.get("in")).in) return;
    await api.storage.session.set({ in: true });
    for (const t of await api.tabs.query({ url: ["http://*/*", "https://*/*"] })) {
      if (!t.discarded) {
        api.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, files: ["content.js"] }).catch(() => {});
      }
    }
  } catch {}
})();

async function tell(tab, text) {
  if (!tab || tab.id == null) return;
  try { await api.tabs.sendMessage(tab.id, { cmd: "note", text }, { frameId: 0 }); } catch {}
}

api.contextMenus.onClicked.addListener(async (i, tab) => {
  const page = i.frameUrl || i.pageUrl || (tab && tab.url) || "";
  const storeId = (tab && tab.cookieStoreId) || "";
  const one = [i.srcUrl, i.linkUrl].find(u => u && /^(https?|ftp):\/\//i.test(u));
  if (one) {
    if (!await sendDownload({ url: one, referer: page, storeId })) {
      await logEvent("WARN", "capture", "Context menu send failed", { url: sanitizeUrl(one) });
      await tell(tab, OFF);
    }
    return;
  }
  let links = [];
  if (tab && tab.id != null) {
    try {
      links = await api.tabs.sendMessage(tab.id, { cmd: "links", sel: !!i.selectionText }, { frameId: i.frameId || 0 });
    } catch {}
  }
  if (!Array.isArray(links) || !links.length) await tell(tab, "No links found.");
  else if (!await postAdd({ url: "", links })) await tell(tab, OFF);
});

async function syncMenus() {
  const a = await ping();
  api.contextMenus.update("pelican-down", { visible: !a || !!a.menu }).catch(() => {});
}
api.tabs.onActivated.addListener(syncMenus);
syncMenus();

// ---- per-tab media & HLS (.m3u8) sniffer ----
let line = Promise.resolve();
const box = id => "m" + id;
const media = async id => (id == null || id < 0) ? [] : ((await api.storage.session.get(box(id)).catch(() => ({})))[box(id)] || []);

function change(id, fn) {
  line = line.then(async () => {
    const a = await media(id);
    const b = fn(a);
    if (b) {
      await api.storage.session.set({ [box(id)]: b });
      api.tabs.sendMessage(id, { cmd: "changed" }).catch(() => {});
    }
  }).catch(() => {});
  return line;
}

const mediaKind = (type, url) => {
  const t = (type.split("/")[1] || "").split(";")[0].replace(/^x-/, "");
  const e = extOf(url);
  return ({ mpeg: type.startsWith("audio") ? "MP3" : "MPEG", quicktime: "MOV", matroska: "MKV", mp4: type.startsWith("audio") ? "M4A" : "MP4" }[t]
    || (/^(mp4|webm|mkv|mov|mp3|m4a|ogg|flv)$/.test(e) ? e : t)).toUpperCase() || "VIDEO";
};

async function variants(url) {
  try {
    const r = await fetch(url, { credentials: "include", signal: AbortSignal.timeout(6000) });
    if (!r.ok) return null;
    const t = await r.text();
    if (t.length > MAX_M3U8_BYTES || !t.startsWith("#EXTM3U") || !t.includes("#EXT-X-STREAM-INF")) return null;
    const sound = /#EXT-X-MEDIA:[^\n]*TYPE=AUDIO[^\n]*URI=/.test(t);
    const ls = t.split(/\r?\n/), out = [];
    ls.forEach((l, k) => {
      if (!l.startsWith("#EXT-X-STREAM-INF")) return;
      const next = ls.slice(k + 1).find(x => x && !x.startsWith("#"));
      if (!next) return;
      const h = +(/RESOLUTION=\d+x(\d+)/.exec(l) || [])[1] || 0;
      let resolved = "";
      try { resolved = new URL(next, url).href; } catch { return; }
      if (!/^https?:\/\//i.test(resolved)) return;
      out.push({ url: resolved, kind: "TS", h, size: 0, only: sound && /AUDIO=/.test(l) });
    });
    out.sort((a, b) => b.h - a.h);
    return out.filter((x, k) => out.findIndex(y => y.h === x.h) === k);
  } catch {
    return null;
  }
}

api.webRequest.onHeadersReceived.addListener(d => {
  if (d.tabId < 0 || d.statusCode >= 300) return;
  const h = n => ((d.responseHeaders || []).find(x => x.name.toLowerCase() === n) || {}).value || "";
  const type = h("content-type").toLowerCase();
  const list = /mpegurl/.test(type) || /\.m3u8(\?|$)/i.test(d.url);
  const size = Number(h("content-range").split("/")[1] || h("content-length")) || 0;
  const direct = /^(video|audio)\//.test(type) && !/mp2t|iso\.segment/.test(type)
    && !/\.(ts|m4s)(\?|$)/i.test(d.url) && size > 200000 && !/\/videoplayback\?/.test(d.url);
  if (!list && !direct) return;
  if (!list) {
    change(d.tabId, a => a.some(x => x.url === d.url)
      ? null
      : [...a, { url: d.url, frame: d.frameId, kind: mediaKind(type, d.url), h: 0, size, at: Date.now() }].slice(-20));
    return;
  }
  (async () => {
    if ((await media(d.tabId)).some(x => x.url === d.url || x.from === d.url)) return;
    const v = await variants(d.url);
    change(d.tabId, a => {
      if (a.some(x => x.url === d.url || x.from === d.url)) return null;
      const add = v && v.length
        ? v.map(x => ({ ...x, from: d.url, frame: d.frameId, at: Date.now() }))
        : [{ url: d.url, frame: d.frameId, kind: "TS", h: 0, size: 0, at: Date.now() }];
      return [...a.filter(x => !add.some(y => y.url === x.url)), ...add].slice(-20);
    });
  })();
}, { urls: ["http://*/*", "https://*/*"], types: ["media", "xmlhttprequest", "other"] }, ["responseHeaders"]);

api.webRequest.onHeadersReceived.addListener(d => {
  const h = n => ((d.responseHeaders || []).find(x => x.name.toLowerCase() === n) || {}).value || "";
  if (/html/i.test(h("content-type")) && !/^attachment/i.test(h("content-disposition"))) {
    change(d.tabId, a => a.length ? [] : null);
  }
}, { urls: ["http://*/*", "https://*/*"], types: ["main_frame"] }, ["responseHeaders"]);

const lastUrl = new Map();
api.tabs.onUpdated.addListener((id, c) => {
  if (!c.url) return;
  const now = c.url.split("#")[0], was = lastUrl.get(id);
  lastUrl.set(id, now);
  if (was && was !== now) {
    change(id, a => {
      const b = a.filter(x => x.at > Date.now() - 3000);
      return b.length === a.length ? null : b;
    });
  }
});
api.tabs.onRemoved.addListener(id => {
  lastUrl.delete(id);
  api.storage.session.remove(box(id)).catch(() => {});
});

// ---- Promise-returning runtime message router (Firefox MV3) ----
api.runtime.onMessage.addListener((m, s) => {
  if (!m || typeof m !== "object" || (s && s.id && s.id !== api.runtime.id)) return undefined;
  return (async () => {
    const tabId = s && s.tab ? s.tab.id : m.tab;
    if (m.cmd === "key") {
      if (["Alt", "Ctrl", "Shift"].includes(m.name)) keys = { name: m.name, at: Date.now() };
      return true;
    }
    if (m.cmd === "media") return media(tabId);
    if (m.cmd === "ping") return ping();
    if (m.cmd === "wake") return wake();
    if (m.cmd === "rival") return detectRival();
    if (m.cmd === "permissions") return hasHostPermission();
    if (m.cmd === "panel") {
      const app = m.wake ? await wake() : await ping();
      const host = (() => { try { return new URL(s?.tab?.url || "").hostname; } catch { return ""; } })();
      return {
        on: app ? !!app.panels && !onSite(host, app.skip) && !onSite(host, app.panel_skip) : true,
        app: !!app,
        prefetch: !!app && app.prefetch !== false,
        after: app && Number.isFinite(app.prefetch_after) ? app.prefetch_after : 0,
        dark: app ? app.dark : undefined,
        media: await media(tabId),
        title: s && s.tab ? s.tab.title : "",
      };
    }
    if (m.cmd === "send") {
      let storeId = (s && s.tab && s.tab.cookieStoreId) || "";
      if (!storeId && tabId != null) {
        try { storeId = (await api.tabs.get(tabId))?.cookieStoreId || ""; } catch {}
      }
      return sendDownload({
        url: m.url,
        referer: m.page || (s && s.tab ? s.tab.url : ""),
        filename: m.name || "",
        storeId,
      });
    }
    if (m.cmd === "video") return fetchVideoVersions(m.url);
    if (m.cmd === "sendall") return postAdd({ url: "", links: m.links });
    return null;
  })().catch(err => {
    logEvent("ERROR", "ui", `Message handler failed (${m.cmd || "unknown"})`, { error: err && err.message ? err.message : String(err), lastError: getLastError() || undefined });
    return null;
  });
});
