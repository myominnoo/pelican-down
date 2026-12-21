//! Batch, properties, site files and drop target windows.
use super::*;
use crate::look::{bar, button, button_if, caption, card, fact, foot, primary, quiet, row, seg, strong, switch_row, table};
use std::path::Path;

impl App {
    pub(super) fn add_box(&mut self, ui: &mut Ui, url: &mut String, auth: &mut bool, user: &mut String, pass: &mut String) -> bool {
        let mut keep = true;
        let mut go = false;
        card(ui, |ui| {
            ui.horizontal(|ui| {
                lab(ui, "Address");
                go = address(ui, url, self.opts.history.iter());
            });
            auth_box(ui, auth, user, pass);
        });
        let ok = is_link(url);
        foot(ui, |ui| {
            if primary(ui, ok, "Add") || (go && ok) {
                let u = url.trim().to_string();
                self.opts.history.retain(|h| h != &u);
                self.opts.history.insert(0, u.clone());
                self.opts.history.truncate(15);
                self.save_opts();
                if *auth {
                    self.begin_info(Incoming { url: u, ..Default::default() }, user, pass);
                } else {
                    self.begin_add(u, None);
                }
                keep = false;
            }
            if button(ui, "Cancel") {
                keep = false;
            }
        });
        keep
    }

    pub(super) fn batch(&mut self, ui: &mut Ui, d: &mut BatchD) -> bool {
        quiet(ui, "Add files with numbers in their names. Put * where the number is.");
        card(ui, |ui| {
            ui.horizontal(|ui| {
                lab(ui, "Address");
                address(ui, &mut d.url, self.opts.history.iter().filter(|h| h.contains('*')));
            });
            quiet(ui, "Example: http://www.example.com/pictures/img*.jpg");
            row(ui, "Replace * with", 180.0, |ui| seg(ui, &mut d.letters, &[(false, "Numbers"), (true, "Letters")]));
            ui.horizontal(|ui| {
                lab(ui, "From");
                ui.add(edit(&mut d.from).desired_width(50.0));
                ui.label("to");
                ui.add(edit(&mut d.to).desired_width(50.0));
                ui.add_space(12.0);
                ui.add_enabled_ui(!d.letters, |ui| {
                    ui.label("Digits");
                    ui.add(DragValue::new(&mut d.width).range(1..=8));
                });
            });
            auth_box(ui, &mut d.auth, &mut d.user, &mut d.pass);
        });
        let key = (d.url.clone(), d.letters, d.from.clone(), d.to.clone(), d.width);
        if d.made.0 != key {
            d.made.1 = grabber::expand(&d.url, d.letters, &d.from, &d.to, d.width);
            d.made.0 = key;
        }
        let v = &d.made.1;
        let ok = d.url.contains('*') && v.first().is_some_and(|u| is_link(u));
        card(ui, |ui| {
            for (t, x) in [("First", v.first()), ("Second", v.get(1)), ("Last", v.last())] {
                ui.horizontal(|ui| {
                    lab(ui, t);
                    ui.add(Label::new(x.filter(|_| ok).map_or("", |x| x.as_str())).truncate());
                });
            }
        });
        let mut keep = true;
        foot(ui, |ui| {
            if primary(ui, ok, "Next") {
                let mut k = Kind::links(v.clone());
                if let (Kind::Links(l), true) = (&mut k, d.auth) {
                    l.user = d.user.clone();
                    l.pass = d.pass.clone();
                }
                self.open(k);
                keep = false;
            }
            if button(ui, "Cancel") {
                keep = false;
            }
            if ok {
                quiet(ui, format!("{} files", v.len()));
            }
        });
        keep
    }

