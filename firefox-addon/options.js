// Firefox MV3 options page controller for Pelican Down.
import { LAST_ERROR_KEY, LOG_KEY, clearLogs, logEvent, readLastNativeError, readLogs } from "./logger.js";

const api = globalThis.browser ?? globalThis.chrome;
const $ = id => document.getElementById(id);
const ask = msg => api.runtime.sendMessage(msg).catch(() => null);
const MAX_IMPORT_BYTES = 64 * 1024;
const ALLOWED_THEMES = new Set(["system", "light", "dark"]);

function applyTheme(choice, appDark) {
  const root = document.documentElement;
  root.classList.remove("dark", "light");
  if (choice === "dark") root.classList.add("dark");
  else if (choice === "light") root.classList.add("light");
  else if (appDark === true) root.classList.add("dark");
  else if (appDark === false) root.classList.add("light");
}

function setMsg(id, text, kind = "") {
  const el = $(id);
  el.textContent = text;
  el.className = "inline-status" + (kind ? " " + kind : "");
}

function setConn(text, state = "") {
  $("conn-status").className = "status-line" + (state ? " " + state : "");
  $("conn-text").textContent = text;
}

function renderAppSnapshot(app) {
  const dash = v => (v && String(v).trim()) ? String(v) : "—";
  if (!app) {
    for (const id of ["fact-addon-ready", "fact-capture", "fact-exts", "fact-skip", "fact-addrs", "fact-keys", "fact-ui", "fact-prefetch", "fact-panel-skip"]) {
      $(id).textContent = "—";
    }
    return;
  }
  $("fact-addon-ready").textContent = dash(app.addon_ready);
  $("fact-capture").textContent = app.capture ? "Enabled" : "Disabled in app settings";
  $("fact-exts").textContent = dash(app.exts);
  $("fact-skip").textContent = dash(app.skip);
  $("fact-addrs").textContent = dash(app.addrs);
  $("fact-keys").textContent = `Prevent: ${dash(app.prevent)} / Force: ${dash(app.force)}`;
  $("fact-ui").textContent = `Menu: ${app.menu ? "On" : "Off"} / Video bar: ${app.panels ? "On" : "Off"}`;
  $("fact-prefetch").textContent = app.prefetch === false
    ? "Off"
    : `On (${Number.isFinite(app.prefetch_after) ? app.prefetch_after : 0} s delay)`;
  $("fact-panel-skip").textContent = dash(app.panel_skip);
}

async function refreshConnection() {
  const manifest = api.runtime.getManifest();
  const [app, rival, hasPerm] = await Promise.all([
    ask({ cmd: "ping" }),
    ask({ cmd: "rival" }),
    ask({ cmd: "permissions" }),
  ]);
  $("fact-perm").textContent = hasPerm === false ? "Missing (<all_urls>)" : "Granted";
  $("btn-perm").hidden = hasPerm !== false;
  $("fact-rival").textContent = rival && rival.name ? `${rival.name} (enabled)` : "None detected";
  renderAppSnapshot(app);

  if (app) {
    if (app.addon_ready && app.addon_ready !== manifest.version) {
      setConn(`Connected — app expects add-on ${app.addon_ready}`, "warn");
    } else {
      setConn("Connected to Pelican Down", "on");
    }
  } else {
    setConn("Pelican Down is closed", "off");
  }
  return app;
}

function validateConfig(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Config must be a JSON object.");
  }
  const out = {};
  if (typeof raw.paused === "boolean") out.paused = raw.paused;
  if (raw.minSize !== undefined) {
    const n = Number(raw.minSize);
    if (!Number.isFinite(n) || n < 0 || n > 107374182400) {
      throw new Error("minSize must be a non-negative number.");
    }
    out.minSize = Math.floor(n);
  }
  if (raw.theme !== undefined) {
    if (typeof raw.theme !== "string" || !ALLOWED_THEMES.has(raw.theme)) {
      throw new Error("theme must be system, light, or dark.");
    }
    out.theme = raw.theme;
  }
  return out;
}

