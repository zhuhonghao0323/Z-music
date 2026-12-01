//! 液态玻璃设计系统：配色、背景、玻璃面板、按钮与图标。
//!
//! 视觉目标对齐原 Electron 版的 `data-glass` 质感，并补上它没做到的几点：
//! - 背景是整窗口一层（`LayerId::background`），所以侧栏、播放器、标题栏的玻璃都能透出霞光；
//! - 玻璃由「半透明底 + 上缘高光 + 1px 细边 + 模糊投影」四层叠出来，而不是单一纯色；
//! - 色调跟着当前封面走（`Palette::accent`），切换歌曲时整窗氛围跟着变。

use eframe::egui::{
    self, epaint::Shadow, Align2, Color32, CornerRadius, FontId, Painter, Pos2, Rect, Response,
    Sense, Stroke, StrokeKind, Ui, Vec2,
};

/// 一套界面的取色。深浅两套结构一致，只换数值。
#[derive(Clone, Copy)]
pub struct Palette {
    pub dark: bool,
    pub bg_top: Color32,
    pub bg_bottom: Color32,
    pub glass: Color32,
    pub glass_strong: Color32,
    pub glass_edge: Color32,
    /// 面板底色：侧栏 / 标题栏 / 播放器用，保证文字对比度。
    pub panel: Color32,
    pub highlight: Color32,
    pub shadow: Color32,
    pub text: Color32,
    pub text_dim: Color32,
    pub text_faint: Color32,
    pub divider: Color32,
    pub accent: Color32,
    pub accent_text: Color32,
}

fn blend(a: Color32, b: Color32, t: f32) -> Color32 {
    let t = t.clamp(0.0, 1.0);
    let mix = |x: u8, y: u8| (x as f32 + (y as f32 - x as f32) * t).round().clamp(0.0, 255.0) as u8;
    Color32::from_rgb(mix(a.r(), b.r()), mix(a.g(), b.g()), mix(a.b(), b.b()))
}

impl Palette {
    pub fn of(dark: bool, accent: Color32) -> Self {
        if dark {
            Self {
                dark,
                bg_top: Color32::from_rgb(12, 11, 15),
                bg_bottom: Color32::from_rgb(22, 19, 26),
                glass: Color32::from_rgba_unmultiplied(21, 20, 27, 160),
                glass_strong: Color32::from_rgba_unmultiplied(26, 24, 32, 200),
                glass_edge: Color32::from_rgba_unmultiplied(255, 255, 255, 30),
                panel: Color32::from_rgba_unmultiplied(17, 16, 21, 214),
                highlight: Color32::from_rgba_unmultiplied(255, 255, 255, 40),
                shadow: Color32::from_rgba_unmultiplied(0, 0, 0, 120),
                text: Color32::from_rgb(246, 243, 238),
                text_dim: Color32::from_rgb(178, 172, 182),
                text_faint: Color32::from_rgb(132, 126, 138),
                divider: Color32::from_rgba_unmultiplied(255, 255, 255, 16),
                accent,
                accent_text: Color32::from_rgb(26, 17, 4),
            }
        } else {
            Self {
                dark,
                bg_top: Color32::from_rgb(240, 243, 249),
                bg_bottom: Color32::from_rgb(252, 250, 246),
                glass: Color32::from_rgba_unmultiplied(255, 255, 255, 150),
                glass_strong: Color32::from_rgba_unmultiplied(255, 255, 255, 205),
                glass_edge: Color32::from_rgba_unmultiplied(255, 255, 255, 230),
                panel: Color32::from_rgba_unmultiplied(253, 252, 250, 208),
                highlight: Color32::from_rgba_unmultiplied(255, 255, 255, 235),
                shadow: Color32::from_rgba_unmultiplied(28, 34, 52, 34),
                text: Color32::from_rgb(24, 26, 32),
                text_dim: Color32::from_rgb(88, 92, 102),
                text_faint: Color32::from_rgb(128, 133, 143),
                divider: Color32::from_rgba_unmultiplied(20, 24, 34, 20),
                accent,
                accent_text: Color32::from_rgb(255, 250, 240),
            }
        }
    }


}