    pub(super) fn links(&mut self, ui: &mut Ui, d: &mut LinksD) -> bool {
        let mut keep = true;
        if d.rows.is_empty() {
            ui.label("No addresses found.");
            foot(ui, |ui| keep = !primary(ui, true, "Close"));
            return keep;
        }
        card(ui, |ui| {
            let mut cats = vec![AUTO.to_string()];
            cats.extend(self.cat_names());
            combo(ui, "lc", "Type", &mut d.cat, &cats);
            let mut qs = vec![NO_QUEUE.to_string()];
            qs.extend(self.queue_names());
            if d.queue.is_empty() {
                d.queue = qs.get(1).cloned().unwrap_or_default();
            }
            if self.opts.queue_panel {
                combo(ui, "lq", "Queue", &mut d.queue, &qs);
            } else {
                d.queue = NO_QUEUE.into();
            }
            switch_row(ui, &mut d.start, "Start now");
        });
        ui.horizontal(|ui| {
            check_all(ui, |on| d.rows.iter_mut().for_each(|r| r.1 = on));
            if ui.add(edit(&mut d.ext).hint_text("Only these types: zip pdf").desired_width(f32::INFINITY)).changed() {
                for r in &mut d.rows {
                    r.1 = d.ext.trim().is_empty() || ext_in(&name_from_url(&r.0), &d.ext);
                }
            }
        });
        let h = (ui.max_rect().height().min(420.0) - 190.0).max(150.0);
        card(ui, |ui| {
            ScrollArea::vertical().id_salt("links").max_height(h).min_scrolled_height(h).auto_shrink(false).show_rows(ui, 20.0, d.rows.len(), |ui, rg| {
                for r in &mut d.rows[rg] {
                    ui.add(Checkbox::new(&mut r.1, r.0.as_str()));
                }
            });
        });
        let n = d.rows.iter().filter(|r| r.1).count();
        foot(ui, |ui| {
            if primary(ui, n > 0, &format!("Add {n}")) {
                let q = none_or(&d.queue);
                for (u, _) in d.rows.iter().filter(|r| r.1) {
                    let mut i = Item { url: u.clone(), queue: q.clone(), user: d.user.clone(), pass: Secret(d.pass.clone()), ..Default::default() };
                    if d.cat != AUTO {
                        i.category = d.cat.clone();
                        i.dir = self.opts.dir_for(&d.cat);
                    }
                    let id = self.e.add(i);
                    if q.is_none() && d.start {
                        self.e.start(id);
                    }
                }
                if let (Some(q), true) = (q, d.start) {
                    self.e.start_queue(&q);
                }
                keep = false;
            }
            if button(ui, "Cancel") {
                keep = false;
            }
        });
        keep
    }

