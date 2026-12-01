//! 在线音源：搜索、取流、缓存。
//!
//! 取数交给 `service.rs` 拉起的 Node sidecar（`/api/search`、`/api/stream`），
//! 这里只做协议转换与本地缓存。歌曲对象原样保留一份 JSON，因为 `/api/stream`
//! 需要把整条记录（含平台私有字段）base64url 编码后回传。

use crate::service::{self, urlencode};
use serde_json::Value;
use std::path::PathBuf;

#[derive(Clone, Debug)]
pub struct OnlineSong {
    pub id: String,
    pub name: String,
    pub artist: String,
    pub album: String,
    pub duration: f64,
    pub source: String,
    /// 原始 JSON，取流时要原样回传。
    pub raw: Value,
}

impl OnlineSong {
    pub fn key(&self) -> String {
        format!("online:{}:{}", self.source, self.id)
    }
}

pub fn search(port: u16, keyword: &str, provider: &str) -> Result<Vec<OnlineSong>, String> {
    let keyword = keyword.trim();
    if keyword.is_empty() { return Ok(Vec::new()); }
    let provider = if provider.is_empty() { "all" } else { provider };
    let path = format!("/api/search?q={}&provider={}", urlencode(keyword), urlencode(provider));
    let (status, body) = service::http_get(port, &path)?;
    if status != 200 { return Err(format!("搜索失败（HTTP {status}）")); }
    let json: Value = serde_json::from_slice(&body).map_err(|error| format!("搜索结果解析失败：{error}"))?;
    if let Some(error) = json.get("error").and_then(Value::as_str) {
        if !error.is_empty() { return Err(error.to_string()); }
    }
    let mut songs = Vec::new();
    if let Some(list) = json.get("merged").and_then(Value::as_array) {
        songs.extend(list.iter().filter_map(parse_song));
    }
    if songs.is_empty() {
        if let Some(groups) = json.get("groups").and_then(Value::as_array) {
            for group in groups {
                if let Some(list) = group.get("songs").and_then(Value::as_array) {
                    songs.extend(list.iter().filter_map(parse_song));
                }
            }
        }
    }
    Ok(songs)
}

pub(crate) fn parse_song(value: &Value) -> Option<OnlineSong> {
    let name = value.get("name").and_then(Value::as_str)?.trim().to_string();
    if name.is_empty() { return None; }
    let id = value
        .get("id")
        .map(|id| match id {
            Value::String(text) => text.clone(),
            other => other.to_string(),
        })
        .unwrap_or_default();
    Some(OnlineSong {
        id,
        name,
        artist: pick_artist(value),
        album: value.get("album").and_then(Value::as_str).unwrap_or_default().to_string(),
        duration: value
            .get("duration")
            .and_then(Value::as_f64)
            .or_else(|| value.get("interval").and_then(Value::as_str).and_then(parse_mmss))
            .unwrap_or(0.0),
        source: value.get("source").and_then(Value::as_str).unwrap_or("unknown").to_string(),
        raw: value.clone(),
    })
}

/// 各平台的歌手字段不统一：artist / artists（字符串或数组）/ singer 都见过。
fn pick_artist(value: &Value) -> String {
    if let Some(text) = value.get("artist").and_then(Value::as_str) {
        if !text.trim().is_empty() { return text.trim().to_string(); }
    }
    match value.get("artists") {
        Some(Value::String(text)) => text.trim().to_string(),
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(|item| {
                item.as_str()
                    .map(|text| text.to_string())
                    .or_else(|| item.get("name").and_then(Value::as_str).map(|text| text.to_string()))
            })
            .collect::<Vec<_>>()
            .join(" / "),
        _ => value.get("singer").and_then(Value::as_str).unwrap_or_default().trim().to_string(),
    }
}

fn parse_mmss(text: &str) -> Option<f64> {
    let mut parts = text.split(':');
    let minutes: f64 = parts.next()?.parse().ok()?;
    let seconds: f64 = parts.next()?.parse().ok()?;
    Some(minutes * 60.0 + seconds)
}

/// 生成取流地址：歌曲 JSON → base64url，和前端 `encodeSong` 保持一致。
pub fn stream_path(song: &OnlineSong, quality: &str) -> String {
    let json = serde_json::to_string(&song.raw).unwrap_or_default();
    format!(
        "/api/stream?song={}&quality={}&provider={}",
        base64url(json.as_bytes()),
        urlencode(quality),
        urlencode(&song.source)
    )
}

/// 缓存文件：同一首歌同一音质只下一次。
pub fn cache_path(song: &OnlineSong, quality: &str) -> PathBuf {
    let dir = dirs::data_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("ZMusicRS")
        .join("online-cache");
    let safe = |text: &str| text.chars().filter(|c| c.is_alphanumeric() || *c == '-' || *c == '_').collect::<String>();
    let name = format!("{}-{}-{}.audio", safe(&song.source), safe(&song.id), safe(quality));
    dir.join(name)
}

/// 下载（已在后台线程调用）。命中缓存直接返回。
pub fn fetch_audio(port: u16, song: &OnlineSong, quality: &str) -> Result<PathBuf, String> {
    let target = cache_path(song, quality);
    if target.is_file() && std::fs::metadata(&target).map(|meta| meta.len() > 2048).unwrap_or(false) {
        return Ok(target);
    }
    service::download(port, &stream_path(song, quality), &target)
}

fn base64url(data: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[(triple >> 18) as usize & 63] as char);
        out.push(TABLE[(triple >> 12) as usize & 63] as char);
        if chunk.len() > 1 { out.push(TABLE[(triple >> 6) as usize & 63] as char); }
        if chunk.len() > 2 { out.push(TABLE[triple as usize & 63] as char); }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64url_matches_known_vectors() {
        assert_eq!(base64url(b"hello"), "aGVsbG8");
        assert_eq!(base64url(b"{}"), "e30");
        assert_eq!(base64url(b"a"), "YQ");
    }

    #[test]
    fn parses_mmss_duration() {
        assert_eq!(parse_mmss("03:45"), Some(225.0));
        assert_eq!(parse_mmss("bad"), None);
    }
}
