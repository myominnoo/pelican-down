//! The main window around the list: top bar, side list, actions, details.
use crate::dialogs::*;
use crate::look::{self, pal, quiet, strong};
use crate::model::*;
use crate::platform;
use crate::ui::{Act, App, View};
use eframe::egui::*;
use std::sync::atomic::Ordering;

/// A menu entry; true when it was chosen.
fn pick(ui: &mut Ui, t: &str) -> bool {
    let hit = ui.button(t).clicked();
    if hit {
        ui.close_menu();
    }
    hit
}

impl App {
    /// The title bar: the mark and menus, the quick actions, the switches and the window buttons.
    /// Its empty parts move the window; a double-click maximises it.
    pub fn top(&mut self, ui: &mut Ui) {
        let p = pal(ui);
        let ctx = ui.ctx().clone();
        let grip = ui.interact(ui.max_rect(), ui.id().with("grip"), Sense::click_and_drag());
        let max = ctx.input(|i| i.viewport().maximized.unwrap_or(false));
        if grip.drag_started_by(PointerButton::Primary) {
            ctx.send_viewport_cmd(ViewportCommand::StartDrag);
        }
        if grip.double_clicked() {
            ctx.send_viewport_cmd(ViewportCommand::Maximized(!max));
        }
        let wide = ui.available_width();
        ui.horizontal_centered(|ui| {
            // slim controls (little padding inside them) with an even gap between them
            ui.spacing_mut().item_spacing.x = 8.0;
            ui.spacing_mut().button_padding = vec2(6.0, 1.0);
            ui.spacing_mut().interact_size.y = 22.0;
            look::set_tight(ui, true);
            ui.add_space(8.0 + platform::BAR_INSET);
            let (r, _) = ui.allocate_exact_size(vec2(22.0, 22.0), Sense::hover());
            look::mark(ui.painter(), r, p);
            if wide > 720.0 {
                ui.label(strong("Pelican Down", look::size(ui, look::CARD)));
            }
            self.menus(ui);
            let (r, _) = ui.allocate_exact_size(vec2(1.0, 18.0), Sense::hover());
            ui.painter().vline(r.center().x, r.y_range(), Stroke::new(1.0_f32, p.line));
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                if platform::OWN_WINDOW_BUTTONS {
                    let gap = ui.spacing().item_spacing.x;
                    ui.spacing_mut().item_spacing.x = 0.0;
                    if look::window_button(ui, "Close", "Close", true).clicked() {
                        ctx.send_viewport_cmd(ViewportCommand::Close);
                    }
                    let (g, t) = if max { ("Restore", "Restore") } else { ("Max", "Maximise") };
                    if look::window_button(ui, g, t, false).clicked() {
                        ctx.send_viewport_cmd(ViewportCommand::Maximized(!max));
                    }
                    if look::window_button(ui, "Min", "Minimise", false).clicked() {
                        ctx.send_viewport_cmd(ViewportCommand::Minimized(true));
                    }
                    ui.spacing_mut().item_spacing.x = gap;
                    ui.add_space(4.0);
                } else {
                    ui.add_space(8.0);
                }
                if look::icon_button(ui, "Settings", "Settings", true).clicked() {
                    self.act(Act::Options);
                }
                self.update_chip(ui);
                // right to left: the theme sits just before Settings, then Simple/Advanced, then Limit
                let mut t = self.opts.theme;
                if look::theme_toggle(ui, &mut t) {
                    self.opts.theme = t;
                    self.save_opts();
                    self.set_look(ui.ctx());
                }
                if wide > 760.0 && look::seg(ui, &mut self.opts.simple, &[(true, "Simple"), (false, "Advanced")]) {
                    self.save_opts();
                }
                if wide > 900.0 {
                    self.limit_chip(ui);
                }
                if wide > 1040.0 {
                    ui.with_layout(Layout::left_to_right(Align::Center), |ui| {
                        ui.add(Label::new(RichText::new(self.title()).color(p.quiet)).truncate());
                    });
                }
            });
        });
        look::set_tight(ui, false);
    }
    /// Windows and Linux: with no system frame, the window's edges resize it and a thin line
    /// marks them. Drawn after everything else so the edges win over what lies beneath.
    pub fn edges(&self, ctx: &Context) {
        if !platform::OWN_WINDOW_BUTTONS || self.shot.is_some() {
            return;
        }
        let (max, full) = ctx.input(|i| (i.viewport().maximized.unwrap_or(false), i.viewport().fullscreen.unwrap_or(false)));
        if max || full {
            return;
        }
        let s = ctx.screen_rect();
        let p = look::of(ctx.style().visuals.dark_mode);
        ctx.layer_painter(LayerId::new(Order::Foreground, Id::new("window-edge"))).rect_stroke(s, 0.0, Stroke::new(1.0_f32, p.line), StrokeKind::Inside);
        let Some(at) = ctx.input(|i| i.pointer.hover_pos()) else { return };
        let k = 5.0;
        let (l, r, t, b) = (at.x - s.left() < k, s.right() - at.x < k, at.y - s.top() < k, s.bottom() - at.y < k);
        use eframe::egui::viewport::ResizeDirection as D;
        let (dir, cur) = match (l, r, t, b) {
            (true, _, true, _) => (D::NorthWest, CursorIcon::ResizeNorthWest),
            (_, true, true, _) => (D::NorthEast, CursorIcon::ResizeNorthEast),
            (true, _, _, true) => (D::SouthWest, CursorIcon::ResizeSouthWest),
            (_, true, _, true) => (D::SouthEast, CursorIcon::ResizeSouthEast),
            (true, ..) => (D::West, CursorIcon::ResizeWest),
            (_, true, ..) => (D::East, CursorIcon::ResizeEast),
            (_, _, true, _) => (D::North, CursorIcon::ResizeNorth),
            (.., true) => (D::South, CursorIcon::ResizeSouth),
            _ => return,
        };
        ctx.set_cursor_icon(cur);
        if ctx.input(|i| i.pointer.primary_pressed()) {
            ctx.send_viewport_cmd(ViewportCommand::BeginResize(dir));
        }
    }
    /// "Update to 1.2.0" when a newer version is out; its progress while it installs.
    fn update_chip(&mut self, ui: &mut Ui) {
        let s = crate::update::status();
        let Some(rel) = s.newer else { return };
        if self.shot.is_some() {
            return;
        }
        if crate::update::busy() {
            ui.label(RichText::new(if s.doing.is_empty() { "Updating..." } else { &s.doing }).color(pal(ui).quiet));
            ui.ctx().request_repaint_after(std::time::Duration::from_millis(300));
            return;
        }
        let (t, tip) = if crate::update::can_install(&rel) {
            (format!("Update to {}", rel.version), "Download, install and restart Pelican Down".to_string())
        } else {
            (format!("{} is out", rel.version), "Open the download page".to_string())
        };
        if ui.add(Button::new(RichText::new(t).color(pal(ui).on_accent)).fill(pal(ui).brand)).on_hover_text(tip).clicked() {
            crate::update::install(&self.e, ui.ctx());
        }
        if !s.error.is_empty() {
            ui.label(RichText::new("!").color(pal(ui).bad)).on_hover_text(&s.error);
        }
    }
    fn limit_chip(&mut self, ui: &mut Ui) {
        let p = pal(ui);
        Frame::NONE.fill(p.card).stroke(Stroke::new(1.0_f32, p.line)).corner_radius(8).inner_margin(Margin::symmetric(5, 0)).show(ui, |ui| {
            ui.set_height(22.0);
            ui.spacing_mut().item_spacing.x = 3.0;
            let mut on = self.opts.speed_on;
            if look::switch(ui, &mut on, "Speed limit").changed() {
                self.opts.speed_on = on;
                self.save_opts();
            }
            let t = if on { format!("{} KB/s", self.opts.speed_kb) } else { "Limit".into() };
            let l = ui.add(Label::new(RichText::new(t).font(look::bold(look::size(ui, look::BODY)))).sense(Sense::click())).on_hover_text("Set the speed limit");
            if l.clicked() {
                self.open(Kind::Speed(self.opts.speed_kb));
            }
            let (r, _) = ui.allocate_exact_size(vec2(14.0, 16.0), Sense::hover());
            look::glyph(ui.painter(), r.center(), "Speed", if on { p.accent } else { p.quiet });
        });
    }
    fn menus(&mut self, ui: &mut Ui) {
        if ui.button("Browser extensions").on_hover_text("Set up Chrome, Edge and Safari extensions").clicked() {
            self.open(Kind::Addon);
        }
    }
    pub fn set_look(&self, ctx: &Context) {
        look::theme(ctx, if self.shot.is_none() { self.opts.theme } else { self.shot_theme }, self.opts.font);
    }
    pub fn title(&self) -> String {
        match &self.view {
            View::All => "All downloads".into(),
            View::Cat(c) => c.clone(),
            View::Grabs => "Site projects".into(),
            View::AllQueues => "All queues".into(),
            View::Queue(q) => q.clone(),
        }
    }

    pub fn side(&mut self, ui: &mut Ui, wide: bool) {
        ui.spacing_mut().item_spacing.y = 2.0;
        let t = if self.opts.show_categories { "Make narrow" } else { "Make wide" };
        ui.with_layout(Layout::top_down(Align::Max), |ui| {
            if look::icon_button(ui, if wide { "Left" } else { "Right" }, t, true).clicked() {
                self.opts.show_categories = !self.opts.show_categories;
                self.save_opts();
            }
        });
        let low = ui.available_height() - 44.0;
        ScrollArea::vertical().id_salt("side").max_height(low).auto_shrink([false, false]).show(ui, |ui| {
            for (icon, t, a) in [
                ("Add", "Add download", Act::Add),
                ("Batch", "Add batch", Act::Batch),
                ("Copy", "Add from clipboard", Act::Paste),
                ("Site", "Get site files", Act::Grabber),
                ("Schedule", "Schedule", Act::Scheduler),
            ] {
                if look::nav(ui, icon, t, false, false).clicked() {
                    self.act(a);
                }
            }
            if look::nav(ui, "Lower", "Import list", false, false).clicked() {
                self.import();
            }
            let r = look::nav(ui, "Up", "Export list", false, false);
            let id = ui.make_persistent_id("export");
            if r.clicked() {
                ui.memory_mut(|m| m.toggle_popup(id));
            }
            popup_below_widget(ui, id, &r, PopupCloseBehavior::CloseOnClick, |ui| {
                ui.set_min_width(170.0);
                if ui.add(Button::new("Text file...").frame(false)).clicked() {
                    self.export(false);
                }
                if ui.add(Button::new("Exchange file (.ef2)...").frame(false)).clicked() {
                    self.export(true);
                }
            });
            let head = |ui: &mut Ui, t: &str| {
                ui.add_space(8.0);
                if wide {
                    ui.horizontal(|ui| {
                        ui.add_space(9.0);
                        look::caption(ui, t);
                    });
                } else {
                    ui.separator();
                }
            };
            head(ui, "Downloads");
            let cats: Vec<String> = self.opts.categories.iter().map(|c| c.name.clone()).collect();
            self.leaf(ui, View::All, "All", "All", false);
            for c in cats {
                self.leaf(ui, View::Cat(c.clone()), &c, &c, false);
            }
            head(ui, "Queues");
            let qs: Vec<(String, bool, bool)> = self.e.state().queues.iter().map(|q| (q.name.clone(), q.running, q.sync)).collect();
            self.leaf(ui, View::AllQueues, "All queues", "Queue", false);
            for (q, run, sync) in &qs {
                let r = self.leaf(ui, View::Queue(q.clone()), q, if *sync { "Sync" } else { "Wait" }, *run);
                r.context_menu(|ui| {
                    if ui.add_enabled(!run, Button::new("Start queue")).clicked() {
                        ui.close_menu();
                        self.e.start_queue(q);
                    }
                    if ui.add_enabled(*run, Button::new("Stop queue")).clicked() {
                        ui.close_menu();
                        self.e.stop_queue(q);
                    }
                    if pick(ui, "Edit queue") {
                        self.act(Act::Scheduler);
                    }
                });
            }
            let grabs: Vec<String> = self.e.state().grabs.iter().map(|g| g.name.clone()).collect();
            head(ui, "Site projects");
            self.leaf(ui, View::Grabs, "All projects", "Globe", false);
            for (k, g) in grabs.iter().enumerate() {
                let r = look::nav(ui, "Documents", g, false, false);
                if r.clicked() {
                    self.open_grab(k);
                }
                r.context_menu(|ui| {
                    if pick(ui, "Open") {
                        self.open_grab(k);
                    }
                    if pick(ui, "Delete project") {
                        self.e.state().grabs.remove(k);
                        self.e.save();
                        self.dialogs.retain(|d| !matches!(d.kind, Kind::Grab(_)));
                    }
                });
            }
        });
        ui.add_space(4.0);
        ui.separator();
        if look::nav(ui, "Settings", "Settings", false, false).clicked() {
            self.act(Act::Options);
        }
    }
    fn leaf(&mut self, ui: &mut Ui, v: View, t: &str, icon: &str, dot: bool) -> Response {
        let r = look::nav(ui, icon, t, self.view == v, dot);
        if r.clicked() {
            self.view = v;
            self.sel.clear();
        }
        r
    }

    /// The title of the list, with its search box and the part shown.
    pub fn head(&mut self, ui: &mut Ui, n: usize) {
        let p = pal(ui);
        ui.horizontal(|ui| {
            ui.label(strong(self.title(), look::size(ui, look::SECTION)));
            ui.label(RichText::new(n.to_string()).monospace().color(p.quiet));
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                if self.view == View::Grabs {
                    return;
                }
                look::seg(ui, &mut self.part, &[(0, "All"), (1, "Not done"), (2, "Done")]);
                let w = (ui.available_width() - 60.0).clamp(30.0, 150.0);
                Frame::NONE.fill(p.card).stroke(Stroke::new(1.0_f32, p.line)).corner_radius(8).inner_margin(Margin::symmetric(8, 0)).show(ui, |ui| {
                    ui.set_height(26.0);
                    if !self.filter.is_empty() && look::icon_button(ui, "Close", "Clear the search", true).clicked() {
                        self.filter.clear();
                    }
                    let r = ui.add(TextEdit::singleline(&mut self.filter).hint_text("Search").desired_width(w).frame(false));
                    if r.lost_focus() && ui.input(|i| i.key_pressed(Key::Escape)) {
                        self.filter.clear();
                    }
                    let (r, _) = ui.allocate_exact_size(vec2(14.0, 16.0), Sense::hover());
                    look::glyph(ui.painter(), r.center(), "Search", p.quiet);
                });
            });
        });
    }

    pub fn tools(&mut self, ui: &mut Ui) {
        let small = !self.opts.big_toolbar || ui.available_width() < 580.0;
        let any_run = !self.e.jobs.lock().unwrap().is_empty();
        let (mut can_go, mut can_stop) = (false, false);
        {
            let s = self.e.state();
            for id in &self.sel {
                if let Some(i) = s.get(*id) {
                    let run = i.status == Status::Running;
                    can_stop |= run;
                    can_go |= !run && i.status != Status::Complete;
                }
            }
        }
        let mut act = None;
        ui.horizontal(|ui| {
            ui.spacing_mut().item_spacing.x = 6.0;
            for (a, icon, t, on) in [
                (Act::Resume, "Start", "Start", can_go),
                (Act::Stop, "Stop", "Stop", can_stop),
                (Act::Delete, "Delete", "Delete", !self.sel.is_empty()),
                (Act::StopAll, "StopAll", "Stop all", any_run),
                (Act::DeleteDone, "Clean", "Delete done", true),
            ] {
                if look::tool(ui, icon, t, on, small).clicked() && on {
                    act = Some(a);
                }
            }
            let r = look::tool(ui, "Queue", "Queues", true, small);
            let id = ui.make_persistent_id("queues");
            if r.clicked() {
                ui.memory_mut(|m| m.toggle_popup(id));
            }
            popup_below_widget(ui, id, &r, PopupCloseBehavior::CloseOnClick, |ui| {
                ui.set_min_width(170.0);
                let qs: Vec<(String, bool)> = self.e.state().queues.iter().map(|q| (q.name.clone(), q.running)).collect();
                for (q, run) in qs {
                    if ui.add(Button::new(format!("{} {q}", if run { "Stop" } else { "Start" })).frame(false)).clicked() {
                        if run { self.e.stop_queue(&q) } else { self.e.start_queue(&q) }
                    }
                }
            });
            let r = look::tool(ui, "More", "More", true, small);
            let id = ui.make_persistent_id("more");
            if r.clicked() {
                ui.memory_mut(|m| m.toggle_popup(id));
            }
            popup_below_widget(ui, id, &r, PopupCloseBehavior::CloseOnClick, |ui| {
                ui.set_min_width(170.0);
                let one = !self.sel.is_empty();
                if ui.add_enabled(one, Button::new("Download again").frame(false)).clicked() {
                    self.sel.iter().for_each(|i| self.e.redownload(*i));
                }
                if ui.add_enabled(one, Button::new("Properties").frame(false)).clicked() {
                    if let Some(i) = self.sel.first() {
                        self.open_props(*i);
                    }
                }
                if ui.add(Button::new("Start all").frame(false)).clicked() {
                    let v: Vec<u64> = self.e.state().items.iter().filter(|i| i.status != Status::Complete).map(|i| i.id).collect();
                    v.into_iter().for_each(|i| self.e.start(i));
                }
                ui.separator();
                let key = if cfg!(target_os = "macos") { "Cmd+F" } else { "Ctrl+F" };
                if ui.add(Button::new("Find...").shortcut_text(key).frame(false)).clicked() {
                    self.open(Kind::Find);
                }
                if ui.add(Button::new("Find next").shortcut_text("F3").frame(false)).clicked() {
                    self.find_next();
                }
            });
        });
        if let Some(a) = act {
            self.act(a);
        }
    }

    /// The box for a new address.
    pub fn composer(&mut self, ui: &mut Ui) {
        let p = pal(ui);
        Frame::NONE.fill(p.card).stroke(Stroke::new(1.3_f32, p.quiet)).corner_radius(12).inner_margin(Margin::symmetric(12, 6)).show(ui, |ui| {
            ui.horizontal(|ui| {
                ui.set_height(28.0);
                let bad = !self.entry.trim().is_empty() && crate::grabber::find_links(&self.entry).is_empty();
                let w = ui.available_width() - 130.0;
                let r = ui.add(TextEdit::singleline(&mut self.entry).hint_text("Paste an address. Press Enter to add it.").frame(false).desired_width(w));
                let enter = r.lost_focus() && ui.input(|i| i.key_pressed(Key::Enter));
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    let on = !self.entry.trim().is_empty() && !bad;
                    let (b, resp) = ui.allocate_exact_size(vec2(30.0, 28.0), if on { Sense::click() } else { Sense::hover() });
                    resp.widget_info(|| WidgetInfo::labeled(WidgetType::Button, on, "Add download"));
                    ui.painter().rect_filled(b, 6.0, if on { p.brand } else { p.side });
                    look::glyph(ui.painter(), b.center(), "Lower", if on { p.on_accent } else { p.quiet });
                    if (resp.on_hover_text("Add download").clicked() || enter) && on {
                        let l = crate::grabber::find_links(&std::mem::take(&mut self.entry));
                        self.add_links(l);
                    }
                    if look::button(ui, "Batch") {
                        self.open(Kind::batch());
                    }
                    if bad {
                        let (b, r) = ui.allocate_exact_size(vec2(16.0, 16.0), Sense::hover());
                        look::glyph(ui.painter(), b.center(), "Info", p.warn);
                        r.on_hover_text("This is not an address. Start it with http, https or ftp.");
                    }
                });
            });
        });
    }

    /// What is selected, at the right.
    pub fn details(&mut self, ui: &mut Ui) {
        let p = pal(ui);
        let one = if self.sel.len() == 1 { self.sel.first().copied() } else { None };
        let Some(i) = one.and_then(|id| self.e.state().get(id).cloned()) else {
            let (n, done, run) = {
                let s = self.e.state();
                let of = |x| s.items.iter().filter(|i| i.status == x).count();
                (s.items.len(), of(Status::Complete), of(Status::Running))
            };
            look::card(ui, |ui| {
                look::caption(ui, "Summary");
                look::fact(ui, "Downloads", &n.to_string());
                look::fact(ui, "Active", &run.to_string());
                look::fact(ui, "Not done", &(n - done).to_string());
                look::fact(ui, "Done", &done.to_string());
                if self.sel.len() > 1 {
                    look::fact(ui, "Selected", &self.sel.len().to_string());
                } else {
                    quiet(ui, "Select a download to see its details.");
                }
            });
            return;
        };
        let job = self.e.job(i.id);
        let speed = job.as_ref().map_or(0, |j| j.speed.load(Ordering::Relaxed));
        let hls = job.as_ref().and_then(|j| j.live.lock().unwrap().hls);
        let part = i.percent().or(hls.map(|(a, n)| a as f32 / n.max(1) as f32));
        look::card(ui, |ui| {
            ui.horizontal(|ui| {
                tile(ui, &i.category, 42.0);
                ui.vertical(|ui| {
                    ui.add(Label::new(strong(&i.name, look::size(ui, look::CARD))).truncate()).on_hover_text(&i.name);
                    let (t, c) = state_word(ui, i.status);
                    look::chip(ui, t, c);
                });
            });
            for (t, v) in [("From", host_of(&i.url)), ("Folder", i.dir.to_string_lossy().to_string()), ("Type", i.category.clone()), ("Queue", i.queue.clone().unwrap_or_default()), ("Note", i.desc.clone())] {
                if !v.is_empty() {
                    ui.add_space(2.0);
                    quiet(ui, t);
                    ui.add(Label::new(&v).truncate()).on_hover_text(&v);
                }
            }
        });
        ui.add_space(8.0);
        look::card(ui, |ui| {
            look::caption(ui, "Progress");
            let done = i.status == Status::Complete;
            let (now, k) = match i.status {
                Status::Complete => ("Done", 2),
                Status::Running => ("Now", 1),
                Status::Error => ("Failed", 0),
                Status::Paused => ("Stopped", 0),
            };
            let mut last: Option<Pos2> = None;
            for (t, v, k) in [("Add", "Done", 2), ("Download", now, k), ("Ready", if done { "Done" } else { "" }, if done { 2 } else { 0 })] {
                let (r, _) = ui.allocate_exact_size(vec2(ui.available_width(), 30.0), Sense::hover());
                let c = pos2(r.left() + 11.0, r.center().y);
                if let Some(l) = last {
                    ui.painter().line_segment([l + vec2(0.0, 10.0), c - vec2(0.0, 10.0)], Stroke::new(1.0_f32, p.ink));
                }
                last = Some(c);
                match k {
                    2 => {
                        ui.painter().circle_filled(c, 10.0, p.ink);
                        ui.painter().add(Shape::line(vec![c + vec2(-4.0, 0.3), c + vec2(-1.2, 3.0), c + vec2(4.2, -3.0)], Stroke::new(1.4_f32, p.card)));
                    }
                    1 => {
                        ui.painter().circle_stroke(c, 9.0, Stroke::new(1.6_f32, p.accent));
                        ui.painter().circle_filled(c, 4.0, p.accent);
                    }
                    _ => {
                        ui.painter().circle_stroke(c, 9.0, Stroke::new(1.2_f32, p.line));
                    }
                }
                ui.painter().text(r.left_center() + vec2(30.0, 0.0), Align2::LEFT_CENTER, t, look::bold(look::size(ui, look::BODY)), p.ink);
                ui.painter().text(r.right_center(), Align2::RIGHT_CENTER, v, FontId::proportional(look::size(ui, look::BODY)), p.quiet);
            }
            if !done {
                look::bar(ui, part.unwrap_or(0.0), job.is_some());
            }
            ui.add_space(2.0);
            if let Some(x) = part.filter(|_| !done) {
                look::fact(ui, "Progress", &format!("{:.1}%", x * 100.0));
            }
            look::fact(ui, "Size", &i.size.map_or("Unknown".into(), fmt_size));
            if !done {
                look::fact(ui, "Received", &fmt_size(i.done));
            }
            if job.is_some() {
                look::fact(ui, "Speed", &format!("{}/s", fmt_size(speed)));
                if let Some(s) = i.size.filter(|_| speed > 0) {
                    look::fact(ui, "Time left", &fmt_time(s.saturating_sub(i.done) / speed));
                }
            }
            look::fact(ui, "Added", &fmt_date(i.added));
            if i.status == Status::Error {
                ui.add(Label::new(RichText::new(&i.error).color(p.bad)).wrap());
            }
        });
        ui.add_space(8.0);
        ui.horizontal_wrapped(|ui| {
            if i.status == Status::Complete {
                if look::primary(ui, true, "Open") {
                    platform::open(&i.path());
                }
            } else if job.is_some() {
                if look::primary(ui, true, "Progress") {
                    self.open(Kind::progress(i.id));
                }
            } else if look::primary(ui, true, "Start") {
                self.resume(i.id);
            }
            if look::button(ui, "Folder") {
                if i.path().exists() { platform::reveal(&i.path()) } else { platform::open(&i.dir) }
            }
            if look::button(ui, "Properties") {
                self.open_props(i.id);
            }
        });
    }
}
pub fn tile(ui: &mut Ui, icon: &str, n: f32) {
    let p = pal(ui);
    let (r, _) = ui.allocate_exact_size(vec2(n, n), Sense::hover());
    ui.painter().rect_filled(r, n * 0.2, p.bubble);
    look::glyph(ui.painter(), r.center(), icon, p.accent);
}
pub fn state_word(ui: &Ui, s: Status) -> (&'static str, Color32) {
    let p = pal(ui);
    match s {
        Status::Complete => ("Done", p.good),
        Status::Running => ("Active", p.accent),
        Status::Error => ("Failed", p.bad),
        Status::Paused => ("Stopped", p.warn),
    }
}