    pub(super) fn props(&mut self, ui: &mut Ui, i: &mut Item) -> bool {
        let Some(cur) = self.e.state().get(i.id).cloned() else { return false };
        card(ui, |ui| {
            ui.horizontal(|ui| {
                crate::chrome::tile(ui, &cur.category, 36.0);
                ui.vertical(|ui| {
                    ui.add(Label::new(strong(&cur.name, look::size(ui, look::CARD))).truncate()).on_hover_text(&cur.name);
                    let (t, c) = crate::chrome::state_word(ui, cur.status);
                    crate::look::chip(ui, t, c);
                });
            });
            let size = cur.size.map(|s| format!("{} ({s} bytes)", fmt_size(s))).unwrap_or("Unknown".into());
            let got = cur.percent().filter(|_| cur.status != Status::Complete).map(|p| format!("{:.2}%", p * 100.0)).unwrap_or_default();
            for (a, b) in [("Type", cur.category.clone()), ("Size", size), ("Progress", got), ("Added", fmt_date(cur.added)), ("Last try", fmt_date(cur.last_try))] {
                if !b.is_empty() {
                    fact(ui, a, &b);
                }
            }
            if cur.status == Status::Error {
                let c = crate::look::pal(ui).bad;
                ui.add(Label::new(RichText::new(&cur.error).color(c)).wrap());
            }
        });
        let idle = cur.status != Status::Running;
        card(ui, |ui| {
            ui.add_enabled_ui(idle, |ui| {
                field(ui, "Address", &mut i.url);
                field(ui, "Page", &mut i.referer);
                field(ui, "Note", &mut i.desc);
                field(ui, "User", &mut i.user);
                secret(ui, "Password", &mut i.pass.0);
                let mut q = i.queue.clone().unwrap_or(NO_QUEUE.into());
                let mut qs = vec![NO_QUEUE.to_string()];
                qs.extend(self.queue_names());
                if combo(ui, "pq", "Queue", &mut q, &qs) {
                    i.queue = none_or(&q);
                }
            });
            quiet(ui, if idle { "If the address expires, enter the new address. The download continues." } else { "Stop the download to edit it." });
        });
        let mut keep = true;
        foot(ui, |ui| {
            if primary(ui, idle && is_link(&i.url), "Save") {
                if let Some(x) = self.e.state().item(i.id) {
                    if x.url != i.url {
                        // a fresh link may carry different markers
                        x.etag.clear();
                        x.modified.clear();
                    }
                    x.url = i.url.trim().into();
                    x.referer = i.referer.clone();
                    x.desc = i.desc.clone();
                    x.user = i.user.clone();
                    x.pass = i.pass.clone();
                    x.queue = i.queue.clone();
                }
                self.e.save();
                keep = false;
            }
            if button(ui, "Cancel") {
                keep = false;
            }
            if button(ui, "Open folder") {
                platform::open(&cur.dir);
            }
        });
        keep
    }

