use crate::app::{View, ZMusicApp};
use crate::model::Track;
use eframe::egui::{self, Align, Color32, FontId, Layout, Pos2, Rect, RichText, Stroke, Vec2, ViewportCommand};

fn is_light(ui: &egui::Ui) -> bool { !ui.visuals().dark_mode }

fn is_light_ctx(ctx: &egui::Context) -> bool { !ctx.style().visuals.dark_mode }

fn text_main(ui: &egui::Ui) -> Color32 {
    if is_light(ui) { Color32::from_rgb(24, 26, 32) } else { Color32::from_rgb(246, 241, 232) }
}

fn text_dim(ui: &egui::Ui) -> Color32 {
    if is_light(ui) { Color32::from_rgb(100, 104, 112) } else { Color32::from_rgb(179, 169, 155) }
}

fn amber() -> Color32 { Color32::from_rgb(232, 163, 61) }

fn panel_bg(ui: &egui::Ui) -> Color32 {
    if is_light(ui) { Color32::from_rgba_unmultiplied(255, 255, 255, 190) } else { Color32::from_rgba_unmultiplied(30, 28, 34, 200) }
}

fn panel_bg_ctx(ctx: &egui::Context) -> Color32 {
    if is_light_ctx(ctx) { Color32::from_rgba_unmultiplied(255, 255, 255, 190) } else { Color32::from_rgba_unmultiplied(30, 28, 34, 200) }
}

fn blend_color(from: Color32, to: Color32, t: f32) -> Color32 {
    let t = t.clamp(0.0, 1.0);
    let mix = |a: u8, b: u8| -> u8 { (a as f32 + (b as f32 - a as f32) * t).round().clamp(0.0, 255.0) as u8 };
    Color32::from_rgb(mix(from.r(), to.r()), mix(from.g(), to.g()), mix(from.b(), to.b()))
}

fn paint_background(ui: &mut egui::Ui, settings: &crate::model::Settings) {
    let rect = ui.max_rect();
    if !settings.gradient {
        let flat = if is_light(ui) { Color32::from_rgb(238, 241, 247) } else { Color32::from_rgb(16, 15, 18) };
        ui.painter().rect_filled(rect, 0.0, flat);
        return;
    }
    let (from, to) = if is_light(ui) {
        (Color32::from_rgb(222, 235, 255), Color32::from_rgb(255, 237, 222))
    } else {
        (Color32::from_rgb(18, 22, 38), Color32::from_rgb(42, 24, 52))
    };
    const BANDS: i32 = 48;
    for index in 0..BANDS {
        let t0 = index as f32 / BANDS as f32;
        let t1 = (index + 1) as f32 / BANDS as f32;
        let band = Rect::from_min_max(
            Pos2::new(rect.left(), rect.top() + rect.height() * t0),
            Pos2::new(rect.right(), rect.top() + rect.height() * t1),
        );
        ui.painter().rect_filled(band, 0.0, blend_color(from, to, (t0 + t1) * 0.5));
    }
}

pub fn titlebar(_app: &mut ZMusicApp, ctx: &egui::Context) {
    egui::TopBottomPanel::top("titlebar")
        .exact_height(40.0)
        .frame(egui::Frame::NONE.fill(panel_bg_ctx(ctx)))
        .show(ctx, |ui| {
            let rect = ui.max_rect();
            let drag = ui.interact(rect, ui.id().with("title-drag"), egui::Sense::drag());
            if drag.drag_started() { ctx.send_viewport_cmd(ViewportCommand::StartDrag); }
            ui.horizontal_centered(|ui| {
                ui.add_space(12.0);
                ui.label(RichText::new("Z music").size(13.5).strong().color(text_main(ui)));
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    ui.add_space(8.0);
                    if ui.button("✕").clicked() { ctx.send_viewport_cmd(ViewportCommand::Close); }
                    if ui.button("▢").clicked() {
                        let maximized = ctx.input(|i| i.viewport().maximized.unwrap_or(false));
                        ctx.send_viewport_cmd(ViewportCommand::Maximized(!maximized));
                    }
                    if ui.button("—").clicked() { ctx.send_viewport_cmd(ViewportCommand::Minimized(true)); }
                });
            });
        });
}

