// Safari has no downloads API. This policy applies only before a link navigates.
globalThis.pelicanDownSafariCapture = (() => {
  const glob = value => value.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  const extension = value => {
    const name = value.split(/[\\/]/).pop();
    return name.includes(".") ? name.split(".").pop().toLowerCase() : "";
  };
  function allowed(url, filename, force, app, preferences) {
    if (!preferences?.captureLinks || preferences.paused || preferences.private || !app?.capture) return false;
    let parsed;
    try { parsed = new URL(url); } catch { return false; }
    if (!["http:", "https:"].includes(parsed.protocol)) return false;
    if (force) return true;
    const skipped = (app.skip || "").split(/\s+/).filter(Boolean).some(pattern => {
      pattern = pattern.replace(/^\*\./, "").toLowerCase();
      return pattern.includes("*") ? new RegExp(`^${glob(pattern)}$`, "i").test(parsed.hostname)
        : parsed.hostname === pattern || parsed.hostname.endsWith(`.${pattern}`);
    });
    if (skipped || (app.addrs || "").split(/\r?\n/).map(line => line.trim()).filter(Boolean)
      .some(pattern => new RegExp(`^${glob(pattern)}$`).test(url))) return false;
    let path = parsed.pathname;
    try { path = decodeURIComponent(path); } catch { /* Use the encoded filename. */ }
    const ext = extension(filename || "") || extension(path);
    return !!ext && (app.exts || "").toLowerCase().split(/\s+/).some(pattern =>
      pattern && (pattern === ext || pattern.endsWith("*") && ext.startsWith(pattern.slice(0, -1))));
  }

  function choose(anchor, event, app, preferences) {
    if (!anchor || !event.isTrusted || !event.cancelable || event.defaultPrevented || event.button !== 0 || event.metaKey) return null;
    if (anchor.hasAttribute("onclick") || anchor.onclick || anchor.closest("form") ||
        !["", "_self", "_blank"].includes((anchor.target || "").toLowerCase())) return null;
    const keys = [event.altKey && "Alt", event.ctrlKey && "Ctrl", event.shiftKey && "Shift"].filter(Boolean);
    if (keys.includes(app?.prevent) || keys.some(key => key !== app?.force)) return null;
    const force = keys.includes(app?.force);
    const filename = anchor.getAttribute("download") || "";
    if (!allowed(anchor.href, filename, force, app, preferences)) return null;
    return { url: anchor.href, filename, download: anchor.hasAttribute("download"), force, target: anchor.target || "_self" };
  }
  return { allowed, choose };
})();
