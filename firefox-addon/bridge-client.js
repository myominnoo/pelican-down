// Local HTTP (127.0.0.1:41777) + Native Messaging bridge client for Pelican Down.
import { getLastError, logEvent, sanitizeUrl, setLastNativeError } from "./logger.js";

export const api = globalThis.browser ?? globalThis.chrome;
export const APP = "http://127.0.0.1:41777";
export const HOST = "io.github.myominnoo.pelican_down.link";
export const VERSION = api.runtime.getManifest().version;

// Firefox add-on IDs of other download managers that can compete for downloads.
const RIVAL_IDS = new Set([
  "mozilla_cc3@internetdownloadmanager.com",
  "fdm_ffext2@freedownloadmanager.org",
  "{DDC359D1-844A-42a7-9AA1-88A850A938A8}",
  "browser-mon@xdman.sourceforge.net",
  "xdm-browser-monitor@subhra74.github.io",
  "jdownloader@jdownloader.org",
]);

const HTTP_LINK = /^https?:\/\//i;
const ANY_LINK = /^(https?|ftp):\/\//i;

export async function detectRival() {
  try {
    const all = await api.management.getAll();
    const hit = all.find(x => x && x.enabled && x.id !== api.runtime.id && RIVAL_IDS.has(x.id));
    return hit ? { id: hit.id, name: hit.name } : null;
  } catch {
    return null;
  }
}

export async function hasHostPermission() {
  try {
    return await api.permissions.contains({ origins: ["<all_urls>"] });
  } catch {
    return true;
  }
}