pub fn sidebar(app: &mut ZMusicApp, ctx: &egui::Context) {
    egui::SidePanel::left("sidebar")
        .exact_width(230.0)
        .resizable(false)
        .frame(egui::Frame::NONE.fill(panel_bg_ctx(ctx)).inner_margin(egui::Margin::same(14)))
        .show(ctx, |ui| {
            ui.add_space(6.0);
            ui.horizontal(|ui| {
                let (rect, _) = ui.allocate_exact_size(Vec2::splat(34.0), egui::Sense::hover());
                ui.painter().rect_filled(rect, 10.0, amber());
                ui.painter().text(rect.center(), egui::Align2::CENTER_CENTER, "♪", FontId::proportional(18.0), Color32::from_rgb(36, 23, 3));
                ui.vertical(|ui| {
                    ui.label(RichText::new("Z music").size(16.0).strong());
                    ui.label(RichText::new("Rust + egui").size(10.5).color(text_dim(ui)));
                });
            });
            ui.add_space(18.0);
            for (view, label) in [
                (View::Home, "主页"),
                (View::Library, "音乐库"),
                (View::Playlists, "歌单"),
                (View::Search, "搜索"),
                (View::Settings, "设置"),
            ] {
                let selected = app.view == view;
                if ui.add_sized([200.0, 34.0], egui::SelectableLabel::new(selected, label)).clicked() {
                    app.view = view;
                }
            }
            ui.add_space(18.0);
            ui.label(RichText::new("我的歌单").size(10.5).color(text_dim(ui)));
            ui.add_space(6.0);
            let playlists = app.library.playlists.clone();
            egui::ScrollArea::vertical().max_height(260.0).show(ui, |ui| {
                for playlist in &playlists {
                    let selected = app.selected_playlist.as_deref() == Some(playlist.id.as_str());
                    if ui.add_sized([200.0, 28.0], egui::SelectableLabel::new(selected, format!("{}  ·  {}", playlist.name, playlist.track_ids.len()))).clicked() {
                        app.selected_playlist = Some(playlist.id.clone());
                        app.view = View::Playlists;
                    }
                }
            });
            ui.with_layout(Layout::bottom_up(Align::LEFT), |ui| {
                ui.label(RichText::new(format!("{} 首 · {} 个歌单", app.library.tracks.len(), app.library.playlists.len())).size(10.5).color(text_dim(ui)));
            });
        });
}

pub fn main_view(app: &mut ZMusicApp, ctx: &egui::Context) {
    egui::CentralPanel::default()
        .frame(egui::Frame::NONE.fill(if is_light_ctx(ctx) { Color32::from_rgb(238, 241, 247) } else { Color32::from_rgb(16, 15, 18) }).inner_margin(egui::Margin::symmetric(26, 18)))
        .show(ctx, |ui| {
            paint_background(ui, &app.settings);
            egui::ScrollArea::vertical().auto_shrink([false, false]).show(ui, |ui| {
                match app.view {
                    View::Home => home(app, ui),
                    View::Library => library(app, ui),
                    View::Playlists => playlists(app, ui),
                    View::Search => search(app, ui),
                    View::Settings => settings(app, ui),
                }
            });
        });
}

fn page_title(ui: &mut egui::Ui, title: &str, subtitle: &str) {
    ui.label(RichText::new(title).size(22.0).strong());
    ui.label(RichText::new(subtitle).size(11.5).color(text_dim(ui)));
    ui.add_space(16.0);
}

fn home(app: &mut ZMusicApp, ui: &mut egui::Ui) {
    page_title(ui, "主页", "本地曲库、收藏与最近加入");
    egui::Frame::NONE.fill(panel_bg(ui)).inner_margin(18.0).show(ui, |ui| {
        ui.horizontal(|ui| {
            ui.vertical(|ui| {
                ui.label(RichText::new("把桌面变成一座小岛").size(24.0).strong());
                ui.label(RichText::new("Rust + egui 重构版：本地播放、歌词、歌单；灵动岛由岛仔原版提供。").color(text_dim(ui)));
                ui.add_space(10.0);
                if ui.button(RichText::new("扫描音乐文件夹").strong()).clicked() { app.scan(); }
            });
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                ui.label(RichText::new("◉").size(64.0).color(amber()));
            });
        });
    });
    ui.add_space(18.0);
    ui.label(RichText::new("最近加入").size(14.0).strong());
    ui.add_space(8.0);
    let tracks: Vec<Track> = app.library.tracks.iter().take(8).cloned().collect();
    if tracks.is_empty() {
        ui.label(RichText::new("还没有歌曲。到设置里添加音乐文件夹，然后扫描。").color(text_dim(ui)));
    } else {
        for (index, track) in tracks.iter().enumerate() {
            track_row(app, ui, track, index);
        }
    }
}

