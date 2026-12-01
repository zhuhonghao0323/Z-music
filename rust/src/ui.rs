//! 界面层：全部自绘，围绕「液态玻璃」组织。
//!
//! 结构：标题栏 / 侧栏 / 播放器底栏 / 内容区 / 队列抽屉 / 歌词页 / 通知。
//! 面板本身是透明的，背景统一由 `theme::paint_background` 画在窗口最底层，
//! 所以每块玻璃都能透出后面缓慢流动的霞光。

use crate::app::{View, ZMusicApp};
use crate::icons::{self, Icon};
use crate::model::{SortKey, Track};
use crate::online::OnlineSong;
use crate::theme::{self, chip, fmt_time, glass_button, ButtonStyle, Palette, Variant};
use eframe::egui::{
    self, Align, Color32, CornerRadius, FontId, Layout, Pos2, Rect, RichText, Sense, Stroke,
    StrokeKind, Vec2, ViewportCommand,
};

const SIDEBAR_W: f32 = 236.0;
const BAR_H: f32 = 104.0;
const ROW_H: f32 = 46.0;

// ───────────────────────────── 通用小组件 ─────────────────────────────

fn elide(ui: &egui::Ui, text: &str, size: f32, max: f32) -> String {
    let font = FontId::proportional(size);
    let width = |value: &str| ui.fonts(|fonts| fonts.layout_no_wrap(value.to_owned(), font.clone(), Color32::WHITE).size().x);
    if width(text) <= max { return text.to_owned(); }
    let chars: Vec<char> = text.chars().collect();
    let mut cut = chars.len();
    while cut > 1 {
        cut -= 1;
        let candidate: String = chars[..cut].iter().collect::<String>() + "…";
        if width(&candidate) <= max { return candidate; }
    }
    "…".into()
}

fn label(ui: &mut egui::Ui, text: &str, size: f32, color: Color32) {
    ui.label(RichText::new(text).size(size).color(color));
}

/// 圆角封面：有内嵌图就用图，没有就画渐变占位。
fn cover(ui: &mut egui::Ui, app: &mut ZMusicApp, track: Option<&Track>, rect: Rect, radius: f32) {
    let palette = app.palette();
    let texture = track.and_then(|track| app.covers.texture(ui.ctx(), track));
    match texture {
        Some(texture) => {
            let image = egui::Image::new((texture.id(), rect.size()))
                .corner_radius(CornerRadius::same(radius as u8));
            ui.put(rect, image);
        }
        None => {
            let seed = track.map(|track| track.title.as_str()).unwrap_or("♪");
            theme::cover_placeholder(ui.painter(), rect, radius, &palette, seed);
        }
    }
    ui.painter().rect_stroke(
        rect,
        CornerRadius::same(radius as u8),
        Stroke::new(1.0_f32, Color32::from_white_alpha(if palette.dark { 26 } else { 120 })),
        StrokeKind::Inside,
    );
}

/// 导航 / 播放器用的图标按键。
fn icon_button(ui: &mut egui::Ui, palette: &Palette, icon: Icon, size: Vec2, accent: bool) -> egui::Response {
    let style = ButtonStyle::new(size, if accent { Variant::Accent } else { Variant::Ghost }).radius(size.y * 0.5);
    glass_button(ui, palette, style, "", |painter, rect, ink| {
        icons::icon(painter, icon, rect.center(), rect.height() * 0.5, ink, 1.6);
    })
}

fn nav_item(ui: &mut egui::Ui, palette: &Palette, icon: Icon, text: &str, selected: bool) -> egui::Response {
    let width = ui.available_width();
    let (rect, response) = ui.allocate_exact_size(Vec2::new(width, 36.0), Sense::click());
    let hover = ui.ctx().animate_bool_with_time(response.id.with("hover"), response.hovered(), 0.14);
    if selected {
        let fill = Color32::from_rgba_unmultiplied(palette.accent.r(), palette.accent.g(), palette.accent.b(), if palette.dark { 46 } else { 70 });
        ui.painter().rect_filled(rect, CornerRadius::same(11), fill);
        ui.painter().rect_stroke(rect, CornerRadius::same(11), Stroke::new(1.0_f32, palette.accent.gamma_multiply(0.55)), StrokeKind::Inside);
    } else if hover > 0.01 {
        ui.painter().rect_filled(rect, CornerRadius::same(11), Color32::from_rgba_unmultiplied(255, 255, 255, (hover * if palette.dark { 22.0 } else { 150.0 }) as u8));
    }
    let ink = if selected { palette.text } else { palette.text_dim };
    icons::icon(ui.painter(), icon, Pos2::new(rect.left() + 20.0, rect.center().y), 17.0, ink, 1.6);
    ui.painter().text(
        Pos2::new(rect.left() + 38.0, rect.center().y),
        egui::Align2::LEFT_CENTER,
        text,
        FontId::proportional(13.0),
        ink,
    );
    response
}

/// 自绘进度 / 音量滑杆：玻璃轨道 + 强调色填充 + 悬浮放大的圆点。
fn slider(ui: &mut egui::Ui, palette: &Palette, ratio: f32, width: f32, height: f32) -> (egui::Response, Option<f32>) {
    slider_styled(ui, palette, ratio, width, height, true)
}

/// `accent` 为 false 时用中性色，用于音量这类次要控件。
fn slider_styled(ui: &mut egui::Ui, palette: &Palette, ratio: f32, width: f32, height: f32, accent: bool) -> (egui::Response, Option<f32>) {
    let (rect, response) = ui.allocate_exact_size(Vec2::new(width, height), Sense::click_and_drag());
    let hover = ui.ctx().animate_bool_with_time(response.id.with("hover"), response.hovered() || response.dragged(), 0.12);
    let ratio = ratio.clamp(0.0, 1.0);
    let track = Rect::from_center_size(rect.center(), Vec2::new(rect.width(), 4.0 + hover * 2.0));
    ui.painter().rect_filled(track, CornerRadius::same(3), if palette.dark { Color32::from_white_alpha(30) } else { Color32::from_black_alpha(28) });
    let filled = Rect::from_min_size(track.left_top(), Vec2::new(track.width() * ratio, track.height()));
    let fill = if accent { palette.accent } else { if palette.dark { Color32::from_white_alpha(150) } else { Color32::from_rgb(140, 143, 152) } };
    ui.painter().rect_filled(filled, CornerRadius::same(3), fill);
    let knob = Pos2::new(track.left() + track.width() * ratio, track.center().y);
    let radius = 4.0 + hover * 2.4;
    ui.painter().circle_filled(knob, radius + 2.0, Color32::from_rgba_unmultiplied(0, 0, 0, 40));
    ui.painter().circle_filled(knob, radius, Color32::from_rgb(252, 250, 246));

    let mut seek = None;
    if let Some(pointer) = response.interact_pointer_pos() {
        if response.clicked() || response.dragged() {
            seek = Some(((pointer.x - track.left()) / track.width()).clamp(0.0, 1.0));
        }
    }
    (response, seek)
}


// ───────────────────────── 在线内容通用部件 ─────────────────────────

const PROVIDERS: [(&str, &str); 5] = [
    ("aggregate", "聚合"),
    ("kugou", "酷狗"),
    ("netease", "网易云"),
    ("kuwo", "酷我"),
    ("bodian", "波点"),
];

fn provider_chips(ui: &mut egui::Ui, app: &mut ZMusicApp, palette: &Palette) {
    ui.horizontal(|ui| {
        for (key, name) in PROVIDERS {
            let active = app.provider == key;
            if chip(ui, palette, name, active).clicked() {
                app.set_provider(key);
            }
            ui.add_space(2.0);
        }
        if !app.service.ready {
            ui.add_space(6.0);
            label(ui, "音源服务未就绪", 10.5, palette.text_faint);
        }
    });
}

/// 远程封面：命中缓存直接画，未命中先占位并触发后台下载。
fn remote_cover(ui: &mut egui::Ui, app: &mut ZMusicApp, url: &str, rect: Rect, radius: f32, seed: &str) {
    let palette = app.palette();
    let texture = app.remote_covers.get(ui.ctx(), url);
    match texture {
        Some(texture) => {
            ui.put(rect, egui::Image::new((texture.id(), rect.size())).corner_radius(CornerRadius::same(radius as u8)));
        }
        None => theme::cover_placeholder(ui.painter(), rect, radius, &palette, seed),
    }
    ui.painter().rect_stroke(rect, CornerRadius::same(radius as u8), Stroke::new(1.0_f32, Color32::from_white_alpha(if palette.dark { 26 } else { 130 })), StrokeKind::Inside);
}

/// 在线歌曲网格（首页推荐 / 搜索结果共用），返回被点中的歌。
fn song_grid(ui: &mut egui::Ui, app: &mut ZMusicApp, palette: &Palette, songs: &[OnlineSong], per_row: usize, width: f32) -> Option<OnlineSong> {
    let mut picked = None;
    for chunk in songs.chunks(per_row) {
        ui.horizontal(|ui| {
            for song in chunk {
                let (rect, response) = ui.allocate_exact_size(Vec2::new(width, width + 52.0), Sense::click());
                let hover = ui.ctx().animate_bool_with_time(response.id.with("hover"), response.hovered(), 0.14);
                let lift = hover * 3.0;
                let card = Rect::from_min_size(rect.min + Vec2::new(0.0, -lift), Vec2::new(width, width + 46.0));
                ui.painter().rect_filled(card.translate(Vec2::new(0.0, 6.0)), CornerRadius::same(16), Color32::from_black_alpha((30.0 * hover) as u8));
                ui.painter().rect_filled(card, CornerRadius::same(16), if palette.dark {
                    Color32::from_rgba_unmultiplied(24, 23, 30, (170.0 + 40.0 * hover) as u8)
                } else {
                    Color32::from_rgba_unmultiplied(255, 255, 255, (170.0 + 60.0 * hover) as u8)
                });
                ui.painter().rect_stroke(card, CornerRadius::same(16), Stroke::new(1.0_f32, palette.glass_edge), StrokeKind::Inside);

                let art = Rect::from_min_size(card.min + Vec2::splat(9.0), Vec2::splat(width - 18.0));
                remote_cover(ui, app, &song.cover_url, art, 12.0, &song.name);

                // 来源徽标
                let badge = Rect::from_min_size(art.left_top() + Vec2::new(6.0, 6.0), Vec2::new(38.0, 16.0));
                ui.painter().rect_filled(badge, CornerRadius::same(5), Color32::from_rgba_unmultiplied(12, 12, 16, 170));
                ui.painter().text(badge.center(), egui::Align2::CENTER_CENTER, &song.source, FontId::proportional(8.5), Color32::from_white_alpha(230));

                if hover > 0.02 {
                    let center = art.center();
                    ui.painter().circle_filled(center, 21.0 * hover, Color32::from_rgba_unmultiplied(10, 10, 14, (170.0 * hover) as u8));
                    icons::icon(ui.painter(), Icon::Play, center, 18.0, Color32::from_white_alpha((235.0 * hover) as u8), 1.8);
                }

                let text_x = card.left() + 11.0;
                let max = width - 22.0;
                ui.painter().text(Pos2::new(text_x, art.bottom() + 17.0), egui::Align2::LEFT_CENTER, elide(ui, &song.name, 12.0, max), FontId::proportional(12.0), palette.text);
                let artist = if song.artist.trim().is_empty() { "未知艺术家" } else { song.artist.as_str() };
                ui.painter().text(Pos2::new(text_x, art.bottom() + 33.0), egui::Align2::LEFT_CENTER, elide(ui, artist, 10.0, max), FontId::proportional(10.0), palette.text_faint);

                if response.clicked() { picked = Some(song.clone()); }
                ui.add_space(10.0);
            }
        });
        ui.add_space(10.0);
    }
    picked
}

