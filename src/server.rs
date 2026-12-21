//! Local link for the browser add-on and for command lines of a second start.
//! Only this computer can reach it, web pages are refused, and unattended
//! downloads need the private token stored with the person's settings.
use crate::engine::{Engine, Ev, Incoming};
use crate::{model::*, platform};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::Arc;
use std::time::Duration;

/// 41777; only tests change it, to run beside the person's own copy.
fn port() -> u16 {
    std::env::var("PELICAN_DOWN_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(41777)
}

/// When this program file was built, to tell a newer copy from an older one.
fn build() -> u64 {
    static B: std::sync::OnceLock<u64> = std::sync::OnceLock::new();
    *B.get_or_init(|| {
        let m = std::env::current_exe().and_then(|p| p.metadata()).and_then(|m| m.modified()).ok();
        m.and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0)
    })
}

/// Version of the browser add-on that belongs to this program.
pub fn addon_version() -> String {
    let m: serde_json::Value = serde_json::from_str(include_str!("../browser-addon/manifest.json")).unwrap_or_default();
    m["version"].as_str().unwrap_or("").to_string()
}

/// Browser and add-on version seen last.
pub static SEEN: std::sync::Mutex<Option<(String, String)>> = std::sync::Mutex::new(None);

/// Another download manager's add-on that is switched on in the same browser.
pub static RIVAL: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());
/// Sites that never get the video bar.
const PANEL_SKIP: &str = "*.gstatic.com media.tenor.co media*.giphy.com";

fn running() -> bool {
    ask("GET /ping").is_some_and(|r| r.contains("pelican-down-ok"))
}
/// The browser starts the program this way to reach it while it's closed: one
/// message in, one answer out, each after its length.
pub fn native_host() {
    let mut len = [0u8; 4];
    let (mut i, mut o) = (std::io::stdin(), std::io::stdout());
    if let Err(e) = i.read_exact(&mut len) {
        platform::bridge_log("native-host", "read_len", "error", &e.to_string());
        return;
    }
    let n = u32::from_le_bytes(len);
    if n > 4096 {
        platform::bridge_log("native-host", "read_len", "error", &format!("oversize len={n}"));
        return;
    }
    let mut b = vec![0u8; n as usize];
    if let Err(e) = i.read_exact(&mut b) {
        platform::bridge_log("native-host", "read_body", "error", &e.to_string());
        return;
    }
    let cmd = serde_json::from_slice::<serde_json::Value>(&b)
        .ok()
        .and_then(|j| j["cmd"].as_str().map(String::from))
        .unwrap_or_default();
    let mut ok = running();
    platform::bridge_log("native-host", "request", if ok { "already_running" } else { "received" }, &format!("cmd={cmd}"));
    if !ok && cmd == "start" {
        match platform::start_hidden() {
            Ok(_pid) => {
                for step in 0..40 {
                    std::thread::sleep(Duration::from_millis(150));
                    ok = running();
                    if ok {
                        platform::bridge_log("native-host", "wait_ready", "ok", &format!("polls={}", step + 1));
                        break;
                    }
                }
                if !ok {
                    platform::bridge_log("native-host", "wait_ready", "timeout", "port_not_ready_after_6s");
                }
            }
            Err(_) => {
                ok = false;
            }
        }
    }
    platform::bridge_log("native-host", "reply", if ok { "ok" } else { "error" }, &format!("cmd={cmd} ok={ok}"));
    let r = serde_json::json!({ "ok": ok }).to_string();
    let _ = o.write_all(&(r.len() as u32).to_le_bytes()).and_then(|_| o.write_all(r.as_bytes())).and_then(|_| o.flush());
}