async function loadFields() {
  const st = await api.storage.local.get(["paused", "minSize", "theme", "app"]).catch(() => ({}));
  $("opt-paused").checked = !!st.paused;
  $("opt-min-size").value = String(Number(st.minSize) || 0);
  const theme = ALLOWED_THEMES.has(st.theme) ? st.theme : "system";
  $("opt-theme").value = theme;
  applyTheme(theme, st.app && st.app.dark);
  renderAppSnapshot(st.app || null);
}

function renderLogs(entries, filter) {
  const box = $("log-list");
  const filtered = entries.filter(e => {
    if (!e || typeof e !== "object") return false;
    if (filter === "ERROR") return e.level === "ERROR";
    if (filter === "WARN") return e.level === "WARN" || e.level === "ERROR";
    return true;
  });
  $("diag-count").textContent = `${entries.length} / 200`;
  if (!filtered.length) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = entries.length ? "No entries match this filter." : "No diagnostic events recorded yet.";
    box.replaceChildren(empty);
    return;
  }
  const nodes = filtered.slice().reverse().map(e => {
    const row = document.createElement("div");
    row.className = `log-row level-${String(e.level || "INFO").toLowerCase()}`;

    const head = document.createElement("div");
    head.className = "log-head";

    const ts = document.createElement("span");
    ts.className = "mono log-ts";
    ts.textContent = String(e.ts || "").replace("T", " ").replace("Z", "");

    const lvl = document.createElement("span");
    lvl.className = "log-level mono";
    lvl.textContent = String(e.level || "INFO");

    const stage = document.createElement("span");
    stage.className = "tag mono";
    stage.textContent = String(e.stage || "ui");

    head.append(ts, lvl, stage);

    const msg = document.createElement("div");
    msg.className = "log-msg";
    msg.textContent = String(e.msg || "");

    row.append(head, msg);
    if (e.details !== undefined) {
      const det = document.createElement("div");
      det.className = "mono log-details";
      try { det.textContent = JSON.stringify(e.details); } catch { det.textContent = String(e.details); }
      row.append(det);
    }
    return row;
  });
  box.replaceChildren(...nodes);
}

async function refreshDiagnostics() {
  const [entries, lastErr] = await Promise.all([readLogs(), readLastNativeError()]);
  const errEl = $("diag-last-error");
  if (lastErr && lastErr.reason) {
    errEl.textContent = `${lastErr.reason}${lastErr.ts ? ` (${lastErr.ts})` : ""}`;
    errEl.className = "mono log-err-text";
  } else {
    errEl.textContent = "—";
    errEl.className = "mono";
  }
  renderLogs(entries, $("log-filter").value);
  return entries;
}