/// 在线歌单 / 榜单网格。
fn playlist_grid(ui: &mut egui::Ui, app: &mut ZMusicApp, palette: &Palette, list: &[crate::online::MarketPlaylist], per_row: usize, width: f32) -> Option<crate::online::MarketPlaylist> {
    let mut picked = None;
    for chunk in list.chunks(per_row) {
        ui.horizontal(|ui| {
            for playlist in chunk {
                let (rect, response) = ui.allocate_exact_size(Vec2::new(width, width + 54.0), Sense::click());
                let hover = ui.ctx().animate_bool_with_time(response.id.with("hover"), response.hovered(), 0.14);
                let lift = hover * 3.0;
                let card = Rect::from_min_size(rect.min + Vec2::new(0.0, -lift), Vec2::new(width, width + 48.0));
                ui.painter().rect_filled(card.translate(Vec2::new(0.0, 6.0)), CornerRadius::same(16), Color32::from_black_alpha((28.0 * hover) as u8));
                ui.painter().rect_filled(card, CornerRadius::same(16), if palette.dark {
                    Color32::from_rgba_unmultiplied(24, 23, 30, (168.0 + 40.0 * hover) as u8)
                } else {
                    Color32::from_rgba_unmultiplied(255, 255, 255, (172.0 + 60.0 * hover) as u8)
                });
                ui.painter().rect_stroke(card, CornerRadius::same(16), Stroke::new(1.0_f32, palette.glass_edge), StrokeKind::Inside);

                let art = Rect::from_min_size(card.min + Vec2::splat(9.0), Vec2::splat(width - 18.0));
                remote_cover(ui, app, &playlist.cover_url, art, 12.0, &playlist.name);

                let badge = Rect::from_min_size(art.left_top() + Vec2::new(6.0, 6.0), Vec2::new(38.0, 16.0));
                ui.painter().rect_filled(badge, CornerRadius::same(5), Color32::from_rgba_unmultiplied(12, 12, 16, 170));
                ui.painter().text(badge.center(), egui::Align2::CENTER_CENTER, &playlist.source, FontId::proportional(8.5), Color32::from_white_alpha(230));

                let text_x = card.left() + 11.0;
                let max = width - 22.0;
                ui.painter().text(Pos2::new(text_x, art.bottom() + 17.0), egui::Align2::LEFT_CENTER, elide(ui, &playlist.name, 11.5, max), FontId::proportional(11.5), palette.text);
                let meta = if playlist.play_count > 0 {
                    format_count(playlist.play_count)
                } else if playlist.song_count > 0 {
                    format!("{} 首", playlist.song_count)
                } else {
                    playlist.kind.clone()
                };
                ui.painter().text(Pos2::new(text_x, art.bottom() + 33.0), egui::Align2::LEFT_CENTER, meta, FontId::proportional(10.0), palette.text_faint);

                if response.clicked() { picked = Some(playlist.clone()); }
                ui.add_space(10.0);
            }
        });
        ui.add_space(10.0);
    }
    picked
}

fn format_count(value: u64) -> String {
    if value >= 10_000 {
        format!("{:.0} 万播放", value as f64 / 10_000.0)
    } else {
        format!("{value} 播放")
    }
}

// ───────────────────────────── 标题栏 ─────────────────────────────

pub fn titlebar(app: &mut ZMusicApp, ctx: &egui::Context) {
    let palette = app.palette();
    egui::TopBottomPanel::top("titlebar")
        .exact_height(46.0)
        .frame(egui::Frame::NONE)
        .show(ctx, |ui| {
            let rect = ui.max_rect();
            let drag = ui.interact(rect, ui.id().with("title-drag"), Sense::drag());
            if drag.drag_started() { ctx.send_viewport_cmd(ViewportCommand::StartDrag); }

            ui.painter().rect_filled(Rect::from_min_max(rect.left_top(), Pos2::new(rect.right(), rect.bottom() - 0.5)), 0.0, palette.panel);
            ui.painter().rect_filled(Rect::from_min_max(Pos2::new(rect.left(), rect.bottom() - 1.0), rect.right_bottom()), 0.0, palette.divider);

            ui.horizontal_centered(|ui| {
                ui.add_space(18.0);
                let (mark, _) = ui.allocate_exact_size(Vec2::splat(18.0), Sense::hover());
                ui.painter().rect_filled(mark, 6.0, palette.accent);
                ui.painter().text(mark.center(), egui::Align2::CENTER_CENTER, "♪", FontId::proportional(12.0), palette.accent_text);
                ui.add_space(6.0);
                label(ui, "Z music", 13.0, palette.text);
                ui.add_space(8.0);
                label(ui, "·", 13.0, palette.text_faint);
                ui.add_space(8.0);
                label(ui, app.view.title(), 12.0, palette.text_dim);

                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    ui.add_space(10.0);
                    for (icon, command) in [
                        (Icon::Close, 0u8),
                        (Icon::Maximize, 1),
                        (Icon::Minimize, 2),
                    ] {
                        let response = icon_button(ui, &palette, icon, Vec2::splat(30.0), false);
                        if response.clicked() {
                            match command {
                                0 => ctx.send_viewport_cmd(ViewportCommand::Close),
                                1 => {
                                    let maximized = ctx.input(|input| input.viewport().maximized.unwrap_or(false));
                                    ctx.send_viewport_cmd(ViewportCommand::Maximized(!maximized));
                                }
                                _ => ctx.send_viewport_cmd(ViewportCommand::Minimized(true)),
                            }
                        }
                        ui.add_space(2.0);
                    }
                });
            });
        });
}

// ───────────────────────────── 侧栏 ─────────────────────────────

pub fn sidebar(app: &mut ZMusicApp, ctx: &egui::Context) {
    let palette = app.palette();
    egui::SidePanel::left("sidebar")
        .exact_width(SIDEBAR_W)
        .resizable(false)
        .frame(egui::Frame::NONE)
        .show(ctx, |ui| {
            let full = ui.max_rect();
            ui.painter().rect_filled(full, 0.0, palette.panel);
            ui.painter().rect_filled(Rect::from_min_size(Pos2::new(full.right() - 1.0, full.top()), Vec2::new(1.0, full.height())), 0.0, palette.divider);

            ui.add_space(14.0);
            ui.horizontal(|ui| {
                ui.add_space(16.0);
                let (logo, _) = ui.allocate_exact_size(Vec2::splat(38.0), Sense::hover());
                ui.painter().rect_filled(logo, 12.0, palette.accent);
                ui.painter().text(logo.center(), egui::Align2::CENTER_CENTER, "♪", FontId::proportional(20.0), palette.accent_text);
                ui.add_space(8.0);
                ui.vertical(|ui| {
                    label(ui, "Z music", 15.5, palette.text);
                    label(ui, "桌面音乐库", 10.5, palette.text_faint);
                });
            });
            ui.add_space(18.0);

            ui.horizontal(|ui| { ui.add_space(12.0); ui.vertical(|ui| {
                ui.set_width(SIDEBAR_W - 24.0);
                for (view, icon) in [
                    (View::Home, Icon::Home),
                    (View::Playlists, Icon::Playlist),
                    (View::Search, Icon::Search),
                    (View::Library, Icon::Library),
                    (View::Settings, Icon::Settings),
                ] {
                    if nav_item(ui, &palette, icon, view.title(), app.view == view).clicked() {
                        app.goto(view);
                    }
                    ui.add_space(3.0);
                }
            }); });

            ui.add_space(16.0);
            ui.horizontal(|ui| {
                ui.add_space(16.0);
                label(ui, "我的歌单", 10.5, palette.text_faint);
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    ui.add_space(12.0);
                    if icon_button(ui, &palette, Icon::Plus, Vec2::splat(24.0), false).clicked() {
                        app.add_playlist();
                    }
                });
            });
            ui.add_space(4.0);

            let playlists = app.library.playlists.clone();
            let mut goto_playlist = None;
            egui::ScrollArea::vertical()
                .auto_shrink([false, false])
                .max_height(ui.available_height() - 90.0)
                .show(ui, |ui| {
                    for playlist in &playlists {
                        let selected = app.selected_playlist.as_deref() == Some(playlist.id.as_str()) && app.view == View::Playlists;
                        let width = ui.available_width() - 20.0;
                        let (rect, response) = ui.allocate_exact_size(Vec2::new(width, 30.0), Sense::click());
                        let hover = ui.ctx().animate_bool_with_time(response.id.with("hover"), response.hovered(), 0.12);
                        if selected {
                            ui.painter().rect_filled(rect, CornerRadius::same(9), Color32::from_rgba_unmultiplied(palette.accent.r(), palette.accent.g(), palette.accent.b(), 38));
                        } else if hover > 0.01 {
                            ui.painter().rect_filled(rect, CornerRadius::same(9), Color32::from_white_alpha((hover * if palette.dark { 18.0 } else { 140.0 }) as u8));
                        }
                        let ink = if selected { palette.text } else { palette.text_dim };
                        let name = elide(ui, &playlist.name, 12.5, rect.width() - 56.0);
                        ui.painter().text(Pos2::new(rect.left() + 12.0, rect.center().y), egui::Align2::LEFT_CENTER, name, FontId::proportional(12.5), ink);
                        ui.painter().text(Pos2::new(rect.right() - 12.0, rect.center().y), egui::Align2::RIGHT_CENTER, playlist.track_ids.len().to_string(), FontId::proportional(10.5), palette.text_faint);
                        if response.clicked() {
                            app.selected_playlist = Some(playlist.id.clone());
                            goto_playlist = Some(View::Playlists);
                        }
                    }
                    if playlists.is_empty() {
                        ui.add_space(6.0);
                        ui.horizontal(|ui| { ui.add_space(16.0); label(ui, "还没有歌单", 11.0, palette.text_faint); });
                    }
                });
            if let Some(view) = goto_playlist { app.goto(view); }

            let stats = format!("{} 首 · {} 个歌单 · {} 首收藏", app.library.tracks.len(), app.library.playlists.len(), app.library.favorites.len());
            let status = if app.settings.island.enabled { "岛仔运行中" } else { "岛仔已关闭" };
            ui.with_layout(Layout::bottom_up(Align::LEFT), |ui| {
                ui.add_space(10.0);
                ui.horizontal(|ui| {
                    ui.add_space(16.0);
                    let (dot, _) = ui.allocate_exact_size(Vec2::splat(6.0), Sense::hover());
                    ui.painter().circle_filled(dot.center(), 3.0, if app.settings.island.enabled { palette.accent } else { palette.text_faint });
                    ui.add_space(4.0);
                    label(ui, status, 10.5, palette.text_faint);
                });
                ui.horizontal(|ui| { ui.add_space(16.0); label(ui, &stats, 10.5, palette.text_faint); });
                ui.add_space(4.0);
            });
        });
}

// ───────────────────────────── 内容区 ─────────────────────────────

pub fn main_view(app: &mut ZMusicApp, ctx: &egui::Context) {
    let palette = app.palette();
    egui::CentralPanel::default()
        .frame(egui::Frame::NONE.inner_margin(egui::Margin { left: 26, right: 26, top: 18, bottom: 12 }))
        .show(ctx, |ui| {
            header(app, ui, &palette);
            ui.add_space(18.0);
            egui::ScrollArea::vertical()
                .auto_shrink([false, false])
                .show(ui, |ui| {
                    ui.set_width(ui.available_width());
                    match app.view {
                        View::Home => home(app, ui, &palette),
                        View::Library => library(app, ui, &palette),
                        View::Playlists => playlists(app, ui, &palette),
                        View::Search => search(app, ui, &palette),
                        View::Settings => settings(app, ui, &palette),
                    }
                    ui.add_space(16.0);
                });
        });
}

fn header(app: &mut ZMusicApp, ui: &mut egui::Ui, palette: &Palette) {
    ui.horizontal(|ui| {
        ui.vertical(|ui| {
            let title = app.view.title();
            ui.label(RichText::new(title).size(24.0).strong().color(palette.text));
            ui.add_space(2.0);
            let sub = match app.view {
                View::Home => "继续昨天没听完的，或者随便挑一张专辑".to_string(),
                View::Library => format!("{} 首本地歌曲 · {}", app.library.tracks.len(), SortKey::from_key(&app.settings.sort).label()),
                View::Playlists => match &app.selected_playlist {
                    Some(id) => app.library.playlists.iter().find(|item| &item.id == id).map(|item| format!("{} · {} 首", item.name, item.track_ids.len())).unwrap_or_default(),
                    None => "把喜欢的歌按心情分组".to_string(),
                },
                View::Search => "在本地曲库里找歌".to_string(),
                View::Settings => "外观、播放与岛仔原版灵动岛".to_string(),
            };
            label(ui, &sub, 11.5, palette.text_dim);
        });
        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
            if app.queue_open {
                if chip(ui, palette, "播放队列", true).clicked() { app.queue_open = false; }
            } else if chip(ui, palette, "播放队列", false).clicked() { app.queue_open = true; }
            ui.add_space(6.0);
            if chip(ui, palette, if app.settings.theme == "light" { "浅色" } else { "深色" }, false).clicked() {
                app.settings.theme = if app.settings.theme == "light" { "dark".into() } else { "light".into() };
                app.settings_dirty = true;
                crate::app::apply_theme(ui.ctx(), &app.settings);
            }
        });
    });
}

