//! 内嵌封面：从音频标签里取图、解码、上传成纹理，并顺带算出主色用于界面着色。
//!
//! 原 Electron 版是通过后端 `/cover/<id>` 转发图片；Rust 版直接读本地文件，
//! 不经过 HTTP，滚动列表也不会卡在请求上。

use crate::model::Track;
use eframe::egui::{self, Color32, TextureHandle, TextureOptions};
use lofty::file::TaggedFileExt;
use lofty::probe::Probe;
use std::collections::HashMap;
use std::path::Path;

/// 纹理缓存上限：超过后整体清空重来，避免大曲库把显存吃光。
const MAX_TEXTURES: usize = 160;
/// 上传前缩到这个边长，封面在界面上最多显示 200px。
const MAX_SIDE: u32 = 320;

#[derive(Default)]
pub struct Covers {
    textures: HashMap<String, Option<TextureHandle>>,
    accents: HashMap<String, Option<Color32>>,
    raw: HashMap<String, Option<std::sync::Arc<Vec<u8>>>>,
    hits: usize,
}

impl Covers {
    pub fn texture(&mut self, ctx: &egui::Context, track: &Track) -> Option<TextureHandle> {
        if let Some(cached) = self.textures.get(&track.path) {
            return cached.clone();
        }
        if self.textures.len() >= MAX_TEXTURES {
            self.textures.clear();
        }
        let loaded = load_cover(&track.path).map(|(image, _)| {
            ctx.load_texture(format!("cover:{}", track.path), image, TextureOptions::LINEAR)
        });
        self.textures.insert(track.path.clone(), loaded.clone());
        self.hits += 1;
        loaded
    }

    /// 封面原始字节：发布 SMTC 缩略图时用（岛体读的是会话缩略图）。
    pub fn raw(&mut self, track: &Track) -> Option<std::sync::Arc<Vec<u8>>> {
        if let Some(cached) = self.raw.get(&track.path) {
            return cached.clone();
        }
        let bytes = read_picture(&track.path).map(std::sync::Arc::new);
        self.raw.insert(track.path.clone(), bytes.clone());
        bytes
    }

    /// 封面主色：用于背景霞光与强调色。没有封面时返回 None，由调用方回退到品牌琥珀色。
    pub fn accent(&mut self, track: &Track) -> Option<Color32> {
        if let Some(cached) = self.accents.get(&track.path) {
            return *cached;
        }
        let accent = load_cover(&track.path).map(|(_, accent)| accent);
        self.accents.insert(track.path.clone(), accent);
        accent
    }
}

/// 读出音频文件里的封面原始字节（JPEG / PNG）。
fn read_picture(path: &str) -> Option<Vec<u8>> {
    let file = Path::new(path);
    if !file.is_file() { return None; }
    let tagged = Probe::open(file).ok()?.read().ok()?;
    let tag = tagged.primary_tag().or_else(|| tagged.first_tag())?;
    Some(tag.pictures().first()?.data().to_vec())
}

/// 任意图片字节 → egui 纹理用的 ColorImage（二维码等也走这里）。
pub fn decode_image(bytes: &[u8]) -> Option<egui::ColorImage> {
    let image = image::load_from_memory(bytes).ok()?;
    let thumb = image.thumbnail(MAX_SIDE, MAX_SIDE).to_rgba8();
    Some(egui::ColorImage::from_rgba_unmultiplied(
        [thumb.width() as usize, thumb.height() as usize],
        thumb.as_raw(),
    ))
}

fn load_cover(path: &str) -> Option<(egui::ColorImage, Color32)> {
    let file = Path::new(path);
    if !file.is_file() { return None; }
    let tagged = Probe::open(file).ok()?.read().ok()?;
    let tag = tagged.primary_tag().or_else(|| tagged.first_tag())?;
    let picture = tag.pictures().first()?;
    let image = image::load_from_memory(picture.data()).ok()?;
    let thumb = image.thumbnail(MAX_SIDE, MAX_SIDE).to_rgba8();
    let (width, height) = (thumb.width(), thumb.height());
    let pixels = thumb.as_raw();
    let color_image = egui::ColorImage::from_rgba_unmultiplied([width as usize, height as usize], pixels);
    Some((color_image, dominant_color(&thumb)))
}

/// 取「有代表性」的主色：跳过接近黑白的像素，按亮度加权平均，
/// 再统一提到一个适合做强调色的鲜艳度。
fn dominant_color(image: &image::RgbaImage) -> Color32 {
    let mut sum = [0f32; 3];
    let mut weight = 0f32;
    let step = ((image.width() * image.height()) as usize / 4096).max(1);
    for (index, pixel) in image.pixels().enumerate() {
        if index % step != 0 { continue; }
        let (r, g, b) = (pixel[0] as f32, pixel[1] as f32, pixel[2] as f32);
        let max = r.max(g).max(b);
        let min = r.min(g).min(b);
        let saturation = if max <= 0.0 { 0.0 } else { (max - min) / max };
        if saturation < 0.12 { continue; }
        let w = 0.35 + saturation;
        sum[0] += r * w;
        sum[1] += g * w;
        sum[2] += b * w;
        weight += w;
    }
    if weight <= 0.0 {
        return Color32::from_rgb(216, 154, 58);
    }
    let mut color = [
        (sum[0] / weight) as u8,
        (sum[1] / weight) as u8,
        (sum[2] / weight) as u8,
    ];
    // 太暗的主色在深色主题里几乎看不见，整体提亮一档。
    let brightest = *color.iter().max().unwrap_or(&0);
    if brightest < 90 {
        let boost = 90.0 / brightest.max(1) as f32;
        for channel in &mut color {
            *channel = ((*channel as f32) * boost).min(255.0) as u8;
        }
    }
    Color32::from_rgb(color[0], color[1], color[2])
}
