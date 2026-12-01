//! 线性图标：全部用 painter 现画，避免引入图标字体，也保证任意缩放下都清晰。

use eframe::egui::{Color32, Painter, Pos2, Rect, Shape, Stroke, Vec2};

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Icon {
    Home,
    Library,
    Playlist,
    Search,
    Settings,
    Plus,
    Heart,
    HeartFilled,
    Play,
    Pause,
    Prev,
    Next,
    Volume,
    VolumeMute,
    Lyrics,
    Queue,
    Island,
    Shuffle,
    Repeat,
    RepeatOne,
    Close,
    Minimize,
    Maximize,
    Folder,
    Trash,
}

pub fn draw(painter: &Painter, icon: Icon, rect: Rect, color: Color32, weight: f32) {
    let stroke = Stroke::new(weight, color);
    let c = rect.center();
    let s = rect.width().min(rect.height());
    let h = s * 0.5;
    let l = |x: f32, y: f32| Pos2::new(c.x + x * h, c.y + y * h);
    let line = |a: Pos2, b: Pos2| { painter.line_segment([a, b], stroke); };
    let poly = |points: Vec<Pos2>| { painter.add(Shape::convex_polygon(points, color, Stroke::NONE)); };
    let circle = |center: Pos2, r: f32| { painter.circle_stroke(center, r, stroke); };

    match icon {
        Icon::Home => {
            poly(vec![l(-0.82, -0.05), l(0.0, -0.78), l(0.82, -0.05), l(0.6, -0.05), l(0.6, 0.72), l(-0.6, 0.72), l(-0.6, -0.05)]);
        }
        Icon::Library => {
            for (index, dx) in [-0.5f32, 0.0, 0.5].iter().enumerate() {
                let top = if index == 2 { -0.5 } else { -0.72 };
                line(l(*dx, top), l(*dx, 0.72));
            }
        }
        Icon::Playlist => {
            for y in [-0.5f32, 0.0, 0.5] {
                line(l(-0.78, y), l(0.34, y));
            }
            painter.circle_filled(l(0.62, 0.5), s * 0.1, color);
            line(l(0.62, 0.5), l(0.62, -0.35));
        }
        Icon::Search => {
            circle(l(-0.12, -0.12), s * 0.28);
            line(l(0.12, 0.12), l(0.72, 0.72));
        }
        Icon::Settings => {
            circle(c, s * 0.24);
            for index in 0..8 {
                let angle = index as f32 * std::f32::consts::TAU / 8.0;
                let dir = Vec2::new(angle.cos(), angle.sin());
                line(c + dir * (s * 0.36), c + dir * (s * 0.48));
            }
        }
        Icon::Plus => {
            line(l(-0.55, 0.0), l(0.55, 0.0));
            line(l(0.0, -0.55), l(0.0, 0.55));
        }
        Icon::Heart | Icon::HeartFilled => {
            let filled = icon == Icon::HeartFilled;
            let points: Vec<Pos2> = (0..40)
                .map(|index| {
                    let t = index as f32 / 40.0 * std::f32::consts::TAU;
                    let x = 16.0 * t.sin().powi(3) / 17.0;
                    let y = -(13.0 * t.cos() - 5.0 * (2.0 * t).cos() - 2.0 * (3.0 * t).cos() - (4.0 * t).cos()) / 17.0;
                    l(x * 0.9, y * 0.9)
                })
                .collect();
            if filled {
                painter.add(Shape::convex_polygon(points, color, Stroke::NONE));
            } else {
                painter.add(Shape::closed_line(points, stroke));
            }
        }
        Icon::Play => {
            poly(vec![l(-0.36, -0.52), l(0.55, 0.0), l(-0.36, 0.52)]);
        }
        Icon::Pause => {
            let bar = s * 0.16;
            painter.rect_filled(Rect::from_center_size(l(-0.26, 0.0), Vec2::new(bar, s * 0.92)), 2.0, color);
            painter.rect_filled(Rect::from_center_size(l(0.26, 0.0), Vec2::new(bar, s * 0.92)), 2.0, color);
        }
        Icon::Prev | Icon::Next => {
            let dir = if icon == Icon::Next { 1.0 } else { -1.0 };
            poly(vec![l(0.42 * dir, -0.5), l(0.42 * dir, 0.5), l(-0.38 * dir, 0.0)]);
            line(l(-0.46 * dir, -0.5), l(-0.46 * dir, 0.5));
        }
        Icon::Volume | Icon::VolumeMute => {
            poly(vec![l(-0.62, -0.2), l(-0.28, -0.2), l(0.06, -0.5), l(0.06, 0.5), l(-0.28, 0.2), l(-0.62, 0.2)]);
            if icon == Icon::VolumeMute {
                line(l(0.3, -0.22), l(0.68, 0.22));
                line(l(0.68, -0.22), l(0.3, 0.22));
            } else {
                painter.add(Shape::line(
                    (0..10).map(|index| {
                        let t = index as f32 / 9.0;
                        let angle = -0.9 + 1.8 * t;
                        l(0.05 + 0.62 * angle.cos(), 0.62 * angle.sin())
                    }).collect(),
                    stroke,
                ));
            }
        }
        Icon::Lyrics => {
            let body = Rect::from_center_size(l(-0.08, -0.18), Vec2::new(s * 0.4, s * 0.62));
            painter.rect_stroke(body, s * 0.2, stroke, eframe::egui::StrokeKind::Middle);
            line(l(-0.08, 0.42), l(-0.08, 0.62));
            line(l(-0.32, 0.66), l(0.16, 0.66));
        }
        Icon::Queue => {
            for y in [-0.44f32, 0.0, 0.44] {
                painter.circle_filled(l(-0.6, y), s * 0.07, color);
                line(l(-0.36, y), l(0.66, y));
            }
        }
        Icon::Island => {
            let pill = Rect::from_center_size(c, Vec2::new(s * 0.96, s * 0.4)).translate(Vec2::new(0.0, -s * 0.22));
            painter.rect_filled(pill, s * 0.2, color);
        }
        Icon::Shuffle => {
            painter.add(Shape::line(vec![l(-0.7, 0.4), l(-0.2, -0.3), l(0.1, 0.3), l(0.6, -0.35)], stroke));
            poly(vec![l(0.6, -0.62), l(0.82, -0.35), l(0.6, -0.08)]);
        }
        Icon::Repeat | Icon::RepeatOne => {
            painter.add(Shape::line(
                (0..14).map(|index| {
                    let t = index as f32 / 13.0;
                    let angle = std::f32::consts::PI * (0.15 + 1.5 * t);
                    l(0.55 * angle.cos(), 0.45 * angle.sin())
                }).collect(),
                stroke,
            ));
            poly(vec![l(-0.62, -0.62), l(-0.3, -0.42), l(-0.62, -0.2)]);
            if icon == Icon::RepeatOne {
                line(l(-0.06, -0.28), l(-0.06, 0.22));
            }
        }
        Icon::Close => {
            line(l(-0.42, -0.42), l(0.42, 0.42));
            line(l(0.42, -0.42), l(-0.42, 0.42));
        }
        Icon::Minimize => line(l(-0.5, 0.0), l(0.5, 0.0)),
        Icon::Maximize => {
            painter.rect_stroke(Rect::from_center_size(c, Vec2::splat(s * 0.72)), 2.0, stroke, eframe::egui::StrokeKind::Middle);
        }
        Icon::Folder => {
            poly(vec![l(-0.75, -0.42), l(-0.1, -0.42), l(0.02, -0.22), l(0.75, -0.22), l(0.75, 0.55), l(-0.75, 0.55)]);
        }
        Icon::Trash => {
            line(l(-0.62, -0.42), l(0.62, -0.42));
            painter.rect_stroke(Rect::from_center_size(l(0.0, 0.12), Vec2::new(s * 0.6, s * 0.86)), 3.0, stroke, eframe::egui::StrokeKind::Middle);
            line(l(-0.2, -0.62), l(0.2, -0.62));
        }
    }
}

/// 便捷绘制：给定方形区域直接画图标。
pub fn icon(painter: &Painter, icon: Icon, center: Pos2, size: f32, color: Color32, weight: f32) {
    draw(painter, icon, Rect::from_center_size(center, Vec2::splat(size)), color, weight);
}