fn home(app: &mut ZMusicApp, ui: &mut egui::Ui, palette: &Palette) {
    let now_playing = app.player.current().cloned();
    let full_width = ui.available_width();
    theme::card(ui, palette, 20.0, true, |ui| {
        ui.set_min_width((full_width - 34.0).max(420.0));
        let inner = ui.available_width();
        let stats_w = 124.0;
        let art_w = 112.0;
        let info_w = (inner - art_w - 18.0 - stats_w - 10.0).max(260.0);
        ui.horizontal(|ui| {
            let (art, _) = ui.allocate_exact_size(Vec2::splat(art_w), Sense::hover());
            cover(ui, app, now_playing.as_ref(), art, 16.0);
            ui.add_space(18.0);
            ui.allocate_ui_with_layout(Vec2::new(info_w, art_w + 8.0), Layout::top_down(Align::Min), |ui| {
                label(ui, "正在播放", 10.5, palette.accent);
                ui.add_space(4.0);
                let title = now_playing.as_ref().map(|track| track.title.clone()).unwrap_or_else(|| "还没有播放".into());
                ui.label(RichText::new(elide(ui, &title, 25.0, info_w - 8.0)).size(25.0).strong().color(palette.text));
                let artist = now_playing.as_ref().map(|track| {
                    let artist = if track.artist.trim().is_empty() { "未知艺术家".to_string() } else { track.artist.clone() };
                    if track.album.trim().is_empty() { artist } else { format!("{artist} · {}", track.album) }
                }).unwrap_or_else(|| "从音乐库挑一首开始".into());
                ui.add_space(2.0);
                label(ui, &elide(ui, &artist, 12.0, info_w - 8.0), 12.0, palette.text_dim);
                ui.add_space(12.0);
                ui.horizontal(|ui| {
                    if icon_button(ui, palette, if app.player.playing { Icon::Pause } else { Icon::Play }, Vec2::splat(40.0), true).clicked() {
                        app.player.toggle();
                    }
                    ui.add_space(6.0);
                    if icon_button(ui, palette, Icon::Prev, Vec2::splat(32.0), false).clicked() { app.queue_prev(); }
                    if icon_button(ui, palette, Icon::Next, Vec2::splat(32.0), false).clicked() { app.queue_next(); }
                    ui.add_space(10.0);
                    if now_playing.is_some() && chip(ui, palette, "看歌词", false).clicked() { app.lyrics_open = true; }
                });
            });
            ui.with_layout(Layout::right_to_left(Align::Min), |ui| {
                let area = ui.available_rect_before_wrap();
                let rect = Rect::from_min_size(Pos2::new(area.right() - stats_w, area.top()), Vec2::new(stats_w, art_w + 8.0));
                let stats = [
                    ("曲目", app.library.tracks.len().to_string()),
                    ("歌单", app.library.playlists.len().to_string()),
                    ("收藏", app.library.favorites.len().to_string()),
                ];
                let mut y = rect.top() + 2.0;
                for (key, value) in stats {
                    ui.painter().text(Pos2::new(rect.right(), y), egui::Align2::RIGHT_TOP, value, FontId::proportional(18.0), palette.text);
                    ui.painter().text(Pos2::new(rect.right(), y + 23.0), egui::Align2::RIGHT_TOP, key, FontId::proportional(10.0), palette.text_faint);
                    y += 39.0;
                }
                ui.allocate_space(Vec2::new(stats_w, art_w + 8.0));
            });
        });
    });

    ui.add_space(16.0);
    provider_chips(ui, app, palette);
    ui.add_space(12.0);

    // 推荐流
    ui.horizontal(|ui| {
        ui.label(RichText::new("推荐").size(15.0).strong().color(palette.text));
        ui.add_space(8.0);
        label(ui, &format!("{} · {} 首", app.feed.provider, app.feed.daily.len()), 10.5, palette.text_faint);
        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
            if !app.feed.daily.is_empty() && chip(ui, palette, "播放全部", false).clicked() {
                app.play_online(app.feed.daily[0].clone());
            }
            if app.feed.daily.is_empty() {
                if chip(ui, palette, if app.service.ready { "加载推荐" } else { "音源未就绪" }, false).clicked() {
                    app.load_home();
                }
            }
        });
    });
    ui.add_space(10.0);
    if app.feed.daily.is_empty() {
        empty_hint(ui, palette, "还没有推荐内容", "启用在线音源后会自动拉取各平台推荐");
    } else {
        let songs: Vec<OnlineSong> = app.feed.daily.iter().take(10).cloned().collect();
        if let Some(song) = song_grid(ui, app, palette, &songs, 5, 168.0) {
            app.play_online(song);
        }
    }

    // 歌单集市（在线）
    ui.add_space(6.0);
    ui.horizontal(|ui| {
        ui.label(RichText::new("歌单集市").size(15.0).strong().color(palette.text));
        ui.add_space(8.0);
        label(ui, "来自在线平台", 10.5, palette.text_faint);
        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
            if chip(ui, palette, "更多", false).clicked() {
                app.goto(View::Playlists);
            }
        });
    });
    ui.add_space(10.0);
    if app.market.is_empty() {
        empty_hint(ui, palette, "还没有歌单", "到「歌单」页按分类浏览，或先启用在线音源");
    } else {
        let list: Vec<crate::online::MarketPlaylist> = app.market.iter().take(5).cloned().collect();
        if let Some(playlist) = playlist_grid(ui, app, palette, &list, 5, 168.0) {
            app.open_market(playlist);
        }
    }

    // 本地内容
    ui.add_space(6.0);
    section_title(ui, palette, "最近加入", Some("本地曲库"));
    let recent: Vec<Track> = app.visible_tracks().into_iter().take(6).collect();
    if recent.is_empty() {
        empty_hint(ui, palette, "音乐库还是空的", "去设置里添加音乐文件夹，然后扫描一次");
    } else {
        ui.horizontal(|ui| {
            for track in &recent {
                if card_tile(ui, app, palette, track, 154.0) {
                    app.play_track(track.clone());
                }
                ui.add_space(12.0);
            }
        });
    }

    ui.add_space(20.0);
    section_title(ui, palette, "我喜欢的音乐", Some("收藏"));
    let favorites: Vec<Track> = app.favorite_tracks().into_iter().take(5).collect();
    if favorites.is_empty() {
        empty_hint(ui, palette, "还没有收藏", "点歌曲右侧的心形即可收藏");
    } else {
        for (index, track) in favorites.iter().enumerate() {
            if track_row(ui, app, palette, track, index, None) {
                app.play_track(track.clone());
            }
        }
    }
}

fn section_title(ui: &mut egui::Ui, palette: &Palette, title: &str, hint: Option<&str>) {
    ui.horizontal(|ui| {
        ui.label(RichText::new(title).size(15.0).strong().color(palette.text));
        if let Some(hint) = hint {
            ui.add_space(8.0);
            label(ui, hint, 10.5, palette.text_faint);
        }
    });
    ui.add_space(8.0);
}

fn empty_hint(ui: &mut egui::Ui, palette: &Palette, title: &str, hint: &str) {
    let (rect, _) = ui.allocate_exact_size(Vec2::new(ui.available_width(), 96.0), Sense::hover());
    ui.painter().rect_filled(rect, CornerRadius::same(14), Color32::from_rgba_unmultiplied(255, 255, 255, if palette.dark { 8 } else { 110 }));
    ui.painter().rect_stroke(rect, CornerRadius::same(14), Stroke::new(1.0_f32, palette.glass_edge), StrokeKind::Inside);
    ui.painter().text(rect.center() - Vec2::new(0.0, 10.0), egui::Align2::CENTER_CENTER, title, FontId::proportional(13.5), palette.text);
    ui.painter().text(rect.center() + Vec2::new(0.0, 12.0), egui::Align2::CENTER_CENTER, hint, FontId::proportional(11.0), palette.text_faint);
}

/// 首页的封面卡片，返回是否被点击播放。
fn card_tile(ui: &mut egui::Ui, app: &mut ZMusicApp, palette: &Palette, track: &Track, width: f32) -> bool {
    let (rect, response) = ui.allocate_exact_size(Vec2::new(width, width + 58.0), Sense::click());
    let hover = ui.ctx().animate_bool_with_time(response.id.with("hover"), response.hovered(), 0.14);
    let lift = hover * 4.0;
    let card = Rect::from_min_size(rect.min + Vec2::new(0.0, -lift), Vec2::new(width, width + 52.0));
    ui.painter().rect_filled(card.translate(Vec2::new(0.0, 6.0)), CornerRadius::same(16), Color32::from_black_alpha((26.0 * hover) as u8));
    ui.painter().rect_filled(card, CornerRadius::same(16), if hover > 0.01 {
        let boost = if palette.dark { 12.0 } else { 30.0 };
        Color32::from_rgba_unmultiplied(255, 255, 255, (palette.glass.a() as f32 * 0.4 + boost * hover) as u8)
    } else {
        palette.glass
    });
    ui.painter().rect_stroke(card, CornerRadius::same(16), Stroke::new(1.0_f32, palette.glass_edge), StrokeKind::Inside);

    let art = Rect::from_min_size(card.min + Vec2::splat(10.0), Vec2::splat(width - 20.0));
    cover(ui, app, Some(track), art, 12.0);
    if hover > 0.02 {
        let center = art.center();
        ui.painter().circle_filled(center, 20.0 * hover, Color32::from_rgba_unmultiplied(12, 12, 16, (170.0 * hover) as u8));
        icons::icon(ui.painter(), Icon::Play, center, 18.0, Color32::from_white_alpha((230.0 * hover) as u8), 1.8);
    }
    let text_x = card.left() + 12.0;
    let max = width - 24.0;
    ui.painter().text(Pos2::new(text_x, art.bottom() + 20.0), egui::Align2::LEFT_CENTER, elide(ui, &track.title, 12.5, max), FontId::proportional(12.5), palette.text);
    let artist = if track.artist.trim().is_empty() { "未知艺术家" } else { track.artist.as_str() };
    ui.painter().text(Pos2::new(text_x, art.bottom() + 36.0), egui::Align2::LEFT_CENTER, elide(ui, artist, 10.5, max), FontId::proportional(10.5), palette.text_faint);
    response.clicked()
}

fn library(app: &mut ZMusicApp, ui: &mut egui::Ui, palette: &Palette) {
    toolbar(app, ui, palette);
    ui.add_space(10.0);
    let tracks = filtered(app);
    if tracks.is_empty() {
        empty_hint(ui, palette, "没有匹配的歌曲", "换个关键词，或到设置里添加音乐文件夹后扫描");
        return;
    }
    if app.settings.layout == "grid" {
        let width = 158.0;
        let per_row = ((ui.available_width() + 12.0) / (width + 12.0)).floor().max(1.0) as usize;
        for chunk in tracks.chunks(per_row) {
            ui.horizontal(|ui| {
                for track in chunk {
                    if card_tile(ui, app, palette, track, width) {
                        app.play_track(track.clone());
                    }
                    ui.add_space(12.0);
                }
            });
            ui.add_space(12.0);
        }
    } else {
        for (index, track) in tracks.iter().enumerate() {
            if track_row(ui, app, palette, track, index, None) {
                app.play_tracks(tracks.clone(), index);
            }
        }
    }
}

fn toolbar(app: &mut ZMusicApp, ui: &mut egui::Ui, palette: &Palette) {
    ui.horizontal(|ui| {
        let search_width = 250.0;
        let (rect, response) = ui.allocate_exact_size(Vec2::new(search_width, 32.0), Sense::click());
        ui.painter().rect_filled(rect, CornerRadius::same(10), Color32::from_rgba_unmultiplied(255, 255, 255, if palette.dark { 16 } else { 190 }));
        ui.painter().rect_stroke(rect, CornerRadius::same(10), Stroke::new(1.0_f32, palette.glass_edge), StrokeKind::Inside);
        icons::icon(ui.painter(), Icon::Search, Pos2::new(rect.left() + 16.0, rect.center().y), 14.0, palette.text_faint, 1.4);
        let text_rect = Rect::from_min_max(Pos2::new(rect.left() + 30.0, rect.top()), Pos2::new(rect.right() - 8.0, rect.bottom()));
        let mut child = ui.new_child(egui::UiBuilder::new().max_rect(text_rect).layout(Layout::left_to_right(Align::Center)));
        child.add(egui::TextEdit::singleline(&mut app.search).frame(false).hint_text("搜索歌名 / 歌手 / 专辑").desired_width(text_rect.width()).font(FontId::proportional(12.0)));
        let _ = response;

        ui.add_space(8.0);
        for sort in [SortKey::Recent, SortKey::Title, SortKey::Artist, SortKey::Album] {
            let active = SortKey::from_key(&app.settings.sort) == sort;
            if chip(ui, palette, sort.label(), active).clicked() {
                app.settings.sort = sort.as_key().into();
                app.settings_dirty = true;
            }
        }
        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
            if chip(ui, palette, if app.settings.layout == "grid" { "网格" } else { "列表" }, false).clicked() {
                app.settings.layout = if app.settings.layout == "grid" { "list".into() } else { "grid".into() };
                app.settings_dirty = true;
            }
            ui.add_space(4.0);
            if chip(ui, palette, "重新扫描", false).clicked() { app.scan(); }
            ui.add_space(4.0);
            if chip(ui, palette, "播放全部", true).clicked() {
                let tracks = filtered(app);
                app.play_tracks(tracks, 0);
            }
        });
    });
}