    pub(super) fn grab(&mut self, ui: &mut Ui, d: &mut GrabD) -> bool {
        let mut keep = true;
        let ok = is_link(&d.p.start) && d.p.start.trim().starts_with("http");
        ui.horizontal(|ui| {
            let mut to = d.step;
            if seg(ui, &mut to, &[(0, "1 Page"), (1, "2 Folder"), (2, "3 Search"), (3, "4 Files")]) && (ok || to == 0) {
                self.grab_step(d, to);
            }
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                if button(ui, "Help") {
                    self.open(Kind::Note("Pelican Down reads the start page and the pages it links to.\nIt lists the files of the types you select.\nIt downloads the files you check.".into()));
                }
                if button(ui, "New") {
                    if let Some(c) = &d.crawl {
                        c.stop.store(true, Ordering::SeqCst);
                    }
                    let n = self.e.state().grabs.len() + 1;
                    if let Kind::Grab(g) = Kind::grab(GrabProject { name: format!("Project {n}"), ..Default::default() }, None) {
                        *d = *g;
                    }
                }
            });
        });
        ui.add_space(4.0);
        let p = &mut d.p;
        match d.step {
            0 => {
                card(ui, |ui| {
                    field(ui, "Project", &mut p.name);
                    field(ui, "Start page", &mut p.start);
                    let list = [
                        ("Pictures", "jpg jpeg png gif webp bmp"),
                        ("Videos", "mp4 webm mkv avi mov flv"),
                        ("Music", "mp3 m4a ogg wav flac"),
                        ("Documents", "pdf doc docx xls xlsx ppt pptx epub"),
                        ("Archives", "zip rar 7z gz tar"),
                    ];
                    let cur = list.iter().find(|x| x.1 == p.exts).map_or("Custom", |x| x.0);
                    ui.horizontal(|ui| {
                        lab(ui, "Get");
                        ComboBox::from_id_salt("tpl").selected_text(cur).width(190.0).show_ui(ui, |ui| {
                            for (n, e) in list {
                                ui.selectable_value(&mut p.exts, e.to_string(), n);
                            }
                        });
                    });
                });
                card(ui, |ui| {
                    if switch_row(ui, &mut d.auth, "Sign in") && !d.auth {
                        p.user.clear();
                        p.pass.0.clear();
                    }
                    ui.add_enabled_ui(d.auth, |ui| {
                        field(ui, "User", &mut p.user);
                        secret(ui, "Password", &mut p.pass.0);
                    });
                    switch_row(ui, &mut d.adv, "More");
                    if d.adv {
                        secret(ui, "Sign-in cookies", &mut p.cookies.0);
                        field(ui, "Sign-out pages", &mut p.logout);
                    }
                });
            }
            1 => card(ui, |ui| {
                ui.add_enabled_ui(!p.by_category, |ui| path_field(ui, "Folder", &mut p.dir));
                switch_row(ui, &mut p.by_category, "Use the folder for each type");
            }),
            2 => card(ui, |ui| {
                row(ui, "Levels of links", 80.0, |ui| ui.add(DragValue::new(&mut p.depth).range(0..=10)));
                row(ui, "Maximum pages", 80.0, |ui| ui.add(DragValue::new(&mut p.max_pages).range(1..=5000)));
                switch_row(ui, &mut p.external, "Read other sites");
                field(ui, "File types", &mut p.exts);
                field(ui, "Only with words", &mut p.include_path);
                field(ui, "Never with words", &mut p.exclude);
            }),
            _ => {
                let running = d.crawl.as_ref().is_some_and(|c| !c.done.load(Ordering::SeqCst));
                if let Some(c) = &d.crawl {
                    // the search lists each address once
                    p.found.append(&mut c.found.lock().unwrap());
                    let now = c.now.lock().unwrap().clone();
                    quiet(ui, format!("{} pages, {} files", c.pages.load(Ordering::Relaxed), p.found.len()));
                    ui.add(Label::new(now).truncate());
                }
                ui.horizontal(|ui| {
                    if running {
                        if let (true, Some(c)) = (button(ui, "Stop"), &d.crawl) {
                            c.stop.store(true, Ordering::SeqCst);
                        }
                    } else if button(ui, "Search") {
                        p.found.clear();
                        d.crawl = Some(grabber::crawl(&self.e, p.clone()));
                    }
                    check_all(ui, |on| p.found.iter_mut().for_each(|f| f.pick = on));
                });
                card(ui, |ui| {
                    ScrollArea::vertical().id_salt("gf").max_height(170.0).min_scrolled_height(170.0).auto_shrink(false).show_rows(ui, 20.0, p.found.len(), |ui, r| {
                        for f in &mut p.found[r] {
                            ui.checkbox(&mut f.pick, f.url.as_str()).on_hover_text(format!("On {}", f.page));
                        }
                    });
                });
                let mut qs = vec![NO_QUEUE.to_string()];
                qs.extend(self.queue_names());
                if d.queue.is_empty() {
                    d.queue = qs.get(1).cloned().unwrap_or_default();
                }
                combo(ui, "gq", "Queue", &mut d.queue, &qs);
            }
        }
        foot(ui, |ui| {
            if d.step < 3 {
                if primary(ui, ok, "Next") {
                    self.grab_step(d, d.step + 1);
                }
            } else {
                let n = d.p.found.iter().filter(|f| f.pick).count();
                if primary(ui, n > 0, &format!("Download {n}")) {
                    self.grab_add(d);
                    keep = false;
                }
            }
            if button_if(ui, d.step > 0, "Back") {
                d.step -= 1;
            }
            if button_if(ui, ok, "Save project") {
                self.save_grab(d);
            }
        });
        keep
    }
    fn grab_step(&mut self, d: &mut GrabD, to: usize) {
        d.step = to;
        if to == 3 && d.crawl.is_none() && d.p.found.is_empty() {
            d.crawl = Some(grabber::crawl(&self.e, d.p.clone()));
        }
    }
    fn grab_add(&mut self, d: &mut GrabD) {
        let q = none_or(&d.queue);
        let home = host_of(&d.p.start);
        for f in d.p.found.iter().filter(|f| f.pick) {
            let mut i = Item { url: f.url.clone(), referer: f.page.clone(), queue: q.clone(), ..Default::default() };
            if host_of(&f.url) == home {
                i.user = d.p.user.clone();
                i.pass = d.p.pass.clone();
            }
            if !d.p.by_category {
                i.name = name_from_url(&f.url);
                i.category = self.opts.category_for(&i.name, &i.url);
                i.dir = d.p.dir.clone();
            }
            let id = self.e.add(i);
            if q.is_none() {
                self.e.start(id);
            }
        }
        if let Some(q) = q {
            self.e.start_queue(&q);
        }
        self.save_grab(d);
    }
    fn save_grab(&mut self, d: &mut GrabD) {
        {
            let mut s = self.e.state();
            match d.at {
                Some(k) if k < s.grabs.len() => s.grabs[k] = d.p.clone(),
                _ => {
                    s.grabs.push(d.p.clone());
                    d.at = Some(s.grabs.len() - 1);
                }
            }
        }
        self.e.save();
    }

    /// The small always-on-top square that accepts links.
    pub fn drop_window(&mut self, ctx: &Context) {
        let b = ViewportBuilder::default()
            .with_title("Drop target")
            .with_inner_size([56.0, 56.0])
            .with_decorations(false)
            .with_transparent(true)
            .with_always_on_top()
            .with_taskbar(false)
            .with_resizable(false)
            .with_active(false);
        let mut add = false;
        let mut links = vec![];
        ctx.show_viewport_immediate(ViewportId::from_hash_of("drop"), b, |ctx, _| {
            CentralPanel::default().frame(Frame::NONE).show(ctx, |ui| {
                let r = ui.max_rect();
                let resp = ui.interact(r, Id::new("dropr"), Sense::click_and_drag());
                crate::look::mark(ui.painter(), r.shrink(4.0), crate::look::pal(ui));
                if resp.drag_started() {
                    ctx.send_viewport_cmd(ViewportCommand::StartDrag);
                }
                if resp.double_clicked() {
                    add = true;
                }
                resp.on_hover_text("Drop a link file here. Double-click to add a download.");
            });
            for p in ctx.input(|i| i.raw.dropped_files.iter().filter_map(|f| f.path.clone()).collect::<Vec<_>>()) {
                links.extend(links_in(&p));
            }
        });
        if add {
            self.act(crate::ui::Act::Add);
        }
        self.add_links(links);
    }
}

