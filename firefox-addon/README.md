# Pelican Down — Firefox Add-on (MV3)

Firefox Manifest V3 browser add-on for **[Pelican Down](https://github.com/myominnoo/pelican-down)** (v1.4.3+), built with full functional parity with the Chromium add-on in `browser-addon/` and zero npm dependencies or build step.

> **Credit:** Designed for and built on top of [Pelican Down](https://github.com/myominnoo/pelican-down) by [@myominnoo](https://github.com/myominnoo). Existing Pelican Down icons (`icon{16,32,48,128,256}.png`) and branding are reused unchanged.

## Requirements

- **Firefox** 140+ desktop (Android MV3 metadata set to 142+ for `data_collection_permissions` compatibility)
- **Pelican Down** desktop app with the Firefox native messaging host registered (`io.github.myominnoo.pelican_down.link`)

## Features

- **Automatic download interception:** blocking `webRequest.onHeadersReceived` (`["blocking", "responseHeaders"]`) is the primary path for instant handoff before Firefox opens its download panel, with a deduplicated `downloads.onCreated` fallback (pause → decide → cancel/erase or resume, 20 s fail-safe) and POST-form bypass (120 s guard).
- **Filter parity:** linear (ReDoS-free) wildcards, `auto_exts` (including `R0*`/`R1*`), `MIME_EXT` fallback, `skip_sites`, `skip_addrs`, and local `minSize` threshold.
- **Modifier keys:** `Alt` to skip capture, `Ctrl` to force capture (4 s TTL, read from desktop app settings).
- **Container Tab cookies:** `cookies.getAll({ url, storeId })` forwards the active tab's `cookieStoreId` cookies, referer, and User-Agent to `POST /add`.
- **Context menu & batch links:** single **Download with Pelican Down** menu item for links, media, selections, or page links (up to 2 000 URLs).
- **Media & HLS sniffing:** detects direct `video/*`/`audio/*` (>200 KB) and `.m3u8` master playlists (2 MB cap, `http:`/`https:` scheme check).
- **Video bar (`content.js`):** closed Shadow DOM bar with **Download this video/sound** and `POST /video` (`yt-dlp`) quality/subtitle list.
- **Popup & Settings:** Studio Light/Dark UI (`popup.html`, `options.html`), connection healthcheck, one-click native-host wake, `<all_urls>` permission recovery banner, rival download-manager detection (IDM, FDM, DTA, XDM, JDownloader), auto-capture pause toggle, quick-send URL form, read-only desktop rule snapshot, JSON export, validated 64 KB import, and inline reset.

## Installation

### 1. Temporary load (development / testing)

1. Open `about:debugging#/runtime/this-firefox` in Firefox.
2. Click **Load Temporary Add-on…**.
3. Select `firefox-addon/manifest.json` (or a packaged `.xpi` built below).
4. Open the popup and click **Allow access** if Firefox prompts for `<all_urls>` host permission.

### 2. Run or package `.xpi` with `web-ext`

```sh
# Lint (AMO checks)
npx web-ext lint --source-dir firefox-addon

# Run in a temporary Firefox profile
npx web-ext run --source-dir firefox-addon

# Build distributable archive (for AMO submission or local testing)
npx web-ext build --source-dir firefox-addon --artifacts-dir /tmp/pelican_xpi --overwrite-dest
cp /tmp/pelican_xpi/pelican_down_link-2.12.zip /tmp/pelican_xpi/pelican_down_link-2.12.xpi
```

> **Note:** Release builds of Firefox require signed `.xpi` packages (via [AMO](https://addons.mozilla.org/)) for permanent installation. Unpacked `manifest.json` or unsigned `.xpi` builds are loaded temporarily through `about:debugging`.

### 3. Native Messaging & Bridge setup

The add-on connects to Pelican Down's existing local loopback bridge (`http://127.0.0.1:41777`) and cold-starts the desktop app when closed via stdio Native Messaging (`io.github.myominnoo.pelican_down.link`).

When Pelican Down registers its host (`src/platform.rs`), it writes `native-host-firefox.json` with `"allowed_extensions": ["pelican-down@myominnoo.github.io"]` to:

| OS | Native Messaging manifest location |
| --- | --- |
| Windows | `HKCU\Software\Mozilla\NativeMessagingHosts\io.github.myominnoo.pelican_down.link` |
| macOS | `~/Library/Application Support/Mozilla/NativeMessagingHosts/io.github.myominnoo.pelican_down.link.json` |
| Linux (native) | `~/.mozilla/native-messaging-hosts/io.github.myominnoo.pelican_down.link.json` |
| Linux (Flatpak) | `~/.var/app/org.mozilla.firefox/.mozilla/native-messaging-hosts/io.github.myominnoo.pelican_down.link.json` (when Flatpak Firefox dir exists) |

On Linux, you can also register or remove the manifest manually with the bundled helper:

```sh
# Register (auto-detects pelican-down or pass --bin /path/to/pelican-down)
bash packaging/linux/register-firefox-host.sh

# Remove
bash packaging/linux/register-firefox-host.sh --uninstall
```

> **Note:** Snap Firefox sandboxes do not automatically read `~/.mozilla/native-messaging-hosts/`.

## Configuration

- **Stored locally in Firefox (`storage.local`):**
  - `paused`: temporarily stop automatic download capture in Firefox.
  - `minSize`: skip files smaller than this many bytes (`0` = no limit).
  - `theme`: `system`, `light`, or `dark` override for popup and settings pages.
- **Managed centrally in Pelican Down (read-only snapshot in Settings):**
  - `capture`, `auto_exts`, `skip_sites`, `skip_addrs`, `prevent_key`, `force_key`, `link_menu`, `panels`, `video_ready`, `video_ready_after`, `panel_skip`, `dark`.
- **Desktop-only:** download folders/categories, `max_conn`, proxy mode, speed limits, quotas, queues, schedules, and site logins.

## Privacy & Security

- Zero telemetry (`data_collection_permissions.required: ["none"]`).
- Strict MV3 CSP (`script-src 'self'; object-src 'none'`); zero `eval()`, `innerHTML`, or inline scripts/handlers.
- App bridge validates `Host: 127.0.0.1:41777` and `Origin: moz-extension://`; `POST /add` always requires user confirmation in Pelican Down.
- Tokens and privileged CLI endpoints (`/cli`, `/quit`) are never exposed to the browser extension.