fn filtered(app: &ZMusicApp) -> Vec<Track> {
    let query = app.search.trim().to_lowercase();
    app.visible_tracks()
        .into_iter()
        .filter(|track| {
            query.is_empty()
                || track.title.to_lowercase().contains(&query)
                || track.artist.to_lowercase().contains(&query)
                || track.album.to_lowercase().contains(&query)
        })
        .collect()
}

fn playlists(app: &mut ZMusicApp, ui: &mut egui::Ui, palette: &Palette) {
    let selected = app.selected_playlist.clone();
    let Some(id) = selected else {
        provider_chips(ui, app, palette);
        ui.add_space(12.0);

        if !app.categories.is_empty() {
            let categories = app.categories.clone();
            let current = app.market_category.clone();
            ui.horizontal_wrapped(|ui| {
                ui.spacing_mut().item_spacing = Vec2::new(6.0, 6.0);
                if chip(ui, palette, "全部", current.is_empty()).clicked() {
                    app.set_category("");
                }
                for (key, name) in categories.iter().take(20) {
                    if chip(ui, palette, name, &current == key).clicked() {
                        app.set_category(key);
                    }
                }
            });
            ui.add_space(12.0);
        }

        ui.horizontal(|ui| {
            ui.label(RichText::new("歌单集市").size(15.0).strong().color(palette.text));
            ui.add_space(8.0);
            label(ui, &format!("{} 个", app.market.len()), 10.5, palette.text_faint);
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                if chip(ui, palette, "刷新", false).clicked() {
                    app.load_market();
                }
            });
        });
        ui.add_space(10.0);
        if app.market.is_empty() {
            if app.service.ready {
                empty_hint(ui, palette, "正在加载歌单…", "如果一直没有内容，点右上角刷新");
            } else {
                empty_hint(ui, palette, "在线音源未就绪", "到设置 → 在线音源里启用");
            }
        } else {
            let list = app.market.clone();
            if let Some(playlist) = playlist_grid(ui, app, palette, &list, 5, 190.0) {
                app.open_market(playlist);
            }
        }

        // 本地歌单
        let playlists = app.library.playlists.clone();
        if !playlists.is_empty() {
            ui.add_space(8.0);
            section_title(ui, palette, "我的歌单", Some("本地"));
            let width = 210.0;
            let per_row = ((ui.available_width() + 12.0) / (width + 12.0)).floor().max(1.0) as usize;
            let mut goto = None;
            for chunk in playlists.chunks(per_row) {
                ui.horizontal(|ui| {
                    for playlist in chunk {
                        let (rect, response) = ui.allocate_exact_size(Vec2::new(width, 118.0), Sense::click());
                        let hover = ui.ctx().animate_bool_with_time(response.id.with("hover"), response.hovered(), 0.14);
                        ui.painter().rect_filled(rect, CornerRadius::same(16), if palette.dark {
                            Color32::from_rgba_unmultiplied(24, 23, 30, (168.0 + 40.0 * hover) as u8)
                        } else {
                            Color32::from_rgba_unmultiplied(255, 255, 255, (172.0 + 60.0 * hover) as u8)
                        });
                        ui.painter().rect_stroke(rect, CornerRadius::same(16), Stroke::new(1.0_f32, palette.glass_edge), StrokeKind::Inside);
                        let art = Rect::from_min_size(rect.min + Vec2::splat(11.0), Vec2::splat(56.0));
                        let first = playlist.track_ids.first().and_then(|track_id| app.library.track(track_id)).cloned();
                        cover(ui, app, first.as_ref(), art, 10.0);
                        ui.painter().text(Pos2::new(rect.left() + 13.0, rect.bottom() - 40.0), egui::Align2::LEFT_CENTER, elide(ui, &playlist.name, 12.5, width - 26.0), FontId::proportional(12.5), palette.text);
                        ui.painter().text(Pos2::new(rect.left() + 13.0, rect.bottom() - 22.0), egui::Align2::LEFT_CENTER, format!("{} 首", playlist.track_ids.len()), FontId::proportional(10.0), palette.text_faint);
                        if response.clicked() { goto = Some(playlist.id.clone()); }
                        ui.add_space(12.0);
                    }
                });
                ui.add_space(12.0);
            }
            if let Some(id) = goto { app.selected_playlist = Some(id); }
        }
        return;
    };

    let Some(playlist) = app.library.playlists.iter().find(|item| item.id == id).cloned() else {
        app.selected_playlist = None;
        return;
    };
    let tracks = app.playlist_tracks(&id);

    ui.horizontal(|ui| {
        let (art, _) = ui.allocate_exact_size(Vec2::splat(96.0), Sense::hover());
        cover(ui, app, tracks.first(), art, 14.0);
        ui.add_space(16.0);
        ui.vertical(|ui| {
            if let Some((rename_id, buffer)) = &mut app.renaming {
                if rename_id == &id {
                    let response = ui.add(egui::TextEdit::singleline(buffer).desired_width(240.0).font(FontId::proportional(20.0)));
                    response.request_focus();
                    let submit = ui.input(|input| input.key_pressed(egui::Key::Enter));
                    if submit {
                        let name = buffer.clone();
                        app.rename_playlist(&id, &name);
                        app.renaming = None;
                    }
                } else {
                    ui.label(RichText::new(&playlist.name).size(22.0).strong().color(palette.text));
                }
            } else {
                ui.label(RichText::new(&playlist.name).size(22.0).strong().color(palette.text));
            }
            label(ui, &format!("{} 首 · 本地歌单", playlist.track_ids.len()), 11.5, palette.text_dim);
            ui.add_space(8.0);
            ui.horizontal(|ui| {
                if chip(ui, palette, "播放全部", true).clicked() && !tracks.is_empty() {
                    app.play_tracks(tracks.clone(), 0);
                }
                if chip(ui, palette, "重命名", false).clicked() {
                    app.renaming = Some((id.clone(), playlist.name.clone()));
                }
                if chip(ui, palette, "删除歌单", false).clicked() {
                    app.delete_playlist(&id);
                }
            });
        });
    });
    ui.add_space(16.0);

    if tracks.is_empty() {
        empty_hint(ui, palette, "这个歌单还没有歌", "在音乐库里点歌曲右侧的「+」加入");
        return;
    }
    for (index, track) in tracks.iter().enumerate() {
        if track_row(ui, app, palette, track, index, Some(&id)) {
            app.play_tracks(tracks.clone(), index);
        }
    }
}

fn search(app: &mut ZMusicApp, ui: &mut egui::Ui, palette: &Palette) {
    ui.horizontal(|ui| {
        if chip(ui, palette, "本地曲库", !app.search_online).clicked() {
            app.search_online = false;
        }
        if chip(ui, palette, "在线音源", app.search_online).clicked() {
            app.search_online = true;
            app.trigger_online_search();
        }
        ui.add_space(10.0);
        if app.search_online {
            let status = if app.service.ready { "已连接音源服务" } else { "音源服务未就绪" };
            label(ui, status, 10.5, if app.service.ready { palette.text_faint } else { palette.accent });
        }
    });
    ui.add_space(10.0);

    let (rect, _) = ui.allocate_exact_size(Vec2::new(ui.available_width().min(560.0), 42.0), Sense::hover());
    ui.painter().rect_filled(rect, CornerRadius::same(12), Color32::from_rgba_unmultiplied(255, 255, 255, if palette.dark { 18 } else { 200 }));
    ui.painter().rect_stroke(rect, CornerRadius::same(12), Stroke::new(1.0_f32, palette.glass_edge), StrokeKind::Inside);
    icons::icon(ui.painter(), Icon::Search, Pos2::new(rect.left() + 18.0, rect.center().y), 15.0, palette.text_faint, 1.5);
    let text_rect = Rect::from_min_max(Pos2::new(rect.left() + 34.0, rect.top()), Pos2::new(rect.right() - 10.0, rect.bottom()));
    let mut child = ui.new_child(egui::UiBuilder::new().max_rect(text_rect).layout(Layout::left_to_right(Align::Center)));
    let hint = if app.search_online { "搜索在线歌曲 / 歌手" } else { "搜索本地歌名 / 歌手 / 专辑" };
    let changed = child.add(egui::TextEdit::singleline(&mut app.search).frame(false).hint_text(hint).desired_width(text_rect.width()).font(FontId::proportional(13.0))).changed();
    if changed && !app.search_online {
        // 本地搜索即时生效，无需额外动作
    }

    ui.add_space(14.0);
    if app.search_online {
        online_results(app, ui, palette);
        return;
    }
    let query = app.search.trim();
    if query.is_empty() {
        empty_hint(ui, palette, "输入关键词开始搜索", "支持歌名、歌手与专辑名");
        return;
    }
    let results: Vec<Track> = filtered(app);
    section_title(ui, palette, &format!("找到 {} 首", results.len()), Some(query));
    for (index, track) in results.iter().enumerate() {
        if track_row(ui, app, palette, track, index, None) {
            app.play_tracks(results.clone(), index);
        }
    }
}

fn online_results(app: &mut ZMusicApp, ui: &mut egui::Ui, palette: &Palette) {
    if !app.settings.online_enabled {
        empty_hint(ui, palette, "在线音源未启用", "到设置 → 在线音源里打开");
        return;
    }
    if !app.service.ready {
        empty_hint(ui, palette, "音源服务未就绪", "设置 → 在线音源里点「立即启动」，需要本机安装 Node.js");
        return;
    }
    if app.online_loading {
        label(ui, "正在搜索…", 12.0, palette.text_dim);
        return;
    }
    if let Some(error) = &app.online_error {
        label(ui, error, 12.0, palette.accent);
        ui.add_space(8.0);
        if chip(ui, palette, "重试", false).clicked() {
            app.trigger_online_search();
        }
        return;
    }
    if app.search.trim().is_empty() {
        empty_hint(ui, palette, "搜索在线歌曲", "聚合酷狗 / 网易云 / 酷我 / 波点，播放时会缓存到本地");
        return;
    }
    if app.online_results.is_empty() {
        empty_hint(ui, palette, "没有找到结果", "换个关键词试试");
        return;
    }

    section_title(ui, palette, &format!("在线结果 · {} 首", app.online_results.len()), Some("点击右侧播放，首次播放会先下载到本地缓存"));
    let songs = app.online_results.clone();
    let mut play: Option<crate::online::OnlineSong> = None;
    for song in &songs {
        let (row, response) = ui.allocate_exact_size(Vec2::new(ui.available_width(), 52.0), Sense::click());
        let hover = ui.ctx().animate_bool_with_time(response.id.with("hover"), response.hovered(), 0.12);
        if hover > 0.01 {
            ui.painter().rect_filled(row, CornerRadius::same(10), Color32::from_white_alpha((hover * if palette.dark { 18.0 } else { 130.0 }) as u8));
        }
        let badge = Rect::from_min_size(Pos2::new(row.left() + 10.0, row.center().y - 9.0), Vec2::new(46.0, 18.0));
        ui.painter().rect_filled(badge, CornerRadius::same(6), Color32::from_rgba_unmultiplied(palette.accent.r(), palette.accent.g(), palette.accent.b(), 44));
        ui.painter().text(badge.center(), egui::Align2::CENTER_CENTER, &song.source, FontId::proportional(9.5), palette.accent);

        let text_x = badge.right() + 12.0;
        ui.painter().text(Pos2::new(text_x, row.center().y - 8.0), egui::Align2::LEFT_CENTER, elide(ui, &song.name, 12.5, row.width() - 230.0), FontId::proportional(12.5), palette.text);
        let sub = if song.album.trim().is_empty() { song.artist.clone() } else { format!("{} · {}", song.artist, song.album) };
        ui.painter().text(Pos2::new(text_x, row.center().y + 9.0), egui::Align2::LEFT_CENTER, elide(ui, &sub, 10.5, row.width() - 230.0), FontId::proportional(10.5), palette.text_faint);
        ui.painter().text(Pos2::new(row.right() - 76.0, row.center().y), egui::Align2::RIGHT_CENTER, fmt_time(song.duration), FontId::proportional(10.5), palette.text_faint);

        let play_rect = Rect::from_center_size(Pos2::new(row.right() - 26.0, row.center().y), Vec2::splat(28.0));
        let play_response = ui.interact(play_rect, ui.id().with(("online-play", &song.id)), Sense::click());
        let ink = if play_response.hovered() { palette.text } else { palette.text_dim };
        ui.painter().circle_filled(play_rect.center(), 13.0, Color32::from_rgba_unmultiplied(255, 255, 255, if palette.dark { 18 } else { 200 }));
        icons::icon(ui.painter(), Icon::Play, play_rect.center(), 12.0, ink, 1.6);

        if response.clicked() || play_response.clicked() {
            play = Some(song.clone());
        }
    }
    if let Some(song) = play {
        app.play_online(song);
    }
}

