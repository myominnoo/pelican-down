# Safari limitations and workarounds

Checked against the Chrome extension in `browser-addon/` and current Apple/MDN documentation on
23 December 2026. This extension targets macOS. API support alone does not establish that a flow
works on every website; the native bridge and Safari permissions still need browser smoke testing.

## Comparison

| Chrome feature | Safari limitation | Workaround and status |
| --- | --- | --- |
| Catch arbitrary downloads, pause Safari's copy, then cancel it after the app accepts | No `downloads` API. [MDN compatibility](https://github.com/mdn/browser-compat-data/blob/main/webextensions/api/downloads.json) | **Implemented, partial:** optional file-link capture before navigation, plus manual right-click and media downloads. Cannot take over an already running Safari download. |
| Capture files identified only by their final redirected URL or response filename | Link text and URL do not reliably identify these downloads before navigation | **Available:** right-click a known GET download link, or let Safari handle it. Automatic link capture only uses URL/download-attribute filename types configured in the app. |
| Keep form-generated and one-shot downloads working | Replaying a POST response as a GET can lose form data or consume a one-time URL | **Implemented:** leave forms, inline script handlers, non-HTTP links and handled clicks with Safari. Do not fetch a file merely to guess whether it is a download. Chrome also excludes form responses. |
| Let browser downloads resume on failure | Safari offers no browser download object to resume after a click has been held | **Implemented:** persistent **Continue in Safari** link after rejection or timeout. Explicit user action avoids automatically duplicating a possibly accepted request. |
| Observe network media in an MV3 background worker | Requires Safari 18+, with full response-header options from 18.4. [MDN webRequest data](https://github.com/mdn/browser-compat-data/blob/main/webextensions/api/webRequest.json) | **Implemented:** DOM sources and the video helper remain available on older Safari. A separate MV2/persistent-background legacy build is technically possible, but is not shipped. |
| Retain media while a background worker sleeps | Session storage starts at Safari 16.4. [Apple compatibility](https://developer.apple.com/documentation/safariservices/assessing-your-safari-web-extension-s-browser-compatibility) | **Implemented:** session storage on supported Safari; memory fallback otherwise. Lost observations are rediscovered as playback continues or a player republishes its sources. |
| Pass authenticated download cookies | Safari 14–17 omits HTTP-only cookies and exposes only its default store; Safari 18 improves both. Partition-key access remains unsupported. [MDN cookies data](https://github.com/mdn/browser-compat-data/blob/main/webextensions/api/cookies.json) | **Implemented:** URL-specific cookies from the source tab's store. Private downloads omit cookies when the correct store cannot be established. If authentication still fails, use Safari; newer Safari may improve compatibility. |
| Warn about and disable another download-manager extension | No `management` API. [MDN management data](https://github.com/mdn/browser-compat-data/blob/main/webextensions/api/management.json) | **Manual workaround:** Safari > Settings > Extensions; disable the competing extension there. Pelican Down cannot enumerate or disable it. |
| Show the media bar over any player | Open shadow roots are accessible; closed components and Safari's native fullscreen/Picture in Picture UI are not ordinary document containers | **Implemented:** scan open components, attach inside fullscreen page containers, and offer network-detected media in the toolbar popup. Use the popup or exit native fullscreen for the panel. |
| Load an unpacked directory and register a native helper | Safari packages native messaging inside a containing app | **Implemented:** the Swift bridge talks to the desktop app over authenticated loopback. Local development uses Xcode and Safari's unsigned-extension mode. Signed distribution packaging is still pending. |
| Update through a Chrome-style `update_url` | Safari ignores that manifest field. [Apple compatibility](https://developer.apple.com/documentation/safariservices/assessing-your-safari-web-extension-s-browser-compatibility) | **Release work:** package and sign the containing Safari app, then distribute updates through the selected Safari app distribution channel. |

## Enable the implemented link-capture workaround

1. Build/run the updated containing Safari app, enable **Pelican Down** in Safari Settings > Extensions,
   and grant access to the sites on which it should operate. New permissions may need approval.
2. Open the toolbar popup and turn on **Capture file links**. It is off by default.
3. Keep the desktop app's browser capture enabled. Its configured file extensions, skipped sites,
   skipped addresses, prevent key and force key apply. With the default key settings, Alt leaves
   a link in Safari and Ctrl forces an eligible HTTP(S) link to Pelican Down.
4. Use **Pause: let Safari keep file links** to suspend automatic link handling. Right-click commands
   and manual media buttons continue working while paused.

Capture handles ordinary trusted left-clicks on HTTP(S) anchors with a recognized filename type.
The `download` attribute supplies a filename hint, not proof that the server will return a file.
The force key permits an unknown filename type or an otherwise excluded address, but still honors
pause and the desktop capture switch. Cmd-click, middle-click, other modified clicks, private tabs,
links inside forms and inline JavaScript click handlers retain their Safari behavior.

Only one link handoff is pending at a time; other links keep their normal behavior. If a handoff
is rejected or times out after 15 seconds, the page retains a **Continue in Safari** link with the
original URL, suggested name and target. Check Pelican Down first: a timeout is not proof that the
app rejected the request. The extension does not automatically resubmit it. Other link clicks stay
with Safari until that recovery notice is closed or used.

Capture follows the source tab's cookie store when available. It cannot reproduce arbitrary page
JavaScript, browser-generated request bodies, every authentication mechanism, expiring requests,
or a browser-owned blob. Use Safari when the original browser session is required.

## Alternatives considered

- **Nonblocking webRequest:** useful for discovering media and response metadata. Safari does not
  support the imperative blocking API needed to wait for native acceptance and then cancel the
  original request. [Apple compatibility guidance](https://developer.apple.com/documentation/safariservices/assessing-your-safari-web-extension-s-browser-compatibility)
- **declarativeNetRequest:** Safari supports predefined blocking/redirect rules. Those rules are
  evaluated by the browser rather than an extension callback, so they cannot perform the native
  acknowledgement step. A fixed redirect to an extension-owned handoff page is a possible future
  design for selected GET URLs; it still would not restore general download events, POST responses
  or unknown response filenames. No broad blocking/redirect rules are installed.
  [MDN's declarativeNetRequest comparison](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/declarativeNetRequest#comparison_with_the_webrequest_api)
- **Cancel after observing Content-Disposition:** observation occurs after the request begins,
  and Safari provides no matching download cancellation handle. Starting a second copy in the app
  at that point risks duplicates, so it is not implemented.
- **Fetch every link first:** can consume one-time URLs, add traffic, and differ from the browser's
  real request. File-link capture uses existing settings and filename hints instead.

## Validation and release follow-up

Automated tests simulate eligibility, opt-in/pause updates, private mode, current app exclusions,
cookie-store selection, acknowledgement and persistent recovery UI. They also cover the earlier
media, playlist, frame, cache and keyboard work. Rust and universal Xcode builds check integration.

Before enabling this by default for any release, test real Safari clicks on a public file, a
signed-in download, a server redirect, a scripted/form download, an unavailable native app and a
private tab. Verify that every failed handoff retains a working Safari recovery link and that no
automatic duplicate transfer occurs. Full automatic browser-download takeover remains unavailable.