/// 整个窗口的背景：底色渐变 + 两团缓慢漂移的霞光 + 顶部提亮。
/// 画在 `LayerId::background`，这样所有玻璃面板都能透出它。
pub fn paint_background(ctx: &egui::Context, pal: &Palette, gradient: bool, time: f64) {
    let rect = ctx.screen_rect();
    let painter = ctx.layer_painter(egui::LayerId::background());
    painter.rect_filled(rect, 0.0, pal.bg_top);

    if gradient {
        const BANDS: i32 = 64;
        for index in 0..BANDS {
            let t0 = index as f32 / BANDS as f32;
            let t1 = (index + 1) as f32 / BANDS as f32;
            let band = Rect::from_min_max(
                Pos2::new(rect.left(), rect.top() + rect.height() * t0 - 0.5),
                Pos2::new(rect.right(), rect.top() + rect.height() * t1 + 0.5),
            );
            painter.rect_filled(band, 0.0, blend(pal.bg_top, pal.bg_bottom, (t0 + t1) * 0.5));
        }
    }

    // 霞光：两团不同相位、不同颜色的径向柔光，色调来自当前封面。
    let drift = time as f32 * 0.06;
    let accent = blend(pal.accent, pal.bg_top, 0.42);
    let secondary = blend(pal.accent, Color32::from_rgb(96, 132, 255), 0.55);
    blob(
        &painter,
        Pos2::new(
            rect.left() + rect.width() * (0.22 + 0.05 * drift.sin()),
            rect.top() + rect.height() * (0.10 + 0.04 * (drift * 1.4).cos()),
        ),
        rect.width().min(rect.height()) * 0.85,
        accent,
        if pal.dark { 20.0 } else { 38.0 },
    );
    blob(
        &painter,
        Pos2::new(
            rect.left() + rect.width() * (0.86 + 0.04 * (drift * 0.8).cos()),
            rect.top() + rect.height() * (0.78 + 0.05 * drift.sin()),
        ),
        rect.width().min(rect.height()) * 0.95,
        secondary,
        if pal.dark { 14.0 } else { 26.0 },
    );

    if pal.dark {
        // 顶部一层极淡的高光，模拟玻璃顶边的环境反射。
        let strip = Rect::from_min_size(rect.left_top(), Vec2::new(rect.width(), 180.0));
        for index in 0..16 {
            let t = index as f32 / 16.0;
            let band = Rect::from_min_max(
                Pos2::new(strip.left(), strip.top() + strip.height() * t),
                Pos2::new(strip.right(), strip.top() + strip.height() * (t + 1.0 / 16.0)),
            );
            painter.rect_filled(band, 0.0, Color32::from_white_alpha((10.0 * (1.0 - t)) as u8));
        }
    }
}

/// 径向柔光：用一个中心亮、边缘透明的三角扇网格，避免同心圆色阶。
fn blob(painter: &Painter, center: Pos2, radius: f32, color: Color32, alpha: f32) {
    const SEGMENTS: usize = 72;
    let mut mesh = egui::Mesh::default();
    mesh.vertices.push(egui::epaint::Vertex {
        pos: center,
        uv: egui::epaint::WHITE_UV,
        color: Color32::from_rgba_unmultiplied(color.r(), color.g(), color.b(), alpha as u8),
    });
    for index in 0..=SEGMENTS {
        let angle = index as f32 / SEGMENTS as f32 * std::f32::consts::TAU;
        mesh.vertices.push(egui::epaint::Vertex {
            pos: center + Vec2::new(angle.cos(), angle.sin()) * radius,
            uv: egui::epaint::WHITE_UV,
            color: Color32::TRANSPARENT,
        });
    }
    for index in 0..SEGMENTS as u32 {
        mesh.indices.extend_from_slice(&[0, 1 + index, 2 + index]);
    }
    painter.add(egui::Shape::mesh(mesh));
}

/// 直接画一块玻璃底面（用于需要手绘 rect 的浮层）。
pub fn glass_surface(painter: &Painter, rect: Rect, radius: f32, pal: &Palette, strong: bool) {
    painter.rect_filled(rect.translate(Vec2::new(0.0, 10.0)), CornerRadius::same(radius as u8), Color32::from_black_alpha(if pal.dark { 90 } else { 26 }));
    painter.rect_filled(rect, CornerRadius::same(radius as u8), if strong { pal.glass_strong } else { pal.glass });
    // 纵向渐变：上缘更亮、下缘更沉，玻璃才有厚度而不是一块纯色。
    const BANDS: i32 = 12;
    for index in 0..BANDS {
        let t0 = index as f32 / BANDS as f32;
        let t1 = (index + 1) as f32 / BANDS as f32;
        let alpha = ((1.0 - t0) * if pal.dark { 10.0 } else { 22.0 }) as u8;
        let band = Rect::from_min_max(
            Pos2::new(rect.left() + 1.0, rect.top() + rect.height() * t0),
            Pos2::new(rect.right() - 1.0, rect.top() + rect.height() * t1 + 0.5),
        );
        painter.rect_filled(band, CornerRadius::same(radius as u8), Color32::from_white_alpha(alpha));
    }
    painter.rect_stroke(rect, CornerRadius::same(radius as u8), Stroke::new(1.0_f32, pal.glass_edge), StrokeKind::Inside);
    paint_top_highlight(painter, rect, radius, pal);
}