fn settings(app: &mut ZMusicApp, ui: &mut egui::Ui, palette: &Palette) {
    settings_card(ui, palette, "外观", |ui| {
        ui.horizontal(|ui| {
            label(ui, "主题", 12.0, palette.text_dim);
            ui.add_space(10.0);
            for (key, text) in [("dark", "深色"), ("light", "浅色")] {
                if chip(ui, palette, text, app.settings.theme == key).clicked() {
                    app.settings.theme = key.into();
                    app.settings_dirty = true;
                    crate::app::apply_theme(ui.ctx(), &app.settings);
                }
            }
        });
        ui.add_space(10.0);
        if toggle(ui, palette, "渐变背景", "关闭时使用纯色底；开启后整窗会有缓慢流动的霞光", app.settings.gradient) {
            app.settings.gradient = !app.settings.gradient;
            app.settings_dirty = true;
        }
        if toggle(ui, palette, "底栏显示歌词", "在播放器左侧显示当前歌词行", app.settings.bar_lyrics) {
            app.settings.bar_lyrics = !app.settings.bar_lyrics;
            app.settings_dirty = true;
        }
    });

    settings_card(ui, palette, "播放", |ui| {
        ui.horizontal(|ui| {
            label(ui, "播放模式", 12.0, palette.text_dim);
            ui.add_space(10.0);
            for mode in [crate::model::PlayMode::Sequential, crate::model::PlayMode::RepeatOne, crate::model::PlayMode::Shuffle] {
                if chip(ui, palette, mode.label(), app.player.mode == mode).clicked() {
                    app.player.mode = mode;
                    app.settings.play_mode = mode.as_key().into();
                    app.settings_dirty = true;
                }
            }
        });
        ui.add_space(8.0);
        ui.horizontal(|ui| {
            label(ui, "音质", 12.0, palette.text_dim);
            ui.add_space(10.0);
            for key in ["128k", "320k", "flac"] {
                if chip(ui, palette, key, app.settings.quality == key).clicked() {
                    app.settings.quality = key.into();
                    app.settings_dirty = true;
                }
            }
        });
        ui.add_space(4.0);
        label(ui, "音质设置对本地文件不生效，保留用于在线音源。", 10.5, palette.text_faint);
    });

    settings_card(ui, palette, "音乐文件夹", |ui| {
        let folders = app.library.folders.clone();
        for folder in &folders {
            ui.horizontal(|ui| {
                icons::icon(ui.painter(), Icon::Folder, ui.cursor().min + Vec2::new(8.0, 8.0), 14.0, palette.text_faint, 1.3);
                ui.add_space(20.0);
                label(ui, &elide(ui, folder, 11.5, 460.0), 11.5, palette.text_dim);
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    if chip(ui, palette, "移除", false).clicked() {
                        app.library.folders.retain(|item| item != folder);
                        app.library_dirty = true;
                    }
                });
            });
            ui.add_space(4.0);
        }
        ui.add_space(4.0);
        ui.horizontal(|ui| {
            let (rect, _) = ui.allocate_exact_size(Vec2::new(340.0, 30.0), Sense::hover());
            ui.painter().rect_filled(rect, CornerRadius::same(9), Color32::from_rgba_unmultiplied(255, 255, 255, if palette.dark { 16 } else { 200 }));
            ui.painter().rect_stroke(rect, CornerRadius::same(9), Stroke::new(1.0_f32, palette.glass_edge), StrokeKind::Inside);
            let inner = rect.shrink2(Vec2::new(10.0, 4.0));
            let mut child = ui.new_child(egui::UiBuilder::new().max_rect(inner).layout(Layout::left_to_right(Align::Center)));
            child.add(egui::TextEdit::singleline(&mut app.new_folder).frame(false).hint_text("粘贴文件夹路径").desired_width(inner.width()).font(FontId::proportional(11.5)));
            ui.add_space(8.0);
            if chip(ui, palette, "添加", false).clicked() {
                let path = app.new_folder.trim().to_string();
                if !path.is_empty() && !app.library.folders.contains(&path) {
                    app.library.folders.push(path);
                    app.new_folder.clear();
                    app.library_dirty = true;
                }
            }
            if chip(ui, palette, "立即扫描", false).clicked() { app.scan(); }
        });
    });

    let status = app.island_host.status_text();
    let exe = app.island_host.exe.as_ref().map(|path| path.to_string_lossy().to_string());
    settings_card(ui, palette, "灵动岛 · 岛仔原版", |ui| {
        label(ui, "岛体形态、吸附、悬停展开、图钉、拖动全部由岛仔原版管理，Z music 只负责启动与关闭。", 11.0, palette.text_dim);
        label(ui, "曲目 / 播放状态 / 进度通过 Windows 媒体会话同步；本地歌词写入岛仔缓存；音量共用同一条音频会话。", 11.0, palette.text_dim);
        ui.add_space(8.0);
        ui.horizontal(|ui| {
            label(ui, "状态", 11.0, palette.text_dim);
            let running = status.starts_with("运行中");
            ui.painter().circle_filled(ui.cursor().min + Vec2::new(6.0, 8.0), 3.5, if running { palette.accent } else { palette.text_faint });
            ui.add_space(16.0);
            label(ui, &status, 11.5, if running { palette.text } else { palette.text_dim });
        });
        if let Some(exe) = exe {
            label(ui, &elide(ui, &exe, 10.5, 620.0), 10.5, palette.text_faint);
        }
        ui.add_space(8.0);
        ui.horizontal(|ui| {
            if toggle(ui, palette, "随 Z music 启动", "关闭后不会自动拉起岛仔", app.settings.island.enabled) {
                app.set_island_enabled(!app.settings.island.enabled);
            }
            ui.add_space(10.0);
            if chip(ui, palette, "立即启动", false).clicked() { app.set_island_enabled(true); }
            if chip(ui, palette, "立即关闭", false).clicked() { app.set_island_enabled(false); }
        });
        ui.add_space(6.0);
        label(ui, "可执行文件（留空自动在 island/bin 查找）", 10.5, palette.text_faint);
        let (rect, _) = ui.allocate_exact_size(Vec2::new(460.0, 28.0), Sense::hover());
        ui.painter().rect_filled(rect, CornerRadius::same(8), Color32::from_rgba_unmultiplied(255, 255, 255, if palette.dark { 14 } else { 200 }));
        let inner = rect.shrink2(Vec2::new(10.0, 4.0));
        let mut child = ui.new_child(egui::UiBuilder::new().max_rect(inner).layout(Layout::left_to_right(Align::Center)));
        if child.add(egui::TextEdit::singleline(&mut app.settings.island.executable).frame(false).hint_text("island/bin/daozai.exe").desired_width(inner.width()).font(FontId::proportional(11.5))).changed() {
            app.settings_dirty = true;
        }
    });

    let service_status = app.service.status_text();
    settings_card(ui, palette, "在线音源", |ui| {
        label(ui, "搜索与取流由仓库里的 Node 服务（server.js）承担，Z music 只负责界面与播放；需要本机安装 Node.js。", 11.0, palette.text_dim);
        ui.add_space(8.0);
        if toggle(ui, palette, "启用在线音源", "关闭后不启动本地音源服务，搜索页只保留本地结果", app.settings.online_enabled) {
            app.settings.online_enabled = !app.settings.online_enabled;
            app.settings_dirty = true;
        }
        ui.add_space(4.0);
        ui.horizontal(|ui| {
            label(ui, "状态", 11.0, palette.text_dim);
            ui.add_space(8.0);
            label(ui, &service_status, 11.5, if service_status.starts_with("运行中") { palette.text } else { palette.text_faint });
            ui.add_space(10.0);
            if chip(ui, palette, "立即启动", false).clicked() {
                app.settings.online_enabled = true;
                app.settings_dirty = true;
            }
            if chip(ui, palette, "停止", false).clicked() {
                app.settings.online_enabled = false;
                app.settings_dirty = true;
            }
        });
        ui.add_space(4.0);
        label(ui, "播放的在线歌曲会缓存到 %APPDATA%\\ZMusicRS\\online-cache，重复播放不再下载。", 10.5, palette.text_faint);
    });

    let kugou_state = if app.account.kugou_logged_in {
        let name = if app.account.kugou_name.is_empty() { String::new() } else { format!(" · {}", app.account.kugou_name) };
        let vip = if app.account.kugou_vip { " · VIP" } else { "" };
        format!("已登录{name}{vip}")
    } else {
        "未登录".into()
    };
    let bodian_state = if app.account.bodian_logged_in {
        let name = if app.account.bodian_name.is_empty() { String::new() } else { format!(" · {}", app.account.bodian_name) };
        format!("已登录{name}")
    } else if app.account.bodian_connected {
        "已连接 · 未登录".into()
    } else {
        "未连接".into()
    };
    settings_card(ui, palette, "账号与登录", |ui| {
        ui.horizontal(|ui| {
            label(ui, "酷狗", 11.5, palette.text_dim);
            ui.add_space(8.0);
            let color = if app.account.kugou_logged_in { palette.text } else { palette.text_faint };
            label(ui, &kugou_state, 11.5, color);
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                if chip(ui, palette, "刷新", false).clicked() {
                    app.refresh_account();
                }
                if chip(ui, palette, if app.account.kugou_logged_in { "重新登录" } else { "扫码登录" }, true).clicked() {
                    app.open_login();
                }
            });
        });
        ui.add_space(6.0);
        ui.horizontal(|ui| {
            label(ui, "波点", 11.5, palette.text_dim);
            ui.add_space(8.0);
            let color = if app.account.bodian_logged_in { palette.text } else { palette.text_faint };
            label(ui, &bodian_state, 11.5, color);
        });
        ui.add_space(10.0);
        ui.horizontal(|ui| {
            if chip(ui, palette, "每日签到", true).clicked() {
                app.sign_in();
            }
            ui.add_space(8.0);
            label(ui, "酷狗领取一天 VIP、听歌奖励；波点同步签到", 10.5, palette.text_faint);
        });
    });

    settings_card(ui, palette, "WebDAV 同步", |ui| {
        label(ui, "把曲库、歌单与收藏同步到自己的 WebDAV（坚果云、群晖等）。合并策略：歌单按名字并集，收藏取并集。", 11.0, palette.text_dim);
        ui.add_space(10.0);
        ui.horizontal(|ui| {
            label(ui, "地址", 11.0, palette.text_dim);
            ui.add_space(8.0);
            if glass_input(ui, palette, 380.0, &mut app.settings.sync.base_url, "https://dav.example.com/dav", false) {
                app.settings_dirty = true;
            }
        });
        ui.add_space(6.0);
        ui.horizontal(|ui| {
            label(ui, "目录", 11.0, palette.text_dim);
            ui.add_space(8.0);
            if glass_input(ui, palette, 220.0, &mut app.settings.sync.directory, "/BeansMusic", false) {
                app.settings_dirty = true;
            }
            ui.add_space(10.0);
            label(ui, "用户名", 11.0, palette.text_dim);
            ui.add_space(6.0);
            if glass_input(ui, palette, 160.0, &mut app.settings.sync.username, "可选", false) {
                app.settings_dirty = true;
            }
        });
        ui.add_space(6.0);
        ui.horizontal(|ui| {
            label(ui, "密码", 11.0, palette.text_dim);
            ui.add_space(8.0);
            if glass_input(ui, palette, 220.0, &mut app.settings.sync.password, "可选", true) {
                app.settings_dirty = true;
            }
            ui.add_space(12.0);
            if chip(ui, palette, "测试连接", false).clicked() && !app.sync_busy {
                app.test_sync();
            }
            if chip(ui, palette, if app.sync_busy { "同步中…" } else { "立即同步" }, true).clicked() && !app.sync_busy {
                app.start_sync();
            }
        });
        if !app.sync_message.is_empty() {
            ui.add_space(6.0);
            label(ui, &app.sync_message, 11.0, palette.text_faint);
        }
    });

    settings_card(ui, palette, "关于", |ui| {
        label(ui, "Z music · Rust + egui 重构版", 12.5, palette.text);
        label(ui, concat!("版本 ", env!("CARGO_PKG_VERSION"), " · 本地曲库 / 歌词 / 歌单 / 液态玻璃界面"), 10.5, palette.text_faint);
        label(ui, "快捷键：空格 播放/暂停 · Ctrl+←/→ 上一首/下一首 · ↑/↓ 音量 · Esc 关闭浮层", 10.5, palette.text_faint);
    });
}