/// The addresses in the first megabyte of a file.
pub fn links_in(p: &Path) -> Vec<String> {
    use std::io::Read;
    let mut b = vec![];
    let _ = std::fs::File::open(p).and_then(|f| f.take(1 << 20).read_to_end(&mut b));
    grabber::find_links(&String::from_utf8_lossy(&b))
}
fn check_all(ui: &mut Ui, mut set: impl FnMut(bool)) {
    if button(ui, "Check all") {
        set(true);
    }
    if button(ui, "Check none") {
        set(false);
    }
}
/// An address box with a list of earlier addresses. True when Enter was pressed.
fn address<'a>(ui: &mut Ui, url: &mut String, old: impl Iterator<Item = &'a String>) -> bool {
    let w = ui.available_width() - 40.0;
    let r = ui.add(edit(url).hint_text("http, https or ftp").desired_width(w - 16.0));
    let enter = r.lost_focus() && ui.input(|i| i.key_pressed(Key::Enter));
    ui.menu_button("\u{25BE}", |ui| {
        let mut any = false;
        for o in old {
            any = true;
            if ui.button(o).clicked() {
                *url = o.clone();
                ui.close_menu();
            }
        }
        if !any {
            quiet(ui, "No addresses");
        }
    });
    enter
}
fn auth_box(ui: &mut Ui, auth: &mut bool, user: &mut String, pass: &mut String) {
    switch_row(ui, auth, "Sign in");
    if *auth {
        field(ui, "User", user);
        secret(ui, "Password", pass);
    }
}

