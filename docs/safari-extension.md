# Pelican Down for Safari

The macOS Safari extension lives in
`build/PelicanDownSafariProbe/Pelican Down Safari Probe/`. This directory contains source code,
despite its historical `build/` name. Xcode's `xcuserdata` and `build/safari-probe-backup/` are local
artifacts and are ignored.

## Build and try it

In Pelican Down, open **Settings > General > Browser extensions** for the Safari setup steps and
the Safari connection/capture status. Safari can also be disabled independently in the browser
capture settings. The macOS disk image contains both **Pelican Down.app** and **Pelican Down for
Safari.app**; install both in Applications and open the Safari app once to register its extension.

1. Install both apps from the macOS disk image. For development, build the desktop app (`cargo build`)
   and run the Safari Xcode project instead.
2. In Safari Settings > Extensions, enable **Pelican Down** and grant website access. For local
   development, follow Apple's [unsigned extension instructions](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension#Configure-Safari-in-macOS-to-run-unsigned-extensions).
3. Open the extension popup. If it asks for authorization, copy the contents of
   `~/Library/Application Support/Pelican Down/token` into the password field and save it.
   Do not include that token in source control, screenshots or bug reports.
4. Reload pages that were open before installing or updating the extension.

For an unsigned compile check for both Mac architectures:

```sh
xcodebuild -project 'build/PelicanDownSafariProbe/Pelican Down Safari Probe/Pelican Down Safari Probe.xcodeproj' \
  -scheme 'Pelican Down Safari Probe' -configuration Release \
  -destination 'generic/platform=macOS' -derivedDataPath /tmp/pelican-down-safari \
  CODE_SIGNING_ALLOWED=NO 'ARCHS=arm64 x86_64' build
```

This verifies compilation; the macOS packaging script builds and signs this containing app for the
selected architecture alongside Pelican Down. The packaged bundle identifiers are
`io.github.myominnoo.pelican-down.safari` and
`io.github.myominnoo.pelican-down.safari.extension`. Switching from the earlier local probe build
requires entering the authorization token again. The extension version is independent of the
desktop release version.

## Behavior compared with Chrome

| Feature | Safari behavior |
| --- | --- |
| Popup and media panel | Uses the existing Chrome layout, labels, icons and download choices. |
| Network media detection | Observes media responses on Safari 18+, including files used by blob-backed players. Filters small assets and stream fragments. Full response-header options require Safari 18.4+. |
| HLS quality variants | Expands observed master playlists into quality choices, with file sizes where known and warnings for video-only variants. Falls back to the original playlist if it cannot expand it. |
| Embedded media and live updates | Aggregates DOM and network media across frames. Updates the open popup and media menu as formats arrive, retaining each frame's referring page. |
| Browser session cache | Remembers detected media across background-worker restarts using session storage. Earlier Safari versions fall back to memory. Clears stale data on navigation and tab close. |
| Right-click menu | One **Download with Pelican Down** entry for pages, frames, links, images, video, audio and selected links. A page gathers its links, matching Chrome. |
| Individual downloads | Sends the target URL, referring page, user agent and cookies exposed by Safari for the target URL. The desktop app asks for confirmation. |
| Page and selection links | Deduplicates and caps requests at 2,000 links. Cookies from different sites are not combined into a batch. |
| Settings | Refreshes theme, panel visibility, site exclusions, prefetch and menu preferences every 15 seconds while the page is open. |
| Video helper | Wakes the app on demand and polls its existing helper for formats and subtitles. |
| Web components | Finds players inside open shadow roots, with bounded discovery every four seconds. |
| Fullscreen | Reattaches the media panel inside fullscreen player containers. Safari's native video fullscreen UI is separate. |
| Keyboard | Supports arrows, Home, End and Escape in the format menu, and focuses choices when opened from the keyboard. |
| Existing tabs | Reinjects the content script into permitted open tabs on installation, update and browser startup. |
| Automatic browser downloads | Safari lacks Chrome's `downloads` API. Optional **Capture file links** handles eligible link clicks before navigation; its pause switch is functional. Downloads already running in Safari cannot be taken over. |

Safari 18 and newer support `cookies.getAll`; older supported Safari versions omit HTTP-only
cookies and only expose the default cookie store. Website permissions and Safari's cookie policies
still apply. See [MDN's cookie compatibility data](https://github.com/mdn/browser-compat-data/blob/main/webextensions/api/cookies.json)
and [Apple's extension compatibility guidance](https://developer.apple.com/documentation/safariservices/assessing-your-safari-web-extension-s-browser-compatibility).

See the [Safari limitations and workarounds](safari-limitations.md) for the full comparison,
how to enable file-link capture, and cases that must remain in Safari. Individual downloads now
use the source tab's cookie store when available; private downloads never use an unidentified
or legacy default store as a fallback.

The network observer uses Safari's nonblocking `webRequest` API; it does not intercept downloads.
Manifest v3 network observation needs Safari 18 or newer, and response-header options are fully
supported from 18.4. Earlier versions retain DOM media detection and the video helper. See
[MDN's webRequest compatibility data](https://github.com/mdn/browser-compat-data/blob/main/webextensions/api/webRequest.json).

## Regression checks

Use Node.js 24:

```sh
npm ci --prefix tests/safari --ignore-scripts
npm test --prefix tests/safari
cargo build
cargo test
```

The JavaScript tests simulate page DOM and extension APIs. They cover message replies, source
labels, stream filtering, settings refresh, player changes, exclusions, shadow roots, fullscreen,
script cleanup, context-menu routing, cookies, authorization failures and batch limits.
They also check network media classification, HLS expansion, frame aggregation, live popup updates,
keyboard navigation, session caching and cancellation of playlist results after navigation.
CI runs these alongside the existing Windows and Linux Rust checks. The DOM tests do not replace testing
Safari's permissions, native messaging, application launch and actual downloads.

Before distribution, test those flows in Safari on both Mac architectures, including a signed-in
site, a selected-link batch, an embedded player, a single-page video site, and app start/stop.
The release packaging includes and signs both apps in the macOS disk image. For notarized
distribution, provide a Developer ID signing identity and the Apple notarization credentials
documented in `packaging/macos/package.sh`.

## Review results

Reviewed all five Safari commits after `43965b7` against `browser-addon/`, excluding local backups
and Xcode user state. The user requested behavior similar to the Chrome extension.

- Standards: removed unused Chromium script copies from the Safari bundle, ignored local artifacts,
  aligned visible product naming, and made Swift handler concurrency explicit with checked `Sendable`
  conformance. The probe identifiers and separate packaging remain development scaffolding.
- Chrome parity: fixed the popup's missing Promise response, expanded context menus and link batches,
  added target cookie forwarding and visible submission errors, refreshed app preferences, corrected
  wildcard exclusions and alternate-source labels, preserved unknown filenames, routed declared HLS/DASH
  streams to the helper, fixed permanent error spinners, discovered shadow-root players, handled fullscreen
  containers and cleaned up old listeners, timers and menus when players or scripts change.
- Compatibility: lowered the containing app's accidental macOS 27.2 deployment floor to match the
  extension's macOS 12.0 target. Compilation against the current SDK does not prove runtime compatibility
  on every older OS version.