export async function ping({ timeoutMs = 3000, quiet = false } = {}) {
  const other = await detectRival();
  let j = null;
  try {
    const r = await fetch(APP + "/ping", {
      headers: {
        "X-Pelican-Down-Addon": VERSION,
        "X-Pelican-Down-Rival": other ? encodeURIComponent(other.name) : "",
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (r.ok) {
      j = await r.json();
    } else if (!quiet) {
      await logEvent("WARN", "http", `GET /ping returned HTTP ${r.status}`, { status: r.status, lastError: getLastError() || undefined });
    }
  } catch (err) {
    if (!quiet) {
      const isTimeout = err && (err.name === "TimeoutError" || err.name === "AbortError");
      await logEvent(
        isTimeout ? "WARN" : "ERROR",
        "http",
        isTimeout ? `GET /ping timed out (${timeoutMs}ms)` : "GET /ping failed",
        { error: err && err.message ? err.message : String(err), lastError: getLastError() || undefined },
      );
    }
  }
  if (!j || j.app !== "pelican-down-ok") j = null;
  if (j) await api.storage.local.set({ app: j }).catch(() => {});
  api.action.setBadgeBackgroundColor({ color: "#b42318" }).catch(() => {});
  api.action.setBadgeText({
    text: !j ? "off" : j.addon_ready && j.addon_ready !== VERSION ? "new" : other ? "2x" : "",
  }).catch(() => {});
  api.action.setTitle({
    title: !j
      ? "Pelican Down is closed"
      : other
        ? other.name + " is on. It can take the same downloads"
        : "Pelican Down",
  }).catch(() => {});
  return j;
}

// Uses connectNative so disconnect reasons and runtime.lastError are logged verbatim.
function sendNativeStart() {
  return new Promise(resolve => {
    let settled = false;
    let port = null;
    const finish = (res, errReason) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (port) {
        try { port.disconnect(); } catch {}
      }
      resolve({ res, errReason });
    };
    const timer = setTimeout(() => {
      finish(null, `Native host timed out (6500ms) for ${HOST}`);
    }, 6500);
    try {
      port = api.runtime.connectNative(HOST);
    } catch (err) {
      const reason = (err && err.message) || getLastError() || "connectNative threw an error";
      finish(null, reason);
      return;
    }
    const initErr = getLastError();
    if (initErr) {
      finish(null, initErr);
      return;
    }
    port.onDisconnect.addListener(() => {
      const le = getLastError();
      const pe = port && port.error && port.error.message ? String(port.error.message) : "";
      const reason = le || pe || "Native host disconnected before responding";
      finish(null, reason);
    });
    port.onMessage.addListener(msg => {
      finish(msg, "");
    });
    try {
      port.postMessage({ cmd: "start" });
    } catch (err) {
      const reason = (err && err.message) || getLastError() || "postMessage failed";
      finish(null, reason);
    }
  });
}

// Starts Pelican Down via the registered native messaging host when closed.
let starting = null;
export async function wake({ skipInitialPing = false, maxWaitMs = 5000 } = {}) {
  if (!skipInitialPing) {
    const j = await ping();
    if (j) return j;
  }
  await logEvent("INFO", "wake", "Desktop app closed; starting via native host", { host: HOST });
  starting = starting || sendNativeStart()
    .finally(() => { starting = null; });
  const { res: r, errReason } = await starting;
  if (!r || !r.ok) {
    const reason = errReason || "Native host returned ok=false";
    await setLastNativeError(reason);
    await logEvent("ERROR", "native", "Native host wake failed", { host: HOST, reason, response: r || null });
    return null;
  }
  await setLastNativeError(null);
  await logEvent("INFO", "native", "Native host accepted start request", { host: HOST });
  const startedAt = Date.now();
  const deadline = startedAt + maxWaitMs;
  let delay = 150;
  let attempt = 0;
  while (Date.now() < deadline) {
    attempt += 1;
    const remaining = Math.max(200, deadline - Date.now());
    const up = await ping({ timeoutMs: Math.min(1200, remaining), quiet: true });
    if (up) {
      await logEvent("INFO", "wake", "Desktop bridge became reachable", { attempt, elapsedMs: Date.now() - startedAt });
      return up;
    }
    const left = deadline - Date.now();
    if (left <= 0) break;
    await new Promise(f => setTimeout(f, Math.min(delay, left)));
    delay = Math.min(800, Math.round(delay * 1.4));
  }
  const waitErr = `Native host responded ok=true, but http://127.0.0.1:41777 did not answer within ${maxWaitMs}ms.`;
  await setLastNativeError(waitErr);
  await logEvent("WARN", "wake", waitErr, { host: HOST, attempts: attempt });
  return null;
}

export async function postAdd(body) {
  if (!body || typeof body !== "object") {
    await logEvent("WARN", "http", "POST /add rejected invalid payload object");
    return false;
  }
  const payload = { ...body };
  if (Array.isArray(payload.links)) {
    payload.links = payload.links.filter(u => typeof u === "string" && ANY_LINK.test(u)).slice(0, 2000);
    if (!payload.links.length) {
      await logEvent("WARN", "http", "POST /add had no valid links");
      return false;
    }
    payload.url = "";
  } else if (typeof payload.url !== "string" || !ANY_LINK.test(payload.url)) {
    await logEvent("WARN", "http", "POST /add rejected invalid URL", { url: sanitizeUrl(payload.url) });
    return false;
  }
  const meta = {
    url: sanitizeUrl(payload.url),
    linksCount: Array.isArray(payload.links) ? payload.links.length : 0,
    hasCookies: !!payload.cookies,
    hasReferer: !!payload.referer,
  };
  const sendOnce = async (attempt, quietNetworkErr) => {
    try {
      const r = await fetch(APP + "/add", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(4000),
      });
      if (r.ok) {
        await logEvent("INFO", "http", "POST /add accepted", { ...meta, status: r.status, attempt });
        return { ok: true, status: r.status };
      }
      await logEvent("ERROR", "http", `POST /add returned HTTP ${r.status}`, { ...meta, status: r.status, attempt });
      return { ok: false, retryable: r.status >= 500, status: r.status };
    } catch (err) {
      const isTimeout = err && (err.name === "TimeoutError" || err.name === "AbortError");
      await logEvent(
        quietNetworkErr ? "WARN" : "ERROR",
        "http",
        isTimeout ? "POST /add timed out (4000ms)" : "POST /add failed",
        { ...meta, attempt, error: err && err.message ? err.message : String(err) },
      );
      return { ok: false, retryable: true, networkError: true };
    }
  };
  // Attempt direct POST /add first so clicks are never blocked by stale offline cache.
  const first = await sendOnce(1, true);
  if (first.ok) {
    ping({ quiet: true }).catch(() => {});
    return true;
  }
  if (!first.retryable) return false;
  const up = await wake({ skipInitialPing: true, maxWaitMs: 5000 });
  if (!up) {
    await logEvent("ERROR", "http", "POST /add aborted because wake failed", meta);
    return false;
  }
  const second = await sendOnce(2, false);
  if (second.ok) return true;
  if (!second.retryable) return false;
  await new Promise(f => setTimeout(f, 250));
  const third = await sendOnce(3, false);
  return third.ok;
}

export async function sendDownload({ url, referer = "", filename = "", storeId = "" }) {
  if (typeof url !== "string" || !ANY_LINK.test(url)) return false;
  let cookies = "";
  try {
    const q = storeId ? { url, storeId } : { url };
    cookies = (await api.cookies.getAll(q)).map(c => c.name + "=" + c.value).join("; ");
  } catch {}
  return postAdd({
    url,
    referer: typeof referer === "string" ? referer : "",
    filename: typeof filename === "string" ? filename : "",
    cookies,
    ua: navigator.userAgent,
  });
}

// Queries Pelican Down's video helper (yt-dlp) for available formats; may return { wait: true }.
export async function fetchVideoVersions(url) {
  if (typeof url !== "string" || !HTTP_LINK.test(url)) return null;
  try {
    const r = await fetch(APP + "/video", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) {
      await logEvent("WARN", "http", `POST /video returned HTTP ${r.status}`, { status: r.status, url: sanitizeUrl(url) });
      return null;
    }
    return await r.json();
  } catch (err) {
    const isTimeout = err && (err.name === "TimeoutError" || err.name === "AbortError");
    await logEvent(
      isTimeout ? "WARN" : "ERROR",
      "http",
      isTimeout ? "POST /video timed out (15000ms)" : "POST /video failed",
      { url: sanitizeUrl(url), error: err && err.message ? err.message : String(err) },
    );
    return null;
  }
}