fn ask(head: &str) -> Option<String> {
    let mut s = TcpStream::connect(("127.0.0.1", port())).ok()?;
    s.set_read_timeout(Some(Duration::from_secs(3))).ok()?;
    write!(s, "{head} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n", port()).ok()?;
    if head.starts_with("POST") {
        let token = std::fs::read_to_string(platform::data_dir().join("token")).unwrap_or_default();
        write!(s, "X-Token: {token}\r\nContent-Length: 0\r\n").ok()?;
    }
    write!(s, "\r\n").ok()?;
    let mut r = String::new();
    let _ = s.read_to_string(&mut r);
    Some(r)
}

/// A copy left running beside the clock would answer for this one, so an older
/// one is closed first, after asking.
pub fn replace_older() {
    let mine = build();
    let Some(r) = ask("GET /ping") else { return };
    let Some(j) = r.split("\r\n\r\n").nth(1).and_then(|b| serde_json::from_str::<serde_json::Value>(b).ok()) else { return };
    if j["app"] != "pelican-down-ok" {
        return;
    }
    let theirs = j["build"].as_u64();
    if theirs.unwrap_or(0) >= mine {
        return;
    }
    let yes = rfd::MessageDialog::new()
        .set_title("Pelican Down")
        .set_description("An older copy of Pelican Down is open. Close it and use this copy? You can start the downloads again.")
        .set_buttons(rfd::MessageButtons::YesNo)
        .show();
    if yes != rfd::MessageDialogResult::Yes {
        return;
    }
    if theirs.is_some() {
        ask("POST /quit");
    } else {
        platform::close_other_copies(); // copies this old can't be asked
    }
    for _ in 0..50 {
        if TcpStream::connect(("127.0.0.1", port())).is_err() {
            break;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    // let it finish saving
    std::thread::sleep(Duration::from_millis(500));
}

/// Asks a running copy to save and end. False when it stays.
pub fn close_running() -> bool {
    match ask("GET /ping") {
        Some(r) if r.contains("pelican-down-ok") => {}
        _ => return true,
    }
    ask("POST /quit");
    for _ in 0..50 {
        if TcpStream::connect(("127.0.0.1", port())).is_err() {
            std::thread::sleep(Duration::from_millis(300));
            return true;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    false
}

pub fn parse_args(a: &[String]) -> Incoming {
    let mut i = Incoming::default();
    let mut it = a.iter();
    while let Some(x) = it.next() {
        match x.to_lowercase().as_str() {
            "/d" => i.url = it.next().cloned().unwrap_or_default(),
            "/p" => i.dir = it.next().cloned().unwrap_or_default(),
            "/f" => i.filename = it.next().cloned().unwrap_or_default(),
            "/n" => i.silent = true,
            "/a" => i.add_only = true,
            "/s" => i.start_queue = true,
            "/q" => i.quit_after = true,
            "/h" => i.hangup_after = true,
            _ if is_link(x) => i.url = x.clone(),
            _ => {}
        }
    }
    i.show = i.url.is_empty() && !i.start_queue;
    i
}

/// Hands the command line to the copy already running.
pub fn forward(token: &str, i: &Incoming) -> bool {
    let Ok(mut s) = TcpStream::connect(("127.0.0.1", port())) else { return false };
    let _ = s.set_read_timeout(Some(Duration::from_secs(3)));
    let b = serde_json::to_string(i).unwrap_or_default();
    let _ = write!(s, "POST /cli HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nX-Token: {token}\r\nContent-Length: {}\r\n\r\n{b}", port(), b.len());
    let mut r = String::new();
    let _ = s.read_to_string(&mut r);
    r.contains("pelican-down-ok")
}

pub fn start(e: &Arc<Engine>) -> bool {
    let Ok(l) = TcpListener::bind(("127.0.0.1", port())) else { return false };
    build();
    let e = e.clone();
    std::thread::spawn(move || {
        for s in l.incoming().flatten() {
            let e = e.clone();
            std::thread::spawn(move || {
                let _ = handle(&e, s);
            });
        }
    });
    true
}

fn parse_incoming(raw: &[u8]) -> Result<Incoming, serde_json::Error> {
    let mut v: serde_json::Value = serde_json::from_slice(raw)?;
    if let serde_json::Value::Object(ref mut m) = v {
        m.retain(|_, val| !val.is_null());
    }
    serde_json::from_value(v)
}

fn handle(e: &Arc<Engine>, mut s: TcpStream) -> std::io::Result<()> {
    s.set_read_timeout(Some(Duration::from_secs(3)))?;
    let mut buf = vec![];
    let mut b = [0u8; 4096];
    let cut = loop {
        let n = s.read(&mut b)?;
        if n == 0 || buf.len() > 65536 {
            return Ok(());
        }
        buf.extend_from_slice(&b[..n]);
        if let Some(p) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break p + 4;
        }
    };
    let head = String::from_utf8_lossy(&buf[..cut]).to_string();
    let get = |n: &str| {
        head.lines().skip(1).find_map(|l| l.split_once(':').filter(|(k, _)| k.trim().eq_ignore_ascii_case(n)).map(|(_, v)| v.trim().to_string())).unwrap_or_default()
    };
    let len: usize = get("content-length").parse().unwrap_or(0);
    if len > 1 << 20 {
        platform::bridge_log("http-bridge", "request", "413", &format!("oversize content-length={len}"));
        return reply(&mut s, 413, "{}");
    }
    while buf.len() < cut + len {
        let n = s.read(&mut b)?;
        if n == 0 {
            return Ok(());
        }
        buf.extend_from_slice(&b[..n]);
    }
    let line = head.lines().next().unwrap_or("").to_string();
    let host = get("host");
    if host != format!("127.0.0.1:{}", port()) {
        platform::bridge_log("http-bridge", "request", "403", &format!("bad host={host}"));
        return reply(&mut s, 403, "{}");
    }
    let origin = get("origin");
    let ext = origin.starts_with("chrome-extension://") || origin.starts_with("moz-extension://");
    let body = parse_incoming(&buf[cut..cut + len]);
    if line.starts_with("GET /ping ") {
        let o = e.opts();
        let ua = get("user-agent");
        let me = if ua.contains("Firefox/") { "Mozilla Firefox" } else if ua.contains("Edg/") { "Microsoft Edge" } else if ua.contains("OPR/") { "Opera" } else if ua.contains("Chrome/") { "Google Chrome" } else { "Other Chromium browsers" };
        let on = o.browser_capture && o.browsers.iter().find(|b| b.0 == me).map(|b| b.1).unwrap_or(true);
        let v = get("x-pelican-down-addon");
        let old = v.is_empty() && (ua.contains("Chrome/") || ua.contains("Firefox/")) && (ext || get("sec-fetch-site") == "none");
        if (!v.is_empty() || old) && v.len() < 20 {
            let v = if old { "1.0".to_string() } else { v };
            *RIVAL.lock().unwrap() = percent_encoding::percent_decode_str(&get("x-pelican-down-rival")).decode_utf8_lossy().chars().take(80).collect();
            *SEEN.lock().unwrap() = Some((me.to_string(), v.clone()));
            // add-ons never reload themselves: a browser may leave them switched off
            let stale = v != addon_version();
            static TOLD: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
            if stale && !TOLD.swap(true, std::sync::atomic::Ordering::Relaxed) {
                let msg = if me == "Mozilla Firefox" {
                    format!("{me} uses an old add-on.\n1. Open about:addons (or about:debugging) and reload Pelican Down.\n2. Reload your web page.")
                } else {
                    format!("{me} uses an old add-on.\n1. Open its extensions page.\n2. Press the round arrow on the Pelican Down card.\n3. Reload your web page.")
                };
                e.push(Ev::Note(msg));
                platform::show(true);
            }
        }
        let j = serde_json::json!({"app":"pelican-down-ok","build":build(),"addon_ready":addon_version(),"seen":SEEN.lock().unwrap().clone(),"prevent":o.prevent_key,"force":o.force_key,"menu":o.link_menu,"panels":o.panels,"prefetch":o.video_ready,"prefetch_after":o.video_ready_after,"dark":o.dark,"capture":on,"exts":o.auto_exts,"addrs":o.skip_addrs,"skip":o.skip_sites,"panel_skip":PANEL_SKIP});
        return reply(&mut s, 200, &j.to_string());
    }
    let cli = line.starts_with("POST /cli ") && origin.is_empty() && !e.token.is_empty() && get("x-token") == e.token;
    if line.starts_with("POST /quit ") && origin.is_empty() && !e.token.is_empty() && get("x-token") == e.token {
        reply(&mut s, 200, r#"{"app":"pelican-down-ok"}"#)?;
        e.exit();
    }
    if line.starts_with("POST /video ") && ext {
        let page = body.map(|i| i.url).unwrap_or_default();
        if !page.starts_with("http") || !is_link(&page) {
            platform::bridge_log("http-bridge", "video", "400", &format!("invalid url={}", platform::sanitize_url_for_log(&page)));
            return reply(&mut s, 400, "{}");
        }
        return reply(&mut s, 200, &crate::video::list(e, &page).to_string());
    }
    if !(cli || line.starts_with("POST /add ") && ext) {
        platform::bridge_log("http-bridge", "request", "403", &format!("denied line={line} origin={origin}"));
        return reply(&mut s, 403, "{}");
    }
    match body {
        Ok(mut i) => {
            if !cli {
                // the add-on can only suggest a download; the person confirms it
                i = Incoming { url: i.url, referer: i.referer, cookies: i.cookies, ua: i.ua, filename: i.filename, links: i.links, front: true, ..Default::default() };
                i.links.retain(|l| is_link(l));
                i.links.truncate(2000);
                if !i.links.is_empty() {
                    let count = i.links.len();
                    platform::bridge_log("http-bridge", "add", "200", &format!("origin={origin} links_count={count}"));
                    e.push(Ev::Links(i.links));
                    platform::show(true);
                    return reply(&mut s, 200, r#"{"app":"pelican-down-ok"}"#);
                }
                if !is_link(&i.url) {
                    platform::bridge_log("http-bridge", "add", "400", &format!("invalid url={}", platform::sanitize_url_for_log(&i.url)));
                    return reply(&mut s, 400, "{}");
                }
            }
            platform::bridge_log(
                "http-bridge",
                if cli { "cli" } else { "add" },
                "200",
                &format!(
                    "url={} filename={} has_cookies={} has_referer={} links_count={}",
                    platform::sanitize_url_for_log(&i.url),
                    i.filename,
                    !i.cookies.is_empty(),
                    !i.referer.is_empty(),
                    i.links.len()
                ),
            );
            accept(e, i);
            reply(&mut s, 200, r#"{"app":"pelican-down-ok"}"#)
        }
        Err(err) => {
            platform::bridge_log("http-bridge", "add", "400", &format!("json_error={err} len={len}"));
            reply(&mut s, 400, "{}")
        }
    }
}
fn reply(s: &mut TcpStream, code: u16, body: &str) -> std::io::Result<()> {
    write!(s, "HTTP/1.1 {code} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len())
}

pub fn accept(e: &Arc<Engine>, i: Incoming) {
    let main = e.state().queues.first().map(|q| q.name.clone()).unwrap_or_default();
    if is_link(&i.url) {
        if i.silent || i.add_only {
            let id = e.add(Item {
                url: i.url.clone(),
                name: i.filename.clone(),
                dir: i.dir.clone().into(),
                queue: i.add_only.then(|| main.clone()),
                exit_after: i.quit_after,
                ..Default::default()
            });
            if !i.add_only {
                e.start(id);
            }
        } else {
            e.push(Ev::Add(i.clone()));
            platform::show(true);
        }
    }
    if i.start_queue {
        e.start_queue(&main);
    }
    if i.hangup_after {
        if let Some(q) = e.state().queues.first_mut() {
            q.hangup = true;
        }
    }
    if i.show {
        platform::show(true);
        e.push(Ev::Show);
    }
}