async function init() {
  $("opt-version").textContent = "v" + api.runtime.getManifest().version;
  await loadFields();
  await refreshConnection();
  await refreshDiagnostics();

  if (api.storage && api.storage.onChanged) {
    api.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && (changes[LOG_KEY] || changes[LAST_ERROR_KEY])) {
        refreshDiagnostics();
      }
    });
  }

  $("btn-ping").addEventListener("click", async () => {
    setMsg("conn-msg", "Checking...");
    const app = await refreshConnection();
    setMsg("conn-msg", app ? "Bridge responded." : "No response from desktop app.", app ? "ok" : "err");
  });

  $("btn-wake").addEventListener("click", async () => {
    $("btn-wake").disabled = true;
    setMsg("conn-msg", "Starting desktop app...");
    const app = await ask({ cmd: "wake" });
    $("btn-wake").disabled = false;
    await refreshConnection();
    const lastErr = await readLastNativeError();
    if (!app) {
      const detail = lastErr && lastErr.reason ? lastErr.reason : "No response from desktop app.";
      await logEvent("ERROR", "ui", "Wake desktop app button failed", { reason: detail });
      setMsg("conn-msg", `Could not start: ${detail}`, "err");
    } else {
      setMsg("conn-msg", "Desktop app started.", "ok");
    }
    await refreshDiagnostics();
  });

  $("btn-perm").addEventListener("click", async () => {
    try {
      const granted = await api.permissions.request({ origins: ["<all_urls>"] });
      if (granted) await refreshConnection();
    } catch {}
  });

  $("options-form").addEventListener("submit", async ev => {
    ev.preventDefault();
    const rawTheme = $("opt-theme").value.trim().toLowerCase() || "system";
    const theme = ALLOWED_THEMES.has(rawTheme) ? rawTheme : "system";
    const minSize = Math.max(0, Math.floor(Number($("opt-min-size").value) || 0));
    const paused = $("opt-paused").checked;
    await api.storage.local.set({ paused, minSize, theme });
    const st = await api.storage.local.get("app").catch(() => ({}));
    applyTheme(theme, st.app && st.app.dark);
    $("opt-theme").value = theme;
    $("opt-min-size").value = String(minSize);
    setMsg("save-msg", "Preferences saved.", "ok");
  });

  $("btn-export").addEventListener("click", async () => {
    const st = await api.storage.local.get(["paused", "minSize", "theme"]).catch(() => ({}));
    const payload = {
      schema: "pelican-down-firefox-addon/v1",
      paused: !!st.paused,
      minSize: Number(st.minSize) || 0,
      theme: ALLOWED_THEMES.has(st.theme) ? st.theme : "system",
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "pelican-down-firefox-config.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setMsg("cfg-msg", "Exported config JSON.", "ok");
  });

  $("btn-import").addEventListener("click", () => $("import-file").click());
  $("import-file").addEventListener("change", async ev => {
    const file = ev.target.files && ev.target.files[0];
    ev.target.value = "";
    if (!file) return;
    if (file.size > MAX_IMPORT_BYTES) {
      setMsg("cfg-msg", "Config file is too large (64 KB limit).", "err");
      return;
    }
    try {
      const parsed = JSON.parse(await file.text());
      const clean = validateConfig(parsed);
      if (!Object.keys(clean).length) {
        setMsg("cfg-msg", "No supported settings found in file.", "err");
        return;
      }
      await api.storage.local.set(clean);
      await loadFields();
      setMsg("cfg-msg", "Imported config JSON.", "ok");
    } catch (err) {
      setMsg("cfg-msg", err && err.message ? err.message : "Invalid JSON file.", "err");
    }
  });

  const resetBtn = $("btn-reset");
  const confirmBtn = $("btn-reset-confirm");
  const cancelBtn = $("btn-reset-cancel");
  resetBtn.addEventListener("click", () => {
    resetBtn.hidden = true;
    confirmBtn.hidden = false;
    cancelBtn.hidden = false;
  });
  cancelBtn.addEventListener("click", () => {
    resetBtn.hidden = false;
    confirmBtn.hidden = true;
    cancelBtn.hidden = true;
  });
  confirmBtn.addEventListener("click", async () => {
    await api.storage.local.set({ paused: false, minSize: 0, theme: "system" });
    await loadFields();
    resetBtn.hidden = false;
    confirmBtn.hidden = true;
    cancelBtn.hidden = true;
    setMsg("cfg-msg", "Reset to defaults.", "ok");
  });

  $("log-filter").addEventListener("change", () => refreshDiagnostics());
  $("btn-logs-refresh").addEventListener("click", async () => {
    await refreshDiagnostics();
    setMsg("log-msg", "Logs refreshed.", "ok");
  });
  $("btn-logs-copy").addEventListener("click", async () => {
    const entries = await refreshDiagnostics();
    const filter = $("log-filter").value;
    const filtered = entries.filter(e => filter === "ALL" || (filter === "ERROR" ? e.level === "ERROR" : e.level === "WARN" || e.level === "ERROR"));
    const text = JSON.stringify(filtered, null, 2);
    try {
      await navigator.clipboard.writeText(text);
      setMsg("log-msg", `Copied ${filtered.length} entries.`, "ok");
    } catch (err) {
      setMsg("log-msg", err && err.message ? err.message : "Clipboard copy failed.", "err");
    }
  });
  $("btn-logs-export").addEventListener("click", async () => {
    const entries = await refreshDiagnostics();
    const lastErr = await readLastNativeError();
    const payload = {
      schema: "pelican-down-firefox-logs/v1",
      addonVersion: api.runtime.getManifest().version,
      exportedAt: new Date().toISOString(),
      lastNativeError: lastErr,
      entries,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "pelican-down-firefox-logs.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setMsg("log-msg", `Exported ${entries.length} entries.`, "ok");
  });
  $("btn-logs-clear").addEventListener("click", async () => {
    await clearLogs();
    await refreshDiagnostics();
    setMsg("log-msg", "Logs cleared.", "ok");
  });
}

init();