impl App {
    pub(super) fn progress(&mut self, ui: &mut Ui, d: &mut ProgD) -> bool {
        let Some(i) = self.e.state().get(d.id).cloned() else { return false };
        let job = self.e.job(d.id);
        seg(ui, &mut d.tab, &[(0, "Status"), (1, "Speed"), (2, "When done")]);
        match d.tab {
            0 => progress_status(ui, &i, job.as_ref()),
            1 => card(ui, |ui| {
                let mut on = i.limit_kb > 0;
                let mut kb = if on { i.limit_kb } else { 100 };
                let mut ch = switch_row(ui, &mut on, "Limit the speed of this download");
                ch |= row(ui, "Maximum", 130.0, |ui| {
                    quiet(ui, "KB/s");
                    ui.add_enabled(on, DragValue::new(&mut kb).range(1..=10_000_000)).changed()
                });
                if ch {
                    let v = if on { kb } else { 0 };
                    if let Some(x) = self.e.state().item(d.id) {
                        x.limit_kb = v;
                    }
                    if let Some(j) = &job {
                        j.lim.set(v * 1024);
                    }
                }
            }),
            _ => card(ui, |ui| {
                let mut s = self.opts.show_complete;
                if switch_row(ui, &mut s, "Tell me") {
                    self.opts.show_complete = s;
                    self.save_opts();
                }
                let (mut ex, mut sh) = (i.exit_after, i.shutdown_after);
                let a = switch_row(ui, &mut ex, "Exit Pelican Down");
                let b = switch_row(ui, &mut sh, "Shut down the computer");
                if a || b {
                    if let Some(x) = self.e.state().item(d.id) {
                        x.exit_after = ex;
                        x.shutdown_after = sh;
                    }
                }
            }),
        }
        let mut keep = true;
        if d.details {
            card(ui, |ui| connections(ui, &i, job.as_ref()));
        }
        foot(ui, |ui| {
            if job.is_some() {
                if primary(ui, true, "Stop") {
                    self.e.stop(d.id);
                }
            } else if primary(ui, i.status != Status::Complete, "Start") {
                self.e.start(d.id);
            }
            if button(ui, "Cancel") {
                self.e.stop(d.id);
                keep = false;
            }
            if button(ui, if d.details { "Hide details" } else { "Show details" }) {
                d.details = !d.details;
            }
        });
        keep
    }
}
/// Where each connection is in the file.
fn connections(ui: &mut Ui, i: &Item, job: Option<&Arc<Job>>) {
    let pal = crate::look::pal(ui);
    let conns = job.map(|j| j.live.lock().unwrap().conns.clone()).unwrap_or_default();
    caption(ui, &format!("Connections: {}", conns.len()));
    let (r, _) = ui.allocate_exact_size(vec2(ui.available_width(), 14.0), Sense::hover());
    let p = ui.painter();
    p.rect_filled(r, 4.0, pal.sel);
    let segs = job.map(|j| j.live.lock().unwrap().segs.clone()).unwrap_or_else(|| i.segs.clone());
    if let Some(size) = i.size.filter(|s| *s > 0) {
        let x = |v: u64| r.left() + r.width() * (v as f32 / size as f32);
        for s in &segs {
            p.rect_filled(Rect::from_min_max(pos2(x(s.start), r.top()), pos2(x(s.pos), r.bottom())), 0.0, pal.accent);
            p.vline(x(s.start), r.y_range(), Stroke::new(1.0_f32, pal.card));
        }
    }
    let mut none = None;
    table(ui, "conns", 124.0, &[("No.", 0.4), ("Received", 1.0), ("Status", 2.4)], conns.len(), &mut none, |k, c| match c {
        0 => (k + 1).to_string(),
        1 => fmt_size(conns[k].got),
        _ => conns[k].info.clone(),
    });
}
fn progress_status(ui: &mut Ui, i: &Item, job: Option<&Arc<Job>>) {
    let speed = job.map_or(0, |j| j.speed.load(Ordering::Relaxed));
    let (msg, hls) = job
        .map(|j| {
            let l = j.live.lock().unwrap();
            (l.msg.clone(), l.hls)
        })
        .unwrap_or_default();
    let st = match i.status {
        Status::Error => i.error.clone(),
        Status::Running if !msg.is_empty() => msg,
        s => crate::chrome::state_word(ui, s).0.into(),
    };
    let part = i.percent().or(hls.map(|(a, n)| a as f32 / n.max(1) as f32));
    card(ui, |ui| {
        ui.add(Label::new(strong(&i.name, look::size(ui, look::CARD))).truncate()).on_hover_text(&i.url);
        ui.horizontal(|ui| {
            ui.label(strong(part.map_or("\u{2013}".into(), |p| format!("{:.1}%", p * 100.0)), look::size(ui, look::FIGURE)));
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| ui.add(Label::new(st).truncate()));
        });
        bar(ui, part.unwrap_or(0.0), job.is_some());
        for (a, b) in [
            ("Size", i.size.map(fmt_size).unwrap_or("Unknown".into())),
            ("Received", fmt_size(i.done)),
            ("Speed", if job.is_some() { format!("{}/s", fmt_size(speed)) } else { String::new() }),
            ("Time left", i.size.filter(|_| speed > 0).map(|s| fmt_time(s.saturating_sub(i.done) / speed)).unwrap_or_default()),
            ("Can continue", if i.resumable { "Yes" } else if i.size.is_some() && job.is_some() { "No" } else { "Unknown" }.into()),
        ] {
            fact(ui, a, &b);
        }
    });
}