fn settings_card(ui: &mut egui::Ui, palette: &Palette, title: &str, add: impl FnOnce(&mut egui::Ui)) {
    let width = ui.available_width();
    let (rect, _) = ui.allocate_exact_size(Vec2::new(width, 0.0), Sense::hover());
    let _ = rect;
    theme::card(ui, palette, 18.0, false, |ui| {
        ui.set_width(width - 34.0);
        ui.label(RichText::new(title).size(14.0).strong().color(palette.text));
        ui.add_space(10.0);
        add(ui);
    });
    ui.add_space(12.0);
}

/// 玻璃开关
fn toggle(ui: &mut egui::Ui, palette: &Palette, title: &str, hint: &str, value: bool) -> bool {
    let (rect, response) = ui.allocate_exact_size(Vec2::new(ui.available_width().min(520.0), 34.0), Sense::click());
    let mut clicked = false;
    ui.horizontal(|ui| {
        ui.painter().text(Pos2::new(rect.left(), rect.center().y), egui::Align2::LEFT_CENTER, title, FontId::proportional(12.0), palette.text);
        ui.painter().text(Pos2::new(rect.left() + 120.0, rect.center().y), egui::Align2::LEFT_CENTER, elide(ui, hint, 10.5, rect.width() - 210.0), FontId::proportional(10.5), palette.text_faint);
        let switch = Rect::from_center_size(Pos2::new(rect.right() - 24.0, rect.center().y), Vec2::new(42.0, 22.0));
        ui.painter().rect_filled(switch, CornerRadius::same(11), if value { palette.accent } else { Color32::from_white_alpha(if palette.dark { 30 } else { 40 }) });
        let knob_x = if value { switch.right() - 11.0 } else { switch.left() + 11.0 };
        ui.painter().circle_filled(Pos2::new(knob_x, switch.center().y), 8.0, Color32::from_rgb(252, 250, 246));
    });
    if response.clicked() { clicked = true; }
    clicked
}


/// 玻璃输入框，返回是否改动。
fn glass_input(ui: &mut egui::Ui, palette: &Palette, width: f32, buffer: &mut String, hint: &str, password: bool) -> bool {
    let (rect, _) = ui.allocate_exact_size(Vec2::new(width, 30.0), Sense::hover());
    ui.painter().rect_filled(rect, CornerRadius::same(9), Color32::from_rgba_unmultiplied(255, 255, 255, if palette.dark { 16 } else { 200 }));
    ui.painter().rect_stroke(rect, CornerRadius::same(9), Stroke::new(1.0_f32, palette.glass_edge), StrokeKind::Inside);
    let inner = rect.shrink2(Vec2::new(10.0, 4.0));
    let mut child = ui.new_child(egui::UiBuilder::new().max_rect(inner).layout(Layout::left_to_right(Align::Center)));
    let mut edit = egui::TextEdit::singleline(buffer).frame(false).hint_text(hint).desired_width(inner.width()).font(FontId::proportional(11.5));
    if password { edit = edit.password(true); }
    child.add(edit).changed()
}

// ───────────────────────────── 列表行 ─────────────────────────────

fn track_row(ui: &mut egui::Ui, app: &mut ZMusicApp, palette: &Palette, track: &Track, index: usize, playlist: Option<&str>) -> bool {
    let width = ui.available_width();
    let (rect, response) = ui.allocate_exact_size(Vec2::new(width, ROW_H), Sense::click());
    let hover = ui.ctx().animate_bool_with_time(response.id.with("hover"), response.hovered(), 0.12);
    let playing = app.player.current().map(|current| current.id == track.id).unwrap_or(false);

    if playing {
        ui.painter().rect_filled(rect, CornerRadius::same(10), Color32::from_rgba_unmultiplied(palette.accent.r(), palette.accent.g(), palette.accent.b(), if palette.dark { 34 } else { 52 }));
    } else if hover > 0.01 {
        ui.painter().rect_filled(rect, CornerRadius::same(10), Color32::from_white_alpha((hover * if palette.dark { 16.0 } else { 120.0 }) as u8));
    }

    let art = Rect::from_min_size(Pos2::new(rect.left() + 8.0, rect.top() + 7.0), Vec2::splat(32.0));
    cover(ui, app, Some(track), art, 8.0);

    let title_x = art.right() + 12.0;
    let title_color = if playing { palette.accent } else { palette.text };
    ui.painter().text(Pos2::new(title_x, rect.center().y - 8.0), egui::Align2::LEFT_CENTER, elide(ui, &track.title, 12.5, width * 0.38), FontId::proportional(12.5), title_color);
    let artist = if track.artist.trim().is_empty() { "未知艺术家" } else { track.artist.as_str() };
    let sub = if track.album.trim().is_empty() { artist.to_string() } else { format!("{artist} · {}", track.album) };
    ui.painter().text(Pos2::new(title_x, rect.center().y + 9.0), egui::Align2::LEFT_CENTER, elide(ui, &sub, 10.5, width * 0.38), FontId::proportional(10.5), palette.text_faint);

    // 右侧操作区：时长、收藏、加入歌单/移除
    let mut action_x = rect.right() - 12.0;
    ui.painter().text(Pos2::new(action_x, rect.center().y), egui::Align2::RIGHT_CENTER, fmt_time(track.duration), FontId::proportional(10.5), palette.text_faint);
    action_x -= 44.0;

    let icon_rect = Rect::from_center_size(Pos2::new(action_x, rect.center().y), Vec2::splat(24.0));
    let favorite = app.library.is_favorite(&track.id);
    let fav_response = ui.interact(icon_rect, ui.id().with(("fav", &track.id)), Sense::click());
    let fav_hover = fav_response.hovered();
    icons::icon(ui.painter(), if favorite { Icon::HeartFilled } else { Icon::Heart }, icon_rect.center(), 14.0, if favorite { palette.accent } else if fav_hover { palette.text } else { palette.text_faint }, 1.4);
    if fav_response.clicked() {
        app.toggle_favorite(&track.id);
    }
    action_x -= 30.0;

    let add_rect = Rect::from_center_size(Pos2::new(action_x, rect.center().y), Vec2::splat(24.0));
    let add_response = ui.interact(add_rect, ui.id().with(("add", &track.id)), Sense::click());
    let add_icon = if playlist.is_some() { Icon::Trash } else { Icon::Plus };
    icons::icon(ui.painter(), add_icon, add_rect.center(), 14.0, if add_response.hovered() { palette.text } else { palette.text_faint }, 1.4);
    if add_response.clicked() {
        if let Some(playlist_id) = playlist {
            app.remove_from_playlist(playlist_id, &track.id);
        } else if let Some(selected) = app.selected_playlist.clone() {
            if let Some(playlist) = app.library.playlists.iter_mut().find(|item| item.id == selected) {
                if !playlist.track_ids.contains(&track.id) {
                    playlist.track_ids.push(track.id.clone());
                    app.library_dirty = true;
                    app.toast("已加入歌单");
                }
            }
        } else {
            app.toast("先在左侧选择一个歌单");
        }
    }

    // 右键菜单：加入指定歌单 / 收藏 / 播放
    let id_for_menu = track.id.clone();
    let mut target_playlist: Option<String> = None;
    let mut play = false;
    let mut toggle_fav = false;
    response.context_menu(|ui| {
        if ui.button("播放").clicked() { play = true; ui.close_menu(); }
        if ui.button(if app.library.is_favorite(&id_for_menu) { "取消收藏" } else { "收藏" }).clicked() {
            toggle_fav = true;
            ui.close_menu();
        }
        ui.separator();
        ui.label(RichText::new("加入歌单").size(11.0).color(palette.text_dim));
        for playlist in app.library.playlists.clone() {
            if ui.button(playlist.name.clone()).clicked() {
                target_playlist = Some(playlist.id);
                ui.close_menu();
            }
        }
    });
    if let Some(playlist_id) = target_playlist {
        if let Some(playlist) = app.library.playlists.iter_mut().find(|item| item.id == playlist_id) {
            if !playlist.track_ids.contains(&id_for_menu) {
                playlist.track_ids.push(id_for_menu.clone());
                app.library_dirty = true;
                app.toast("已加入歌单");
            }
        }
    }
    if toggle_fav { app.toggle_favorite(&id_for_menu); }

    let clicked = response.clicked();
    let _ = index;
    clicked || play
}

// ───────────────────────────── 播放器底栏 ─────────────────────────────

pub fn player_bar(app: &mut ZMusicApp, ctx: &egui::Context) {
    let palette = app.palette();
    egui::TopBottomPanel::bottom("player")
        .exact_height(BAR_H)
        .frame(egui::Frame::NONE.inner_margin(egui::Margin { left: 14, right: 14, top: 4, bottom: 10 }))
        .show(ctx, |ui| {
            let rect = ui.max_rect();
            ui.painter().rect_filled(rect.translate(Vec2::new(0.0, 4.0)), CornerRadius::same(18), Color32::from_black_alpha(if palette.dark { 60 } else { 18 }));
            ui.painter().rect_filled(rect, CornerRadius::same(18), palette.panel);
            ui.painter().rect_stroke(rect, CornerRadius::same(18), Stroke::new(1.0_f32, palette.glass_edge), StrokeKind::Inside);
            theme::paint_top_highlight(ui.painter(), rect, 18.0, &palette);

            let inner = rect.shrink2(Vec2::new(14.0, 10.0));
            let mut child = ui.new_child(egui::UiBuilder::new().max_rect(inner).layout(Layout::left_to_right(Align::Center)));
            player_contents(app, &mut child, &palette);
        });
}

fn round_play_button(ui: &mut egui::Ui, palette: &Palette, playing: bool) -> egui::Response {
    let (rect, response) = ui.allocate_exact_size(Vec2::splat(46.0), Sense::click());
    let hover = ui.ctx().animate_bool_with_time(response.id.with("hover"), response.hovered(), 0.12);
    let center = rect.center();
    let fill = if palette.dark { Color32::from_rgb(246, 243, 238) } else { Color32::from_rgb(26, 26, 30) };
    let ink = if palette.dark { Color32::from_rgb(22, 20, 26) } else { Color32::from_rgb(252, 250, 246) };
    ui.painter().circle_filled(center + Vec2::new(0.0, 2.0), 22.0 + hover, Color32::from_black_alpha(if palette.dark { 70 } else { 46 }));
    ui.painter().circle_filled(center, 21.0 + hover * 0.8, fill);
    ui.painter().circle_stroke(center, 21.0 + hover * 0.8, Stroke::new(1.0_f32, Color32::from_white_alpha(if palette.dark { 40 } else { 70 })));
    icons::icon(ui.painter(), if playing { Icon::Pause } else { Icon::Play }, center, 16.0, ink, 2.0);
    response
}