fn library(app: &mut ZMusicApp, ui: &mut egui::Ui) {
    page_title(ui, "音乐库", "全部本地歌曲");
    ui.horizontal(|ui| {
        if ui.button("播放全部").clicked() {
            let tracks = app.library.tracks.clone();
            app.play_tracks(tracks, 0);
        }
        if ui.button("重新扫描").clicked() { app.scan(); }
    });
    ui.add_space(10.0);
    let tracks = app.library.tracks.clone();
    if tracks.is_empty() {
        ui.label(RichText::new("音乐库是空的。").color(text_dim(ui)));
        return;
    }
    for (index, track) in tracks.iter().enumerate() {
        track_row(app, ui, track, index);
    }
}

fn search(app: &mut ZMusicApp, ui: &mut egui::Ui) {
    page_title(ui, "搜索", "按歌名 / 歌手 / 专辑过滤本地曲库");
    ui.add(egui::TextEdit::singleline(&mut app.search).hint_text("搜索本地歌曲…").desired_width(360.0));
    ui.add_space(10.0);
    let query = app.search.to_lowercase();
    let tracks: Vec<Track> = app.library.tracks.iter()
        .filter(|track| query.is_empty()
            || track.title.to_lowercase().contains(&query)
            || track.artist.to_lowercase().contains(&query)
            || track.album.to_lowercase().contains(&query))
        .cloned()
        .collect();
    for (index, track) in tracks.iter().enumerate() {
        track_row(app, ui, track, index);
    }
}

fn playlists(app: &mut ZMusicApp, ui: &mut egui::Ui) {
    page_title(ui, "歌单", "新建歌单，把喜欢的歌放进去");
    ui.horizontal(|ui| {
        if ui.button("新建歌单").clicked() { app.add_playlist(); }
        if let Some(id) = app.selected_playlist.clone() {
            if let Some(playlist) = app.library.playlists.iter().find(|item| item.id == id) {
                ui.label(RichText::new(format!("当前：{}", playlist.name)).color(text_dim(ui)));
            }
        }
    });
    ui.add_space(10.0);
    let Some(id) = app.selected_playlist.clone() else {
        ui.label(RichText::new("从左侧选择一个歌单。").color(text_dim(ui)));
        return;
    };
    let Some(playlist) = app.library.playlists.iter().find(|item| item.id == id).cloned() else { return; };
    let tracks: Vec<Track> = playlist.track_ids.iter().filter_map(|track_id| app.library.track(track_id).cloned()).collect();
    if tracks.is_empty() {
        ui.label(RichText::new("这个歌单还没有歌。去音乐库点“加入歌单”。").color(text_dim(ui)));
    }
    for (index, track) in tracks.iter().enumerate() {
        track_row(app, ui, track, index);
    }
}

fn track_row(app: &mut ZMusicApp, ui: &mut egui::Ui, track: &Track, index: usize) {
    egui::Frame::NONE
        .fill(if index % 2 == 0 { Color32::TRANSPARENT } else { Color32::from_white_alpha(4) })
        .inner_margin(egui::Margin::symmetric(8, 6))
        .show(ui, |ui| {
            ui.horizontal(|ui| {
                if ui.add_sized([28.0, 28.0], egui::Button::new("▶")).clicked() {
                    app.play_track(track.clone());
                }
                ui.vertical(|ui| {
                    ui.label(RichText::new(&track.title).size(13.0));
                    ui.label(RichText::new(format!("{}  ·  {}", if track.artist.is_empty() { "未知歌手" } else { &track.artist }, track.album)).size(10.5).color(text_dim(ui)));
                });
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    if ui.add_sized([28.0, 24.0], egui::Button::new(if app.library.is_favorite(&track.id) { "♥" } else { "♡" })).clicked() {
                        app.toggle_favorite(&track.id);
                    }
                    if ui.add_sized([56.0, 24.0], egui::Button::new("加入歌单")).clicked() {
                        app.add_to_playlist(&track.id);
                    }
                    ui.label(RichText::new(fmt_time(track.duration)).size(10.5).color(text_dim(ui)));
                });
            });
        });
}

