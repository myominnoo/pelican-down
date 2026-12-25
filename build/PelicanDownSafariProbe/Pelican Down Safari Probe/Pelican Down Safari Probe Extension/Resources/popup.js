const NATIVE_APP_ID = "io.github.myominnoo.pelican-down.safari";

const statusEl = document.getElementById("s");
const startButton = document.getElementById("w");
const noticeBox = document.getElementById("r");
const mediaBox = document.getElementById("m");
const tokenBox = document.getElementById("token-box");
const tokenInput = document.getElementById("token-input");
const saveTokenButton = document.getElementById("save-token-btn");
const downloadIcon = document.getElementById("get");

let activeTab = null;
let mediaRequest = 0;
const emptyMedia = mediaBox.firstElementChild.cloneNode(true);
const captureLinks = document.getElementById("capture-links");
const pauseCapture = document.getElementById("p");

function showCapturePreferences(preferences) {
  captureLinks.checked = !!preferences?.captureLinks;
  pauseCapture.checked = !!preferences?.paused;
  captureLinks.disabled = false;
  pauseCapture.disabled = !captureLinks.checked;
  document.getElementById("ph").hidden = !pauseCapture.checked || !captureLinks.checked;
}

async function loadCapturePreferences() {
  try {
    showCapturePreferences(await browser.runtime.sendMessage({ type: "pelican-down:get-capture-preferences" }));
  } catch (error) {
    setNotice(`Could not read link capture settings: ${error}`);
  }
}

async function saveCapturePreferences() {
  const preferences = { captureLinks: captureLinks.checked, paused: pauseCapture.checked };
  captureLinks.disabled = pauseCapture.disabled = true;
  try {
    showCapturePreferences(await browser.runtime.sendMessage({ type: "pelican-down:set-capture-preferences", preferences }));
  } catch (error) {
    await loadCapturePreferences();
    setNotice(`Could not save link capture settings: ${error}`);
  }
}
captureLinks.addEventListener("change", saveCapturePreferences);
pauseCapture.addEventListener("change", saveCapturePreferences);

function theme(dark) {
  const useDark = typeof dark === "boolean"
    ? dark
    : matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.classList.toggle("dark", useDark);
}

function setStatus(text, kind = "") {
  statusEl.textContent = text;
  statusEl.className = kind;
}

function setNotice(text, kind = "") {
  noticeBox.replaceChildren();
  if (!text) {
    noticeBox.hidden = true;
    return;
  }
  const paragraph = document.createElement("p");
  paragraph.textContent = text;
  if (kind) paragraph.className = kind;
  noticeBox.append(paragraph);
  noticeBox.hidden = false;
}

function tokenRequired(response) {
  return response && (
    ["sandbox_denied", "missing", "invalid"].includes(response.tokenStatus) ||
    ["sandbox_token_denied", "token_missing", "token_invalid", "unauthorized"].includes(response.code)
  );
}

async function sendNative(payload) {
  return browser.runtime.sendNativeMessage(NATIVE_APP_ID, payload);
}

function updateConnection(response) {
  const connected = !!(response && response.ok && response.authorized);
  const running = !!(response && response.running);
  startButton.hidden = connected || running;
  tokenBox.hidden = !tokenRequired(response);

  if (response && response.app && typeof response.app.dark === "boolean") {
    theme(response.app.dark);
  }

  if (connected) {
    setStatus("Connected", "on");
    setNotice("");
  } else if (running) {
    setStatus("Not authorized", "off");
    setNotice(response.error || "Pelican Down could not authorize this Safari extension.");
  } else {
    setStatus("Pelican Down is closed", "off");
    const showError = response && response.error && response.code !== "app_closed";
    setNotice(showError ? response.error : "");
  }
}

async function refreshConnection() {
  setStatus("Checking...");
  try {
    const response = await sendNative({ command: "ping" });
    updateConnection(response);
    return response;
  } catch (error) {
    startButton.hidden = false;
    setStatus("Native connection error", "off");
    setNotice(String(error));
    console.error("Pelican Down Safari popup: connection check failed.", error);
    return null;
  }
}

