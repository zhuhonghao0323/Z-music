//! 账号与在线内容：扫码登录、每日签到、歌单集市。
//!
//! 全部经由 `service.rs` 的本地 sidecar 完成：它已经封装了酷狗 / 波点的登录态、
//! 二维码协议与签到逻辑，这里只做参数拼接和结果解析。
//! 二维码图片是 `data:image/png;base64,...`，这里解出 PNG 字节交给界面解码。

use crate::online::OnlineSong;
use crate::service::{self, urlencode};
use serde_json::Value;

#[derive(Clone, Debug, Default)]
pub struct ProviderStatus {
    pub kugou_logged_in: bool,
    pub kugou_name: String,
    pub kugou_vip: bool,
    pub bodian_connected: bool,
    pub bodian_logged_in: bool,
    pub bodian_name: String,
}

pub fn status(port: u16) -> Result<ProviderStatus, String> {
    let (code, body) = service::http_get(port, "/api/providers/status")?;
    if code != 200 { return Err(format!("读取账号状态失败（HTTP {code}）")); }
    let json: Value = serde_json::from_slice(&body).map_err(|error| format!("状态解析失败：{error}"))?;
    let kugou = json.get("kugou").cloned().unwrap_or_default();
    let bodian = json.get("bodian").cloned().unwrap_or_default();
    Ok(ProviderStatus {
        kugou_logged_in: flag(&kugou, "loggedIn"),
        kugou_name: text(&kugou, "nickname"),
        kugou_vip: flag(&kugou, "vip"),
        bodian_connected: flag(&bodian, "connected"),
        bodian_logged_in: flag(&bodian, "loggedIn"),
        bodian_name: text(&bodian, "nickname"),
    })
}