fn settings(app: &mut ZMusicApp, ui: &mut egui::Ui) {
    page_title(ui, "设置", "外观、岛仔原版灵动岛与音乐文件夹");
    egui::Frame::NONE.fill(panel_bg(ui)).inner_margin(18.0).show(ui, |ui| {
        ui.label(RichText::new("外观").size(14.0).strong());
        ui.add_space(8.0);
        ui.horizontal(|ui| {
            if ui.selectable_label(app.settings.theme != "light", "深色").clicked() {
                app.settings.theme = "dark".into();
                app.settings_dirty = true;
                crate::app::apply_theme(ui.ctx(), &app.settings);
            }
            if ui.selectable_label(app.settings.theme == "light", "浅色").clicked() {
                app.settings.theme = "light".into();
                app.settings_dirty = true;
                crate::app::apply_theme(ui.ctx(), &app.settings);
            }
        });
        if ui.checkbox(&mut app.settings.gradient, "渐变背景（默认关闭）").changed() { app.settings_dirty = true; }
    });
    ui.add_space(14.0);
    let island_status = app.island_host.status_text();
    egui::Frame::NONE.fill(panel_bg(ui)).inner_margin(18.0).show(ui, |ui| {
        ui.label(RichText::new("灵动岛 · 岛仔原版").size(14.0).strong());
        ui.label(RichText::new("岛体形态（刘海 / 胶囊）、贴边吸附、悬停展开、图钉、拖动变形等全部由岛仔原版管理，Z music 只负责启动与关闭；岛仔自身的设置请在其托盘菜单中调整。").size(11.0).color(text_dim(ui)));
        ui.label(RichText::new("当前曲目、播放状态与进度会作为 Windows 媒体会话自动同步到岛体，岛上的播放/暂停/切歌/拖进度可直接操作 Z music。").size(11.0).color(text_dim(ui)));
        ui.label(RichText::new("本地 LRC 会按岛仔的缓存规则写入其歌词目录，岛体直接显示本地歌词；音量与岛体共用同一条音频会话，两边滑块始终一致。").size(11.0).color(text_dim(ui)));
        ui.add_space(8.0);
        if ui.checkbox(&mut app.settings.island.enabled, "启动 Z music 时自动启用岛仔").changed() {
            app.settings_dirty = true;
            let enabled = app.settings.island.enabled;
            let exe = app.settings.island.executable.clone();
            app.island_host.sync(enabled, &exe);
        }
        ui.horizontal(|ui| {
            ui.label(RichText::new("状态").size(11.0).color(text_dim(ui)));
            let color = if island_status.starts_with("运行中") { amber() } else { text_dim(ui) };
            ui.label(RichText::new(&island_status).size(11.0).color(color));
        });
        ui.add_space(4.0);
        ui.horizontal(|ui| {
            if ui.button("立即启动").clicked() { app.set_island_enabled(true); }
            if ui.button("立即关闭").clicked() { app.set_island_enabled(false); }
        });
        ui.add_space(6.0);
        ui.label(RichText::new("可执行文件（留空自动在 island/bin 查找）").size(11.0).color(text_dim(ui)));
        if ui.add(egui::TextEdit::singleline(&mut app.settings.island.executable)
            .hint_text("island/bin/daozai.exe")
            .desired_width(420.0)).changed() {
            app.settings_dirty = true;
        }
    });
    ui.add_space(14.0);
    egui::Frame::NONE.fill(panel_bg(ui)).inner_margin(18.0).show(ui, |ui| {
        ui.label(RichText::new("音乐文件夹").size(14.0).strong());
        ui.add_space(6.0);
        let folders = app.library.folders.clone();
        for folder in &folders {
            ui.horizontal(|ui| {
                ui.label(RichText::new(folder).size(11.0).color(text_dim(ui)));
                if ui.button("移除").clicked() {
                    app.library.folders.retain(|item| item != folder);
                    app.library_dirty = true;
                }
            });
        }
        ui.horizontal(|ui| {
            ui.add(egui::TextEdit::singleline(&mut app.new_folder).hint_text("粘贴文件夹路径").desired_width(320.0));
            if ui.button("添加").clicked() {
                let path = app.new_folder.trim().to_string();
                if !path.is_empty() && !app.library.folders.contains(&path) {
                    app.library.folders.push(path);
                    app.new_folder.clear();
                    app.library_dirty = true;
                }
            }
            if ui.button("扫描").clicked() { app.scan(); }
        });
    });
}