pub(super) fn time_field(ui: &mut Ui, id: &str, s: &mut String) {
    let (mut h, mut m) = s.split_once(':').map(|(a, b)| (a.parse().unwrap_or(0u32), b.parse().unwrap_or(0u32))).unwrap_or((0, 0));
    ui.push_id(id, |ui| {
        ui.allocate_ui_with_layout(vec2(100.0, 26.0), Layout::left_to_right(Align::Center), |ui| {
            let a = ui.add(DragValue::new(&mut h).range(0..=23).custom_formatter(|n, _| format!("{n:02}"))).changed();
            ui.label(":");
            let b = ui.add(DragValue::new(&mut m).range(0..=59).custom_formatter(|n, _| format!("{n:02}"))).changed();
            if a || b {
                *s = format!("{h:02}:{m:02}");
            }
        });
    });
}

/// Brings an add-on folder made earlier up to this version and keeps Firefox host registered.
pub fn refresh_addon() {
    let d = platform::data_dir().join("browser-addon");
    if d.join("manifest.json").exists() {
        let _ = write_addon(&d);
    } else {
        platform::register_firefox_host();
    }
}
pub(super) fn write_addon(d: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(d)?;
    for (n, t) in [
        ("manifest.json", include_str!("../browser-addon/manifest.json")),
        ("background.js", include_str!("../browser-addon/background.js")),
        ("content.js", include_str!("../browser-addon/content.js")),
        ("popup.html", include_str!("../browser-addon/popup.html")),
        ("popup.js", include_str!("../browser-addon/popup.js")),
    ] {
        std::fs::write(d.join(n), t)?;
    }
    for (n, b) in [
        ("icon16.png", include_bytes!("../browser-addon/icon16.png") as &[u8]),
        ("icon32.png", include_bytes!("../browser-addon/icon32.png")),
        ("icon48.png", include_bytes!("../browser-addon/icon48.png")),
        ("icon128.png", include_bytes!("../browser-addon/icon128.png")),
        ("icon256.png", include_bytes!("../browser-addon/icon256.png")),
    ] {
        std::fs::write(d.join(n), b)?;
    }
    platform::register_host(d);
    Ok(())
}
