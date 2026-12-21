// Ring-buffer diagnostic logger persisted in extension storage.local.
const api = globalThis.browser ?? globalThis.chrome;
export const LOG_KEY = "debugLogs";
export const LAST_ERROR_KEY = "lastNativeError";
const MAX_ENTRIES = 200;
const MAX_STR = 512;
const LEVELS = new Set(["INFO", "WARN", "ERROR"]);
const STAGES = new Set(["capture", "wake", "native", "http", "ui"]);
const SECRET_KEY_RE = /^(cookies?|set-cookie|authorization|proxy-authorization|x-token|token|pass(?:word)?|secret|api[_-]?key|session)$/i;

export function getLastError() {
  try {
    return api.runtime && api.runtime.lastError && api.runtime.lastError.message
      ? String(api.runtime.lastError.message)
      : "";
  } catch {
    return "";
  }
}

export function redactText(raw) {
  let s = String(raw == null ? "" : raw).replace(/[\r\n\0]+/g, " ").slice(0, MAX_STR);
  s = s.replace(/("(?:cookies?|set-cookie|authorization|proxy-authorization|x-token|token|pass(?:word)?|secret|api[_-]?key|session)"\s*:\s*")([^"]*)(")/gi, "$1[REDACTED]$3");
  s = s.replace(/\b(cookie|set-cookie|authorization|proxy-authorization|x-token)\s*[:=]\s*([^;,\s]+)/gi, "$1=[REDACTED]");
  s = s.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [REDACTED]");
  s = s.replace(/(:\/\/)[^/@\s]+@/g, "$1[REDACTED]@");
  s = s.replace(/([?&](?:token|auth|key|sig|signature|pass|password|cookie|session|access_token)=)([^&\s"']+)/gi, "$1[REDACTED]");
  return s;
}

export function sanitizeUrl(raw) {
  const s = String(raw || "");
  if (!s) return "";
  try {
    const u = new URL(s);
    if (u.username || u.password) {
      u.username = "";
      u.password = "";
    }
    if (u.search) u.search = "?REDACTED";
    u.hash = "";
    return u.toString().slice(0, MAX_STR);
  } catch {
    return redactText(s);
  }
}

function redactValue(val, depth = 0) {
  if (val == null || typeof val === "boolean" || typeof val === "number") return val;
  if (typeof val === "string") return redactText(val);
  if (depth >= 3) return "[TRUNCATED]";
  if (Array.isArray(val)) return val.slice(0, 10).map(item => redactValue(item, depth + 1));
  if (typeof val === "object") {
    const out = {};
    const keys = Object.keys(val).slice(0, 16);
    for (const k of keys) {
      if (SECRET_KEY_RE.test(k)) out[k] = "[REDACTED]";
      else if (/url|referer|href/i.test(k) && typeof val[k] === "string") out[k] = sanitizeUrl(val[k]);
      else out[k] = redactValue(val[k], depth + 1);
    }
    return out;
  }
  return redactText(val);
}

let writeQueue = Promise.resolve();

export function logEvent(level, stage, msg, details) {
  const entry = {
    ts: new Date().toISOString(),
    level: LEVELS.has(level) ? level : "INFO",
    stage: STAGES.has(stage) ? stage : "capture",
    msg: redactText(msg),
  };
  if (details !== undefined && details !== null) {
    entry.details = redactValue(details);
  }
  writeQueue = writeQueue.then(async () => {
    try {
      const st = await api.storage.local.get(LOG_KEY);
      const list = Array.isArray(st[LOG_KEY]) ? st[LOG_KEY] : [];
      list.push(entry);
      const trimmed = list.length > MAX_ENTRIES ? list.slice(-MAX_ENTRIES) : list;
      await api.storage.local.set({ [LOG_KEY]: trimmed });
    } catch {}
  }).catch(() => {});
  return writeQueue;
}

export async function readLogs() {
  try {
    const st = await api.storage.local.get(LOG_KEY);
    return Array.isArray(st[LOG_KEY]) ? st[LOG_KEY] : [];
  } catch {
    return [];
  }
}

export async function readLastNativeError() {
  try {
    const st = await api.storage.local.get(LAST_ERROR_KEY);
    return st[LAST_ERROR_KEY] || null;
  } catch {
    return null;
  }
}

export async function setLastNativeError(reason) {
  try {
    const val = reason ? { ts: new Date().toISOString(), reason: redactText(reason) } : null;
    await api.storage.local.set({ [LAST_ERROR_KEY]: val });
  } catch {}
}

export async function clearLogs() {
  writeQueue = writeQueue.then(async () => {
    try {
      await api.storage.local.set({ [LOG_KEY]: [] });
    } catch {}
  }).catch(() => {});
  return writeQueue;
}

export function installGlobalErrorHandlers(stage = "capture") {
  if (typeof globalThis.addEventListener !== "function") return;
  globalThis.addEventListener("unhandledrejection", ev => {
    const r = ev && ev.reason;
    const msg = r && r.message ? r.message : String(r || "Unhandled promise rejection");
    logEvent("ERROR", stage, "Unhandled rejection", { reason: msg });
  });
  globalThis.addEventListener("error", ev => {
    const msg = (ev && ev.message) || "Runtime error";
    const src = (ev && ev.filename) ? `${ev.filename}:${ev.lineno || 0}` : "";
    logEvent("ERROR", stage, msg, src ? { source: src } : undefined);
  });
}