/// 玻璃面板的外层 Frame：半透明底 + 细边 + 模糊投影。
pub fn glass_frame(pal: &Palette, radius: f32) -> egui::Frame {
    egui::Frame::NONE
        .fill(pal.glass)
        .stroke(Stroke::new(1.0_f32, pal.glass_edge))
        .corner_radius(CornerRadius::same(radius as u8))
        .shadow(Shadow { offset: [0, 10], blur: 30, spread: 0, color: pal.shadow })
        .inner_margin(egui::Margin::same(16))
}

/// 玻璃卡片；`strong` 用于更亮的主体容器（如正在播放的大卡）。
pub fn card<R>(ui: &mut Ui, pal: &Palette, radius: f32, strong: bool, add: impl FnOnce(&mut Ui) -> R) -> egui::InnerResponse<R> {
    let mut frame = glass_frame(pal, radius);
    if strong {
        frame = frame.fill(pal.glass_strong);
    }
    let response = frame.show(ui, add);
    paint_top_highlight(ui.painter(), response.response.rect, radius, pal);
    response
}

/// 顶缘高光 + 底部极淡的内阴影，是「液态玻璃」最关键的一层。
pub fn paint_top_highlight(painter: &Painter, rect: Rect, radius: f32, pal: &Palette) {
    let inset = Rect::from_min_max(
        Pos2::new(rect.left() + 1.0, rect.top() + 1.0),
        Pos2::new(rect.right() - 1.0, rect.top() + 3.2),
    );
    painter.rect_filled(inset, CornerRadius::same(radius as u8), pal.highlight);
    let bottom = Rect::from_min_max(
        Pos2::new(rect.left() + 10.0, rect.bottom() - 1.6),
        Pos2::new(rect.right() - 10.0, rect.bottom() - 0.6),
    );
    painter.rect_filled(bottom, CornerRadius::same(1), Color32::from_black_alpha(if pal.dark { 28 } else { 12 }));
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Variant {
    /// 普通玻璃按钮
    Glass,
    /// 强调色实心按钮（播放键、主行动）
    Accent,
    /// 无底色的图标按钮
    Ghost,
}

pub struct ButtonStyle {
    pub size: Vec2,
    pub radius: f32,
    pub variant: Variant,
}

impl ButtonStyle {
    pub fn new(size: impl Into<Vec2>, variant: Variant) -> Self {
        Self { size: size.into(), radius: 12.0, variant }
    }
    pub fn radius(mut self, radius: f32) -> Self { self.radius = radius; self }
}

/// 自绘玻璃按钮：悬停抬升 + 按下压暗，返回 Response 供调用方判断点击。
pub fn glass_button<F>(ui: &mut Ui, pal: &Palette, style: ButtonStyle, label: &str, mut paint_content: F) -> Response
where
    F: FnMut(&Painter, Rect, Color32),
{
    let (rect, response) = ui.allocate_exact_size(style.size, Sense::click());
    let hover = ui.ctx().animate_bool_with_time(response.id.with("hover"), response.hovered(), 0.12);
    let pressed = response.is_pointer_button_down_on();

    match style.variant {
        Variant::Accent => {
            let base = pal.accent;
            let color = if pressed { blend(base, Color32::BLACK, 0.18) } else if hover > 0.0 { blend(base, Color32::WHITE, 0.12 * hover) } else { base };
            ui.painter().rect_filled(rect, CornerRadius::same(style.radius as u8), color);
            ui.painter().rect_stroke(rect, CornerRadius::same(style.radius as u8), Stroke::new(1.0_f32, Color32::from_white_alpha(60)), StrokeKind::Inside);
        }
        Variant::Glass | Variant::Ghost => {
            if style.variant == Variant::Glass || hover > 0.01 {
                let alpha = if pal.dark { (14.0 + 26.0 * hover) as u8 } else { (140.0 + 50.0 * hover) as u8 };
                let fill = if pressed {
                    Color32::from_rgba_unmultiplied(255, 255, 255, alpha.saturating_sub(10))
                } else {
                    Color32::from_rgba_unmultiplied(255, 255, 255, alpha)
                };
                ui.painter().rect_filled(rect, CornerRadius::same(style.radius as u8), fill);
                ui.painter().rect_stroke(rect, CornerRadius::same(style.radius as u8), Stroke::new(1.0_f32, pal.glass_edge), StrokeKind::Inside);
            }
        }
    }

    let ink = match style.variant {
        Variant::Accent => pal.accent_text,
        _ => pal.text,
    };
    paint_content(ui.painter(), rect, ink);
    if !label.is_empty() {
        ui.painter().text(rect.center(), Align2::CENTER_CENTER, label, FontId::proportional(12.5), ink);
    }
    response
}

/// 带文字的玻璃胶囊按钮（顶栏 / 设置页用）。
pub fn chip(ui: &mut Ui, pal: &Palette, label: &str, active: bool) -> Response {
    let galley = ui.painter().layout_no_wrap(label.to_owned(), FontId::proportional(12.0), pal.text);
    let size = Vec2::new(galley.size().x + 22.0, 26.0);
    let (rect, response) = ui.allocate_exact_size(size, Sense::click());
    let hover = ui.ctx().animate_bool_with_time(response.id.with("hover"), response.hovered(), 0.12);
    let fill = if active {
        pal.accent
    } else if hover > 0.0 {
        Color32::from_rgba_unmultiplied(255, 255, 255, if pal.dark { 24 } else { 180 })
    } else {
        Color32::from_rgba_unmultiplied(255, 255, 255, if pal.dark { 12 } else { 120 })
    };
    ui.painter().rect_filled(rect, CornerRadius::same(13), fill);
    ui.painter().rect_stroke(rect, CornerRadius::same(13), Stroke::new(1.0_f32, if active { Color32::TRANSPARENT } else { pal.glass_edge }), StrokeKind::Inside);
    ui.painter().text(rect.center(), Align2::CENTER_CENTER, label, FontId::proportional(12.0), if active { pal.accent_text } else { pal.text });
    response
}



/// 封面占位：没有内嵌图时用双色渐变 + 首字母，避免大面积死黑。
pub fn cover_placeholder(painter: &Painter, rect: Rect, radius: f32, pal: &Palette, seed: &str) {
    let hash = seed.bytes().fold(2166136261u32, |acc, byte| (acc ^ byte as u32).wrapping_mul(16777619));
    let hue = (hash % 360) as f32;
    let a = hsv_to_color(hue, 0.55, if pal.dark { 0.55 } else { 0.92 });
    let b = hsv_to_color((hue + 38.0) % 360.0, 0.62, if pal.dark { 0.30 } else { 0.72 });
    let corner = CornerRadius::same(radius as u8);
    const BANDS: i32 = 24;
    for index in 0..BANDS {
        let t0 = index as f32 / BANDS as f32;
        let t1 = (index + 1) as f32 / BANDS as f32;
        let band = Rect::from_min_max(
            Pos2::new(rect.left(), rect.top() + rect.height() * t0),
            Pos2::new(rect.right(), rect.top() + rect.height() * t1 + 0.6),
        );
        painter.rect_filled(band, corner, blend(a, b, (t0 + t1) * 0.5));
    }
    let initial = seed.chars().next().unwrap_or('♪').to_string();
    painter.text(rect.center(), Align2::CENTER_CENTER, initial, FontId::proportional(rect.height() * 0.34), Color32::from_white_alpha(210));
}

pub fn hsv_to_color(h: f32, s: f32, v: f32) -> Color32 {
    let h = h.rem_euclid(360.0) / 60.0;
    let c = v * s;
    let x = c * (1.0 - ((h % 2.0) - 1.0).abs());
    let (r, g, b) = match h as i32 {
        0 => (c, x, 0.0),
        1 => (x, c, 0.0),
        2 => (0.0, c, x),
        3 => (0.0, x, c),
        4 => (x, 0.0, c),
        _ => (c, 0.0, x),
    };
    let m = v - c;
    Color32::from_rgb(((r + m) * 255.0) as u8, ((g + m) * 255.0) as u8, ((b + m) * 255.0) as u8)
}


pub fn fmt_time(seconds: f64) -> String {
    if !seconds.is_finite() || seconds <= 0.0 { return "0:00".into(); }
    let total = seconds as i64;
    format!("{}:{:02}", total / 60, total % 60)
}