fn flag(value: &Value, key: &str) -> bool {
    value.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn text(value: &Value, key: &str) -> String {
    value.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

// ───────────────────────── 扫码登录 ─────────────────────────

#[derive(Clone, Debug)]
pub struct LoginQr {
    pub key: String,
    /// 二维码 PNG 原始字节，界面拿去解码成纹理。
    pub png: Vec<u8>,
    pub expires_in: u32,
}

pub fn kugou_qr(port: u16) -> Result<LoginQr, String> {
    let (code, body) = service::request(port, "POST", "/api/kugou/login/qr", Some("{}"))?;
    if code != 200 { return Err(format!("申请二维码失败（HTTP {code}）")); }
    let json: Value = serde_json::from_slice(&body).map_err(|error| format!("二维码响应解析失败：{error}"))?;
    if !json.get("ok").and_then(Value::as_bool).unwrap_or(false) {
        return Err(text(&json, "message"));
    }
    let data_url = text(&json, "image");
    let png = data_url_png(&data_url).ok_or("二维码图片为空")?;
    Ok(LoginQr {
        key: text(&json, "key"),
        png,
        expires_in: json.get("expiresIn").and_then(Value::as_u64).unwrap_or(180) as u32,
    })
}

/// 轮询扫码结果。返回 (状态码, 提示)。status == 4 表示登录成功。
pub fn kugou_check(port: u16, key: &str) -> Result<(i64, String), String> {
    let path = format!("/api/kugou/login/qr/check?key={}", urlencode(key));
    let (code, body) = service::http_get(port, &path)?;
    if code != 200 { return Err(format!("轮询失败（HTTP {code}）")); }
    let json: Value = serde_json::from_slice(&body).map_err(|error| format!("轮询响应解析失败：{error}"))?;
    let status = json.get("status").and_then(Value::as_i64).unwrap_or(-1);
    let message = text(&json, "message");
    Ok((status, if message.is_empty() { "等待扫码".into() } else { message }))
}

// ───────────────────────── 每日签到 ─────────────────────────

pub fn kugou_sign(port: u16) -> Result<String, String> {
    let (code, body) = service::request(port, "POST", "/api/kugou/earn/sign", Some("{}"))?;
    if code != 200 { return Err(format!("签到失败（HTTP {code}）")); }
    let json: Value = serde_json::from_slice(&body).map_err(|error| format!("签到响应解析失败：{error}"))?;
    if let Some(message) = json.get("message").and_then(Value::as_str) {
        if !message.is_empty() { return Err(message.to_string()); }
    }
    let mut parts = Vec::new();
    if let Some(day) = json.get("day").and_then(|day| day.get("message")).and_then(Value::as_str) {
        if !day.is_empty() { parts.push(day.to_string()); }
    }
    if let Some(listen) = json.get("listen").and_then(|listen| listen.get("message")).and_then(Value::as_str) {
        if !listen.is_empty() { parts.push(listen.to_string()); }
    }
    if let Some(until) = json.get("vipEndTime").and_then(Value::as_str) {
        if !until.is_empty() { parts.push(format!("VIP 至 {until}")); }
    }
    Ok(if parts.is_empty() { "签到完成".into() } else { parts.join("；") })
}

pub fn bodian_sign(port: u16) -> Result<String, String> {
    let (code, body) = service::request(port, "POST", "/api/bodian/earn/sign", Some("{}"))?;
    if code != 200 { return Err(format!("签到失败（HTTP {code}）")); }
    let json: Value = serde_json::from_slice(&body).map_err(|error| format!("签到响应解析失败：{error}"))?;
    if let Some(message) = json.get("message").and_then(Value::as_str) {
        if !message.is_empty() && !json.get("ok").and_then(Value::as_bool).unwrap_or(false) {
            return Err(message.to_string());
        }
    }
    Ok("波点签到完成".into())
}

// ───────────────────────── 歌单集市 ─────────────────────────

#[derive(Clone, Debug)]
pub struct MarketPlaylist {
    pub id: String,
    pub name: String,
    pub source: String,
    pub creator: String,
    pub song_count: u64,
    pub kind: String,
}

pub fn market(port: u16) -> Result<Vec<MarketPlaylist>, String> {
    let (code, body) = service::http_get(port, "/api/online-playlists?provider=aggregate")?;
    if code != 200 { return Err(format!("读取歌单集市失败（HTTP {code}）")); }
    let json: Value = serde_json::from_slice(&body).map_err(|error| format!("歌单集市解析失败：{error}"))?;
    if let Some(error) = json.get("error").and_then(Value::as_str) {
        if !error.is_empty() { return Err(error.to_string()); }
    }
    let mut out = Vec::new();
    if let Some(list) = json.get("playlists").and_then(Value::as_array) {
        for item in list.iter().take(24) {
            let name = text(item, "name");
            if name.is_empty() { continue; }
            let id = item.get("id").map(|id| match id {
                Value::String(text) => text.clone(),
                other => other.to_string(),
            }).unwrap_or_default();
            if id.is_empty() { continue; }
            out.push(MarketPlaylist {
                id,
                name,
                source: text(item, "source"),
                creator: text(item, "creator").or_text(item, "nickname"),
                song_count: item.get("songCount").and_then(Value::as_u64)
                    .or_else(|| item.get("trackCount").and_then(Value::as_u64))
                    .unwrap_or(0),
                kind: text(item, "kind"),
            });
        }
    }
    Ok(out)
}

/// 取歌单详情里的歌曲。返回 (歌单名, 歌曲列表)。
pub fn playlist_songs(port: u16, source: &str, id: &str) -> Result<(String, Vec<OnlineSong>), String> {
    let path = format!("/api/playlist?provider={}&id={}", urlencode(source), urlencode(id));
    let (code, body) = service::http_get(port, &path)?;
    if code != 200 { return Err(format!("读取歌单失败（HTTP {code}）")); }
    let json: Value = serde_json::from_slice(&body).map_err(|error| format!("歌单解析失败：{error}"))?;
    let name = text(&json, "name").or_text(&json, "playlistName");
    let mut songs = Vec::new();
    if let Some(list) = json.get("songs").and_then(Value::as_array) {
        for item in list {
            if let Some(song) = crate::online::parse_song(item) { songs.push(song); }
        }
    }
    Ok((name, songs))
}

fn data_url_png(data_url: &str) -> Option<Vec<u8>> {
    let payload = data_url.split_once(',').map(|(_, rest)| rest).unwrap_or(data_url);
    base64_decode(payload.trim())
}

fn base64_decode(text: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(text.len() * 3 / 4);
    let mut buffer: u32 = 0;
    let mut bits = 0u32;
    for byte in text.bytes() {
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            b'=' => break,
            _ => continue,
        } as u32;
        buffer = (buffer << 6) | value;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buffer >> bits) as u8);
        }
    }
    if out.is_empty() { None } else { Some(out) }
}

/// 小型辅助：`text(v,"a").or_text(v,"b")`。
trait OrText {
    fn or_text(self, value: &Value, key: &str) -> String;
}

impl OrText for String {
    fn or_text(self, value: &Value, key: &str) -> String {
        if !self.is_empty() { self } else { text(value, key) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_png_data_url() {
        let bytes = data_url_png("data:image/png;base64,iVBORw0KGgo=").unwrap();
        assert_eq!(&bytes[..4], b"\x89PNG");
    }

    #[test]
    fn base64_handles_padding() {
        assert_eq!(base64_decode("YQ==").unwrap(), b"a".to_vec());
        assert_eq!(base64_decode("YWI=").unwrap(), b"ab".to_vec());
    }
}