function formatSize(bytes) {
  if (!bytes) return "";
  return bytes >= 10 * 1048576
    ? `${Math.round(bytes / 1048576)} MB`
    : `${(bytes / 1048576).toFixed(1)} MB`;
}

function mediaButton(item) {
  const button = document.createElement("button");
  const icon = downloadIcon.cloneNode(true);
  icon.removeAttribute("id");
  icon.hidden = false;
  const label = document.createElement("b");
  label.textContent = item.h ? `${item.h}p` : `${item.kind || "Media"} file`;
  button.append(icon, label);

  if (item.only) {
    const tag = document.createElement("span");
    tag.className = "tag";
    tag.textContent = "No sound";
    button.append(tag);
  }
  if (item.h) {
    const type = document.createElement("i");
    type.textContent = item.kind || "";
    button.append(type);
  }
  const sizeText = formatSize(item.size);
  if (sizeText) {
    const size = document.createElement("i");
    size.textContent = sizeText;
    button.append(size);
  }
  button.title = item.url;
  button.addEventListener("click", () => submitMedia(item, button));
  return button;
}

async function loadMedia() {
  const request = ++mediaRequest;
  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    activeTab = tab || null;
    if (!activeTab || !/^(https?|ftp):/i.test(activeTab.url || "")) {
      return;
    }

    const results = await Promise.allSettled([
      browser.runtime.sendMessage({ type: "pelican-down:media", tab: activeTab.id }),
      browser.tabs.sendMessage(activeTab.id, { type: "pelican-down:get-media" }, { frameId: 0 })
    ]);
    if (request !== mediaRequest) return;
    const items = new Map();
    for (const result of results) {
      if (result.status !== "fulfilled" || !Array.isArray(result.value)) continue;
      for (const item of result.value) {
        const known = items.get(item.url);
        items.set(item.url, { ...known, ...item, h: item.h || known?.h || 0, size: item.size || known?.size || 0 });
      }
    }
    mediaBox.replaceChildren(...(items.size
      ? [...items.values()].slice(0, 20).map(mediaButton)
      : [emptyMedia.cloneNode(true)]));
  } catch (error) {
    console.error("Pelican Down Safari popup: could not read media from this page.", error);
  }
}

async function submitMedia(item, button) {
  button.disabled = true;
  try {
    const response = await browser.runtime.sendMessage({
      type: "pelican-down:add",
      tab: activeTab?.id,
      url: item.url,
      referer: item.referer || activeTab?.url || "",
      filename: "",
      ua: navigator.userAgent || ""
    });
    if (!response || !response.ok) {
      throw new Error((response && response.error) || "Pelican Down did not accept this media.");
    }
    setStatus("Added to Pelican Down", "on");
    setNotice("");
  } catch (error) {
    button.disabled = false;
    setStatus("Could not add media", "off");
    setNotice(String(error));
  }
}

startButton.addEventListener("click", async () => {
  startButton.disabled = true;
  setStatus("Starting...");
  setNotice("");
  try {
    const response = await sendNative({ command: "wake" });
    updateConnection(response);
    if (!response || !response.ok || !response.authorized) {
      setNotice((response && response.error) || "Pelican Down did not start.");
    }
  } catch (error) {
    setStatus("Could not start Pelican Down", "off");
    setNotice(String(error));
  } finally {
    startButton.disabled = false;
  }
});

browser.runtime.onMessage.addListener(message => {
  if (message?.type === "pelican-down:media-changed" && message.tab === activeTab?.id) loadMedia();
  return undefined;
});

saveTokenButton.addEventListener("click", async () => {
  const token = tokenInput.value.trim();
  if (!token) {
    setNotice("Paste the token from ~/Library/Application Support/Pelican Down/token.", "error");
    return;
  }
  saveTokenButton.disabled = true;
  try {
    const response = await sendNative({ command: "setToken", token });
    if (!response || !response.ok) {
      throw new Error((response && response.error) || "Could not save the token.");
    }
    tokenInput.value = "";
    tokenBox.hidden = true;
    await refreshConnection();
  } catch (error) {
    setNotice(String(error), "error");
  } finally {
    saveTokenButton.disabled = false;
  }
});

(async () => {
  theme();
  await Promise.all([refreshConnection(), loadMedia(), loadCapturePreferences()]);
})();