fn fmt_time(seconds: f64) -> String {
    let total = seconds.max(0.0) as i64;
    format!("{}:{:02}", total / 60, total % 60)
}

pub fn player_bar(app: &mut ZMusicApp, ctx: &egui::Context) {
    egui::TopBottomPanel::bottom("player")
        .exact_height(86.0)
        .frame(egui::Frame::NONE.fill(panel_bg_ctx(ctx)).inner_margin(egui::Margin::symmetric(16, 8)))
        .show(ctx, |ui| {
            ui.horizontal(|ui| {
                let (cover, _) = ui.allocate_exact_size(Vec2::splat(50.0), egui::Sense::click());
                ui.painter().rect_filled(cover, 12.0, amber());
                let initial = app.player.current().map(|track| track.title.chars().next().unwrap_or('♪')).unwrap_or('♪');
                ui.painter().text(cover.center(), egui::Align2::CENTER_CENTER, initial, FontId::proportional(20.0), Color32::from_rgb(36, 23, 3));

                ui.vertical(|ui| {
                    if let Some(track) = app.player.current() {
                        ui.label(RichText::new(&track.title).size(12.5));
                        ui.label(RichText::new(&track.artist).size(10.5).color(text_dim(ui)));
                        let line = app.lyrics.current(app.player.position()).unwrap_or("");
                        ui.label(RichText::new(line).size(10.0).color(amber()));
                    } else {
                        ui.label(RichText::new("未在播放").size(12.5));
                        ui.label(RichText::new("选择一首歌开始").size(10.5).color(text_dim(ui)));
                    }
                });

                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    let island_on = app.settings.island.enabled;
                    let island_label = RichText::new("岛").color(if island_on { amber() } else { text_dim(ui) });
                    if ui.add_sized([34.0, 28.0], egui::Button::new(island_label)).clicked() {
                        app.set_island_enabled(!island_on);
                    }
                    let duration = app.player.duration().max(0.001);
                    let mut ratio = (app.player.position() / duration).clamp(0.0, 1.0) as f32;
                    ui.spacing_mut().slider_width = 220.0;
                    if ui.add(egui::Slider::new(&mut ratio, 0.0..=1.0).show_value(false)).changed() {
                        app.player.seek_ratio(ratio);
                    }
                    ui.label(RichText::new(fmt_time(app.player.position())).size(10.0).color(text_dim(ui)));
                    if ui.add_sized([30.0, 28.0], egui::Button::new("⏭")).clicked() { app.player.next(); }
                    if ui.add_sized([36.0, 32.0], egui::Button::new(if app.player.playing { "⏸" } else { "▶" })).clicked() { app.player.toggle(); }
                    if ui.add_sized([30.0, 28.0], egui::Button::new("⏮")).clicked() { app.player.prev(); }
                    if ui.add_sized([64.0, 26.0], egui::Button::new(app.player.mode.label())).clicked() {
                        app.player.mode = app.player.mode.next();
                        app.settings.play_mode = app.player.mode.as_key().into();
                        app.settings_dirty = true;
                    }
                    let mut volume = app.player.volume;
                    if ui.add(egui::Slider::new(&mut volume, 0.0..=1.0).show_value(false)).changed() {
                        app.player.set_volume(volume);
                        app.settings.last_volume = volume;
                        app.settings_dirty = true;
                    }
                });
            });
        });
}

pub fn toast(app: &ZMusicApp, ctx: &egui::Context) {
    if let Some((message, _)) = &app.toast {
        egui::Area::new(egui::Id::new("toast"))
            .anchor(egui::Align2::CENTER_BOTTOM, [0.0, -100.0])
            .show(ctx, |ui| {
                egui::Frame::NONE
                    .fill(Color32::from_rgba_unmultiplied(20, 20, 24, 235))
                    .stroke(Stroke::new(1.0_f32, Color32::from_white_alpha(28)))
                    .inner_margin(egui::Margin::symmetric(14, 8))
                    .show(ui, |ui| {
                        ui.label(RichText::new(message).color(Color32::WHITE).size(12.0));
                    });
            });
    }
}