fn player_contents(app: &mut ZMusicApp, ui: &mut egui::Ui, palette: &Palette) {
    let current = app.player.current().cloned();
    let art = Rect::from_min_size(ui.cursor().min + Vec2::new(0.0, 4.0), Vec2::splat(56.0));
    cover(ui, app, current.as_ref(), art, 14.0);
    ui.add_space(68.0);

    ui.vertical(|ui| {
        ui.add_space(2.0);
        let (title, artist) = match &current {
            Some(track) => (track.title.clone(), if track.artist.trim().is_empty() { "未知艺术家".to_string() } else { track.artist.clone() }),
            None => ("未在播放".into(), "选择一首歌开始".into()),
        };
        ui.label(RichText::new(elide(ui, &title, 13.0, 230.0)).size(13.0).strong().color(palette.text));
        label(ui, &elide(ui, &artist, 10.5, 230.0), 10.5, palette.text_dim);
        if app.settings.bar_lyrics {
            let line = app.lyrics.current(app.player.position()).unwrap_or("").to_string();
            if !line.is_empty() {
                label(ui, &elide(ui, &line, 10.5, 230.0), 10.5, palette.accent);
            } else {
                label(ui, "暂无歌词", 10.5, palette.text_faint);
            }
        }
    });

    ui.add_space(14.0);
    let center_width = (ui.available_width() - 268.0).max(260.0);
    ui.vertical(|ui| {
        ui.set_width(center_width);
        ui.horizontal(|ui| {
            let gap = ((center_width - 244.0) * 0.5).max(0.0);
            ui.add_space(gap);
            let mode_icon = match app.player.mode {
                crate::model::PlayMode::Sequential => Icon::Repeat,
                crate::model::PlayMode::RepeatOne => Icon::RepeatOne,
                crate::model::PlayMode::Shuffle => Icon::Shuffle,
            };
            if icon_button(ui, palette, mode_icon, Vec2::splat(28.0), false).clicked() {
                app.player.mode = app.player.mode.next();
                app.settings.play_mode = app.player.mode.as_key().into();
                app.settings_dirty = true;
            }
            if icon_button(ui, palette, Icon::Prev, Vec2::splat(30.0), false).clicked() { app.queue_prev(); }
            ui.add_space(2.0);
            if round_play_button(ui, palette, app.player.playing).clicked() { app.player.toggle(); }
            ui.add_space(2.0);
            if icon_button(ui, palette, Icon::Next, Vec2::splat(30.0), false).clicked() { app.queue_next(); }
            let favorite = current.as_ref().map(|track| app.library.is_favorite(&track.id)).unwrap_or(false);
            let heart = if favorite { Icon::HeartFilled } else { Icon::Heart };
            if icon_button(ui, palette, heart, Vec2::splat(28.0), false).clicked() {
                if let Some(track) = &current { app.toggle_favorite(&track.id); }
            }
        });
        ui.add_space(2.0);
        ui.horizontal(|ui| {
            let duration = app.player.duration().max(0.001);
            let ratio = (app.player.position() / duration).clamp(0.0, 1.0) as f32;
            label(ui, &fmt_time(app.player.position()), 10.0, palette.text_faint);
            ui.add_space(8.0);
            let slider_width = center_width - 104.0;
            let (_, seek) = slider(ui, palette, ratio, slider_width.max(120.0), 16.0);
            if let Some(ratio) = seek { app.player.seek_ratio(ratio); }
            ui.add_space(8.0);
            label(ui, &fmt_time(app.player.duration()), 10.0, palette.text_faint);
        });
    });

    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
        if icon_button(ui, palette, Icon::Island, Vec2::splat(30.0), false).clicked() {
            app.set_island_enabled(!app.settings.island.enabled);
        }
        if icon_button(ui, palette, Icon::Queue, Vec2::splat(30.0), false).clicked() {
            app.queue_open = !app.queue_open;
        }
        if icon_button(ui, palette, Icon::Lyrics, Vec2::splat(30.0), false).clicked() {
            app.lyrics_open = !app.lyrics_open;
        }
        ui.add_space(4.0);
        let volume_icon = if app.player.volume <= 0.001 { Icon::VolumeMute } else { Icon::Volume };
        if icon_button(ui, palette, volume_icon, Vec2::splat(28.0), false).clicked() {
            let volume = if app.player.volume > 0.001 { 0.0 } else { app.settings.last_volume.max(0.6) };
            app.player.set_volume(volume);
            app.settings.last_volume = volume;
            app.settings_dirty = true;
        }
        let (_, volume) = slider_styled(ui, palette, app.player.volume, 88.0, 16.0, false);
        if let Some(volume) = volume {
            app.player.set_volume(volume);
            app.settings.last_volume = volume;
            app.settings_dirty = true;
        }
        ui.add_space(6.0);
        let layer_label = if app.settings.stream_layer == "auto" { "自动" } else { "兼容" };
        if chip(ui, palette, layer_label, false).clicked() {
            app.settings.stream_layer = if app.settings.stream_layer == "auto" { "compat".into() } else { "auto".into() };
            app.settings_dirty = true;
        }
        ui.add_space(4.0);
        // 音质：标准 / 高品质 / 无损 轮换
        let quality_label = match app.settings.quality.as_str() {
            "flac" => "无损",
            "320k" => "高品质",
            _ => "标准",
        };
        if chip(ui, palette, quality_label, false).clicked() {
            app.settings.quality = match app.settings.quality.as_str() {
                "128k" => "320k".into(),
                "320k" => "flac".into(),
                _ => "128k".into(),
            };
            app.settings_dirty = true;
        }
    });
}

// ───────────────────────────── 队列抽屉 ─────────────────────────────

pub fn queue_panel(app: &mut ZMusicApp, ctx: &egui::Context) {
    let palette = app.palette();
    egui::SidePanel::right("queue")
        .exact_width(326.0)
        .resizable(false)
        .frame(egui::Frame::NONE.inner_margin(egui::Margin { left: 6, right: 14, top: 8, bottom: 8 }))
        .show(ctx, |ui| {
            let rect = ui.max_rect();
            ui.painter().rect_filled(rect, CornerRadius::same(18), palette.panel);
            ui.painter().rect_stroke(rect, CornerRadius::same(18), Stroke::new(1.0_f32, palette.glass_edge), StrokeKind::Inside);
            theme::paint_top_highlight(ui.painter(), rect, 18.0, &palette);

            let inner = rect.shrink(14.0);
            let mut ui = ui.new_child(egui::UiBuilder::new().max_rect(inner).layout(Layout::top_down(Align::LEFT)));
            ui.horizontal(|ui| {
                ui.label(RichText::new("播放队列").size(14.0).strong().color(palette.text));
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    if icon_button(ui, &palette, Icon::Close, Vec2::splat(24.0), false).clicked() {
                        app.queue_open = false;
                    }
                });
            });
            label(&mut ui, &format!("{} 首 · 当前第 {} 首", app.player.queue.len(), app.player.index + 1), 10.5, palette.text_faint);
            ui.add_space(8.0);

            let queue = app.player.queue.clone();
            let mut play_index = None;
            egui::ScrollArea::vertical().auto_shrink([false, false]).show(&mut ui, |ui| {
                for (index, track) in queue.iter().enumerate() {
                    let current = index == app.player.index;
                    let (row, response) = ui.allocate_exact_size(Vec2::new(ui.available_width(), 38.0), Sense::click());
                    let hover = ui.ctx().animate_bool_with_time(response.id.with("hover"), response.hovered(), 0.12);
                    if current {
                        ui.painter().rect_filled(row, CornerRadius::same(9), Color32::from_rgba_unmultiplied(palette.accent.r(), palette.accent.g(), palette.accent.b(), 40));
                    } else if hover > 0.01 {
                        ui.painter().rect_filled(row, CornerRadius::same(9), Color32::from_white_alpha((hover * if palette.dark { 16.0 } else { 120.0 }) as u8));
                    }
                    let art = Rect::from_min_size(Pos2::new(row.left() + 6.0, row.top() + 5.0), Vec2::splat(28.0));
                    cover(ui, app, Some(track), art, 7.0);
                    ui.painter().text(Pos2::new(art.right() + 10.0, row.center().y - 7.0), egui::Align2::LEFT_CENTER, elide(ui, &track.title, 11.5, row.width() - 90.0), FontId::proportional(11.5), if current { palette.accent } else { palette.text });
                    ui.painter().text(Pos2::new(art.right() + 10.0, row.center().y + 8.0), egui::Align2::LEFT_CENTER, fmt_time(track.duration), FontId::proportional(9.5), palette.text_faint);
                    if response.clicked() { play_index = Some(index); }
                }
            });
            if let Some(index) = play_index {
                let queue = app.player.queue.clone();
                app.play_tracks(queue, index);
            }
        });
}

// ───────────────────────────── 歌词页 ─────────────────────────────

pub fn lyrics_overlay(app: &mut ZMusicApp, ctx: &egui::Context) {
    let palette = app.palette();
    egui::Area::new(egui::Id::new("lyrics-overlay"))
        .fixed_pos(Pos2::ZERO)
        .order(egui::Order::Foreground)
        .show(ctx, |ui| {
            let screen = ctx.screen_rect();
            ui.painter().rect_filled(screen, 0.0, Color32::from_rgba_unmultiplied(6, 6, 9, 200));

            let card = Rect::from_center_size(
                screen.center(),
                Vec2::new((screen.width() - 150.0).min(1000.0), (screen.height() - 130.0).min(680.0)),
            );

            // 点卡片外面关闭
            let scrim = ui.interact(screen, ui.id().with("lyric-scrim"), Sense::click());
            if scrim.clicked() {
                if let Some(pos) = scrim.interact_pointer_pos() {
                    if !card.contains(pos) { app.lyrics_open = false; }
                }
            }

            theme::glass_surface(ui.painter(), card, 22.0, &palette, true);

            let close = Rect::from_min_size(Pos2::new(card.right() - 48.0, card.top() + 16.0), Vec2::splat(28.0));
            let close_response = ui.interact(close, ui.id().with("lyric-close"), Sense::click());
            let close_color = if close_response.hovered() { palette.text } else { palette.text_faint };
            icons::icon(ui.painter(), Icon::Close, close.center(), 14.0, close_color, 1.6);
            if close_response.clicked() { app.lyrics_open = false; }

            let inner = card.shrink(30.0);
            let mut row = ui.new_child(egui::UiBuilder::new().max_rect(inner).layout(Layout::left_to_right(Align::Min)));

            // 左：大封面与曲目
            let current = app.player.current().cloned();
            row.vertical(|ui| {
                ui.set_width(300.0);
                let (art, _) = ui.allocate_exact_size(Vec2::splat(300.0), Sense::hover());
                cover(ui, app, current.as_ref(), art, 20.0);
                ui.add_space(18.0);
                let title = current.as_ref().map(|track| track.title.clone()).unwrap_or_else(|| "未在播放".into());
                ui.label(RichText::new(elide(ui, &title, 22.0, 296.0)).size(22.0).strong().color(palette.text));
                let artist = current.as_ref().map(|track| if track.artist.trim().is_empty() { "未知艺术家".to_string() } else { track.artist.clone() }).unwrap_or_default();
                label(ui, &elide(ui, &artist, 12.0, 296.0), 12.0, palette.text_dim);
                ui.add_space(16.0);
                ui.horizontal(|ui| {
                    if icon_button(ui, &palette, if app.player.playing { Icon::Pause } else { Icon::Play }, Vec2::splat(42.0), true).clicked() {
                        app.player.toggle();
                    }
                    ui.add_space(6.0);
                    if icon_button(ui, &palette, Icon::Prev, Vec2::splat(34.0), false).clicked() { app.queue_prev(); }
                    if icon_button(ui, &palette, Icon::Next, Vec2::splat(34.0), false).clicked() { app.queue_next(); }
                });
            });

            row.add_space(30.0);

            // 右：歌词
            row.vertical(|ui| {
                ui.set_width((inner.width() - 340.0).max(240.0));
                ui.horizontal(|ui| {
                    ui.label(RichText::new("歌词").size(14.0).strong().color(palette.text));
                    ui.add_space(8.0);
                    label(ui, &format!("{} 行", app.lyrics.lines.len()), 10.5, palette.text_faint);
                });
                ui.add_space(12.0);
                if app.lyrics.lines.is_empty() {
                    label(ui, "这首歌没有本地歌词文件（与音频同名的 .lrc）", 12.0, palette.text_faint);
                    return;
                }
                let position = app.player.position();
                let active = app.lyrics.index_at(position).unwrap_or(0);
                let mut seek_to = None;
                let line_height = 36.0;
                let scroll_offset = (active as f32 * line_height - 110.0).max(0.0);
                egui::ScrollArea::vertical()
                    .auto_shrink([false, false])
                    .vertical_scroll_offset(scroll_offset)
                    .show(ui, |ui| {
                        for (index, (time, text)) in app.lyrics.lines.iter().enumerate() {
                            let is_active = index == active;
                            let (line, response) = ui.allocate_exact_size(Vec2::new(ui.available_width(), line_height), Sense::click());
                            if is_active {
                                ui.painter().rect_filled(line.shrink2(Vec2::new(0.0, 4.0)), CornerRadius::same(9), Color32::from_rgba_unmultiplied(palette.accent.r(), palette.accent.g(), palette.accent.b(), 46));
                            } else if response.hovered() {
                                ui.painter().rect_filled(line.shrink2(Vec2::new(0.0, 4.0)), CornerRadius::same(9), Color32::from_white_alpha(14));
                            }
                            let color = if is_active { palette.accent } else if response.hovered() { palette.text } else { palette.text_dim };
                            let size = if is_active { 16.0 } else { 13.5 };
                            let shown = elide(ui, text, size, line.width() - 24.0);
                            ui.painter().text(Pos2::new(line.left() + 12.0, line.center().y), egui::Align2::LEFT_CENTER, shown, FontId::proportional(size), color);
                            if response.clicked() { seek_to = Some(*time); }
                        }
                    });
                if let Some(time) = seek_to {
                    app.player.seek_to(time);
                }
            });
        });
}

