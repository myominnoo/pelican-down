// Firefox MV3 popup controller for Pelican Down.
const api = globalThis.browser ?? globalThis.chrome;
const $ = id => document.getElementById(id);
const ask = msg => api.runtime.sendMessage(msg).catch(() => null);

function applyTheme(dark) {
  const root = document.documentElement;
  root.classList.remove("dark", "light");
  if (dark === true) root.classList.add("dark");
  else if (dark === false) root.classList.add("light");
}

function setStatus(text, state = "") {
  const line = $("status");
  line.className = "status-line" + (state ? " " + state : "");
  $("status-text").textContent = text;
}

function setQuickMessage(text, kind = "") {
  const el = $("qs-msg");
  el.textContent = text;
  el.className = "inline-status" + (kind ? " " + kind : "");
}

function formatSize(bytes) {
  if (!bytes || bytes <= 0) return "";
  if (bytes >= 1073741824) return (bytes / 1073741824).toFixed(2) + " GB";
  return (bytes / 1048576).toFixed(1) + " MB";
}

function renderMedia(list, tabUrl) {
  const box = $("media-list");
  if (!Array.isArray(list) || !list.length) return;
  const tpl = $("icon-download");
  const buttons = list.map(item => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "media-item";
    btn.title = item.url;

    const icon = tpl.cloneNode(true);
    icon.removeAttribute("id");
    icon.hidden = false;

    const label = document.createElement("strong");
    label.textContent = item.h ? `${item.h}p` : `${item.kind || "Media"} file`;

    btn.append(icon, label);
    if (item.only) {
      const tag = document.createElement("span");
      tag.className = "tag";
      tag.textContent = "No sound";
      btn.append(tag);
    }
    if (item.h && item.kind) {
      const kind = document.createElement("span");
      kind.className = "media-meta";
      kind.textContent = item.kind;
      btn.append(kind);
    }
    const size = formatSize(item.size);
    if (size) {
      const sz = document.createElement("span");
      sz.className = "media-meta";
      sz.textContent = size;
      btn.append(sz);
    }

    btn.addEventListener("click", async () => {
      const ok = await ask({ cmd: "send", url: item.url, page: tabUrl || "" });
      if (ok) setStatus("Sent to Pelican Down", "on");
      else setStatus("Pelican Down did not start", "off");
    });
    return btn;
  });
  box.replaceChildren(...buttons);
}

async function init() {
  const manifest = api.runtime.getManifest();
  $("version-label").textContent = "v" + manifest.version;

  const stored = await api.storage.local.get(["app", "paused"]).catch(() => ({}));
  if (stored.app && typeof stored.app.dark === "boolean") applyTheme(stored.app.dark);

  const toggle = $("capture-toggle");
  const paused = !!stored.paused;
  toggle.checked = !paused;
  $("capture-hint").hidden = !paused;
  toggle.addEventListener("change", () => {
    const isPaused = !toggle.checked;
    $("capture-hint").hidden = !isPaused;
    api.storage.local.set({ paused: isPaused }).catch(() => {});
  });

  $("open-options").addEventListener("click", () => {
    api.runtime.openOptionsPage().catch(() => {});
  });

  const [app, rival, hasPerm, tabs] = await Promise.all([
    ask({ cmd: "ping" }),
    ask({ cmd: "rival" }),
    ask({ cmd: "permissions" }),
    api.tabs.query({ active: true, currentWindow: true }).catch(() => []),
  ]);
  const tab = Array.isArray(tabs) ? tabs[0] : null;

  if (app && typeof app.dark === "boolean") applyTheme(app.dark);
  if (app) {
    if (app.addon_ready && app.addon_ready !== manifest.version) {
      setStatus(`Update available (${app.addon_ready})`, "warn");
    } else if (!app.capture) {
      setStatus("Connected (disabled in app)", "warn");
    } else {
      setStatus("Connected", "on");
    }
    $("wake-btn").hidden = true;
  } else {
    setStatus("Pelican Down is closed", "off");
    $("wake-btn").hidden = false;
  }

  $("wake-btn").addEventListener("click", async () => {
    $("wake-btn").disabled = true;
    setStatus("Starting Pelican Down...");
    const up = await ask({ cmd: "wake" });
    $("wake-btn").disabled = false;
    if (up) {
      setStatus("Connected", "on");
      $("wake-btn").hidden = true;
    } else {
      setStatus("Could not start Pelican Down", "off");
    }
  });

  if (hasPerm === false) {
    $("perm-banner").hidden = false;
    $("grant-perm").addEventListener("click", async () => {
      try {
        const granted = await api.permissions.request({ origins: ["<all_urls>"] });
        if (granted) $("perm-banner").hidden = true;
      } catch {}
    });
  }

  if (rival && rival.id && rival.name) {
    $("rival-banner").hidden = false;
    $("rival-text").textContent = `${rival.name} is enabled and may capture the same downloads.`;
    $("disable-rival").addEventListener("click", async () => {
      try {
        await api.management.setEnabled(rival.id, false);
        $("rival-banner").hidden = true;
      } catch {
        $("rival-text").textContent = `Firefox refused. Disable ${rival.name} manually in about:addons.`;
      }
    });
  }

  if (tab && tab.url && /^https?:\/\//i.test(tab.url)) {
    $("qs-ref").value = tab.url;
  }

  $("quick-form").addEventListener("submit", async ev => {
    ev.preventDefault();
    const url = $("qs-url").value.trim();
    if (!/^(https?|ftp):\/\//i.test(url)) {
      setQuickMessage("Enter an http, https, or ftp URL.", "err");
      return;
    }
    const submit = $("qs-submit");
    submit.disabled = true;
    setQuickMessage("Sending...");
    const ok = await ask({
      cmd: "send",
      url,
      name: $("qs-name").value.trim(),
      page: $("qs-ref").value.trim(),
    });
    submit.disabled = false;
    if (ok) {
      setQuickMessage("Sent to app.", "ok");
      $("qs-url").value = "";
      $("qs-name").value = "";
    } else {
      setQuickMessage("App did not respond.", "err");
    }
  });

  if (tab && tab.id != null) {
    const media = await ask({ cmd: "media", tab: tab.id });
    renderMedia(media, tab.url);
  }
}

init();