// ───────────────────────────── 扫码登录 ─────────────────────────────

pub fn login_overlay(app: &mut ZMusicApp, ctx: &egui::Context) {
    let palette = app.palette();
    if let Some(login) = app.login.as_mut() {
        if login.texture.is_none() {
            if let Some(image) = login.image.clone() {
                login.texture = Some(ctx.load_texture("kugou-qr", image, egui::TextureOptions::LINEAR));
            }
        }
    }
    let Some(login) = &app.login else { return };
    let status = login.status.clone();
    let texture = login.texture.clone();
    let expired = status.contains("过期");

    egui::Area::new(egui::Id::new("login-overlay"))
        .fixed_pos(Pos2::ZERO)
        .order(egui::Order::Foreground)
        .show(ctx, |ui| {
            let screen = ctx.screen_rect();
            ui.painter().rect_filled(screen, 0.0, Color32::from_rgba_unmultiplied(6, 6, 9, 210));
            let card = Rect::from_center_size(screen.center(), Vec2::new(380.0, 486.0));
            theme::glass_surface(ui.painter(), card, 22.0, &palette, true);

            ui.painter().text(Pos2::new(card.center().x, card.top() + 34.0), egui::Align2::CENTER_CENTER, "扫码登录酷狗", FontId::proportional(17.0), palette.text);
            ui.painter().text(Pos2::new(card.center().x, card.top() + 56.0), egui::Align2::CENTER_CENTER, "登录后可用会员曲库与更高音质", FontId::proportional(10.5), palette.text_faint);

            let qr = Rect::from_center_size(Pos2::new(card.center().x, card.top() + 214.0), Vec2::splat(236.0));
            ui.painter().rect_filled(qr.expand(8.0), CornerRadius::same(14), Color32::from_rgb(248, 246, 242));
            match texture {
                Some(texture) => {
                    ui.put(qr, egui::Image::new((texture.id(), qr.size())).corner_radius(CornerRadius::same(10)));
                }
                None => {
                    ui.painter().text(qr.center(), egui::Align2::CENTER_CENTER, "二维码加载中…", FontId::proportional(13.0), Color32::from_rgb(90, 90, 96));
                }
            }
            if expired {
                ui.painter().rect_filled(qr, CornerRadius::same(10), Color32::from_rgba_unmultiplied(12, 12, 16, 190));
                ui.painter().text(qr.center(), egui::Align2::CENTER_CENTER, "已过期", FontId::proportional(16.0), Color32::WHITE);
            }

            let status_color = if expired { palette.accent } else { palette.text_dim };
            ui.painter().text(Pos2::new(card.center().x, card.top() + 348.0), egui::Align2::CENTER_CENTER, &status, FontId::proportional(12.0), status_color);

            // 底部按钮：刷新 / 关闭
            let refresh = Rect::from_center_size(Pos2::new(card.center().x - 62.0, card.bottom() - 42.0), Vec2::new(104.0, 32.0));
            let close = Rect::from_center_size(Pos2::new(card.center().x + 62.0, card.bottom() - 42.0), Vec2::new(104.0, 32.0));
            let refresh_response = ui.interact(refresh, ui.id().with("login-refresh"), Sense::click());
            let close_response = ui.interact(close, ui.id().with("login-close"), Sense::click());
            ui.painter().rect_filled(refresh, CornerRadius::same(10), palette.accent);
            ui.painter().text(refresh.center(), egui::Align2::CENTER_CENTER, "刷新二维码", FontId::proportional(12.0), palette.accent_text);
            ui.painter().rect_filled(close, CornerRadius::same(10), Color32::from_rgba_unmultiplied(255, 255, 255, if palette.dark { 18 } else { 200 }));
            ui.painter().rect_stroke(close, CornerRadius::same(10), Stroke::new(1.0_f32, palette.glass_edge), StrokeKind::Inside);
            ui.painter().text(close.center(), egui::Align2::CENTER_CENTER, "关闭", FontId::proportional(12.0), palette.text);

            if refresh_response.clicked() { app.open_login(); }
            if close_response.clicked() { app.close_login(); }

            let scrim = ui.interact(screen, ui.id().with("login-scrim"), Sense::click());
            if scrim.clicked() {
                if let Some(pos) = scrim.interact_pointer_pos() {
                    if !card.contains(pos) { app.close_login(); }
                }
            }
        });
}

// ───────────────────────────── 歌单集市详情 ─────────────────────────────

pub fn market_overlay(app: &mut ZMusicApp, ctx: &egui::Context) {
    let palette = app.palette();
    let Some(playlist) = app.market_open.clone() else { return };

    egui::Area::new(egui::Id::new("market-overlay"))
        .fixed_pos(Pos2::ZERO)
        .order(egui::Order::Foreground)
        .show(ctx, |ui| {
            let screen = ctx.screen_rect();
            ui.painter().rect_filled(screen, 0.0, Color32::from_rgba_unmultiplied(6, 6, 9, 205));
            let card = Rect::from_center_size(
                screen.center(),
                Vec2::new((screen.width() - 200.0).min(760.0), (screen.height() - 150.0).min(600.0)),
            );
            theme::glass_surface(ui.painter(), card, 22.0, &palette, true);

            let close = Rect::from_min_size(Pos2::new(card.right() - 46.0, card.top() + 16.0), Vec2::splat(28.0));
            let close_response = ui.interact(close, ui.id().with("market-close"), Sense::click());
            icons::icon(ui.painter(), Icon::Close, close.center(), 14.0, if close_response.hovered() { palette.text } else { palette.text_faint }, 1.6);
            if close_response.clicked() { app.close_market(); }

            ui.painter().text(Pos2::new(card.left() + 26.0, card.top() + 32.0), egui::Align2::LEFT_CENTER, elide(ui, &playlist.name, 17.0, card.width() - 90.0), FontId::proportional(17.0), palette.text);
            let meta = format!("{} · {} · {} 首", playlist.source, if playlist.creator.is_empty() { "在线歌单" } else { &playlist.creator }, app.market_songs.len());
            ui.painter().text(Pos2::new(card.left() + 26.0, card.top() + 56.0), egui::Align2::LEFT_CENTER, meta, FontId::proportional(10.5), palette.text_faint);

            // 操作按钮
            let play_all = Rect::from_min_size(Pos2::new(card.left() + 26.0, card.top() + 74.0), Vec2::new(96.0, 30.0));
            let add_all = Rect::from_min_size(Pos2::new(card.left() + 132.0, card.top() + 74.0), Vec2::new(120.0, 30.0));
            let play_response = ui.interact(play_all, ui.id().with("market-play-all"), Sense::click());
            let add_response = ui.interact(add_all, ui.id().with("market-add-all"), Sense::click());
            ui.painter().rect_filled(play_all, CornerRadius::same(9), palette.accent);
            ui.painter().text(play_all.center(), egui::Align2::CENTER_CENTER, "播放全部", FontId::proportional(11.5), palette.accent_text);
            ui.painter().rect_filled(add_all, CornerRadius::same(9), Color32::from_rgba_unmultiplied(255, 255, 255, if palette.dark { 18 } else { 200 }));
            ui.painter().rect_stroke(add_all, CornerRadius::same(9), Stroke::new(1.0_f32, palette.glass_edge), StrokeKind::Inside);
            ui.painter().text(add_all.center(), egui::Align2::CENTER_CENTER, "整单加入本地歌单", FontId::proportional(11.5), palette.text);

            let songs = app.market_songs.clone();
            if play_response.clicked() && !songs.is_empty() {
                app.play_online(songs[0].clone());
            }
            if add_response.clicked() {
                let Some(target) = app.selected_playlist.clone() else {
                    app.toast("先在左侧选择一个歌单");
                    return;
                };
                // 在线歌曲要落盘之后才有本地 id，这里先建歌单条目占位没有意义；
                // 改为提示按单曲加入，避免把 online: 的临时 id 写进曲库。
                let _ = target;
                app.toast("请先播放一次（下载后）再单曲加入歌单");
            }

            // 歌曲列表
            let list_rect = Rect::from_min_max(
                Pos2::new(card.left() + 26.0, card.top() + 118.0),
                Pos2::new(card.right() - 26.0, card.bottom() - 20.0),
            );
            let mut list_ui = ui.new_child(egui::UiBuilder::new().max_rect(list_rect).layout(Layout::top_down(Align::LEFT)));
            if app.market_loading {
                label(&mut list_ui, "正在读取歌单…", 12.0, palette.text_dim);
            } else if let Some(error) = &app.market_error {
                label(&mut list_ui, error, 12.0, palette.accent);
            } else if songs.is_empty() {
                label(&mut list_ui, "这个歌单没有可播放的歌曲", 12.0, palette.text_faint);
            } else {
                let mut play: Option<crate::online::OnlineSong> = None;
                egui::ScrollArea::vertical().auto_shrink([false, false]).show(&mut list_ui, |ui| {
                    for (index, song) in songs.iter().enumerate() {
                        let (row, response) = ui.allocate_exact_size(Vec2::new(ui.available_width(), 42.0), Sense::click());
                        let hover = ui.ctx().animate_bool_with_time(response.id.with("hover"), response.hovered(), 0.12);
                        if hover > 0.01 {
                            ui.painter().rect_filled(row, CornerRadius::same(8), Color32::from_white_alpha((hover * if palette.dark { 18.0 } else { 120.0 }) as u8));
                        }
                        ui.painter().text(Pos2::new(row.left() + 8.0, row.center().y), egui::Align2::LEFT_CENTER, format!("{:02}", index + 1), FontId::proportional(10.0), palette.text_faint);
                        ui.painter().text(Pos2::new(row.left() + 36.0, row.center().y - 7.0), egui::Align2::LEFT_CENTER, elide(ui, &song.name, 12.0, row.width() - 180.0), FontId::proportional(12.0), palette.text);
                        ui.painter().text(Pos2::new(row.left() + 36.0, row.center().y + 8.0), egui::Align2::LEFT_CENTER, elide(ui, &song.artist, 10.0, row.width() - 180.0), FontId::proportional(10.0), palette.text_faint);
                        ui.painter().text(Pos2::new(row.right() - 10.0, row.center().y), egui::Align2::RIGHT_CENTER, fmt_time(song.duration), FontId::proportional(10.0), palette.text_faint);
                        if response.clicked() { play = Some(song.clone()); }
                    }
                });
                if let Some(song) = play { app.play_online(song); }
            }

            let scrim = ui.interact(screen, ui.id().with("market-scrim"), Sense::click());
            if scrim.clicked() {
                if let Some(pos) = scrim.interact_pointer_pos() {
                    if !card.contains(pos) { app.close_market(); }
                }
            }
        });
}

// ───────────────────────────── 通知 ─────────────────────────────

pub fn notices(app: &mut ZMusicApp, ctx: &egui::Context) {
    let palette = app.palette();
    let notices: Vec<(String, f64)> = app.notices.iter().map(|notice| (notice.text.clone(), notice.born)).collect();
    for (index, (text, born)) in notices.iter().enumerate() {
        let age = (app.clock - born) as f32;
        let alpha = ((1.0 - (age - 2.6).max(0.0) / 0.8).clamp(0.0, 1.0) * 255.0) as u8;
        let offset = -18.0 - (index as f32) * 46.0;
        egui::Area::new(egui::Id::new(("notice", index)))
            .anchor(egui::Align2::RIGHT_BOTTOM, [-22.0, offset - BAR_H + 12.0])
            .order(egui::Order::Foreground)
            .show(ctx, |ui| {
                egui::Frame::NONE
                    .fill(Color32::from_rgba_unmultiplied(if palette.dark { 26 } else { 255 }, if palette.dark { 24 } else { 255 }, if palette.dark { 32 } else { 255 }, (alpha as f32 * 0.92) as u8))
                    .stroke(Stroke::new(1.0_f32, palette.glass_edge.gamma_multiply(alpha as f32 / 255.0)))
                    .corner_radius(CornerRadius::same(12))
                    .inner_margin(egui::Margin::symmetric(16, 10))
                    .show(ui, |ui| {
                        ui.label(RichText::new(text).size(12.0).color(palette.text.gamma_multiply(alpha as f32 / 255.0)));
                    });
            });
    }
}
