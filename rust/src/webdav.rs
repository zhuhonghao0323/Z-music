//! WebDAV 同步：用 WinHTTP 直接发 PROPFIND / MKCOL / GET / PUT。
//!
//! 之所以不用现成的 HTTP 库：依赖集里没有 TLS 客户端，而 WebDAV 基本都跑在 https 上。
//! WinHTTP 是系统自带、支持 TLS 与基本认证的，对桌面端来说是最省事的方案。
//! 同步策略刻意保守：先取远端曲库，按歌单名与收藏做并集合并，再把合并结果推回去。

use crate::model::{Library, SyncSettings};

pub struct Dav {
    host: String,
    port: u16,
    secure: bool,
    base_path: String,
    directory: String,
    user: String,
    password: String,
}

impl Dav {
    pub fn from_settings(settings: &SyncSettings) -> Option<Self> {
        let base = settings.base_url.trim();
        if base.is_empty() { return None; }
        let (secure, rest) = if let Some(rest) = base.strip_prefix("https://") {
            (true, rest)
        } else if let Some(rest) = base.strip_prefix("http://") {
            (false, rest)
        } else {
            (true, base)
        };
        let (authority, path) = match rest.find('/') {
            Some(index) => (&rest[..index], rest[index..].to_string()),
            None => (rest, String::new()),
        };
        let (host, port) = match authority.rsplit_once(':') {
            Some((host, port)) if port.chars().all(|c| c.is_ascii_digit()) => {
                (host.to_string(), port.parse().unwrap_or(if secure { 443 } else { 80 }))
            }
            _ => (authority.to_string(), if secure { 443 } else { 80 }),
        };
        if host.is_empty() { return None; }
        let mut directory = settings.directory.trim().to_string();
        if directory.is_empty() { directory = "/BeansMusic".into(); }
        if !directory.starts_with('/') { directory.insert(0, '/'); }
        Some(Self {
            host,
            port,
            secure,
            base_path: path.trim_end_matches('/').to_string(),
            directory: directory.trim_end_matches('/').to_string(),
            user: settings.username.clone(),
            password: settings.password.clone(),
        })
    }

    fn request(&self, method: &str, remote: &str, body: Option<&[u8]>) -> Result<(u16, Vec<u8>), String> {
        let scheme = if self.secure { "https" } else { "http" };
        let url = format!("{scheme}://{}:{}{}", self.host, self.port, remote);
        let mut headers = String::from("Depth: 1\r\nContent-Type: application/json; charset=utf-8\r\n");
        if !self.user.is_empty() {
            headers.push_str(&format!("Authorization: Basic {}\r\n", base64(format!("{}:{}", self.user, self.password).as_bytes())));
        }
        crate::http::fetch(&url, method, &headers, body)
    }

    /// PROPFIND 目录，返回是否可访问。
    pub fn test(&self) -> Result<u16, String> {
        let remote = format!("{}{}/", self.base_path, self.directory);
        self.request("PROPFIND", &remote, None).map(|(status, _)| status)
    }

    pub fn ensure_dir(&self) -> Result<(), String> {
        let remote = format!("{}{}/", self.base_path, self.directory);
        let (status, _) = self.request("MKCOL", &remote, None)?;
        // 405 = 已存在
        if status == 200 || status == 201 || status == 405 { Ok(()) } else { Err(format!("创建目录失败（HTTP {status}）")) }
    }

    pub fn get_library(&self) -> Result<Option<Library>, String> {
        let remote = format!("{}{}/library.json", self.base_path, self.directory);
        let (status, body) = self.request("GET", &remote, None)?;
        if status == 404 { return Ok(None); }
        if status != 200 { return Err(format!("下载曲库失败（HTTP {status}）")); }
        let library: Library = serde_json::from_slice(&body).map_err(|error| format!("远端曲库解析失败：{error}"))?;
        Ok(Some(library))
    }

    pub fn put_library(&self, library: &Library) -> Result<(), String> {
        let remote = format!("{}{}/library.json", self.base_path, self.directory);
        let body = serde_json::to_vec_pretty(library).map_err(|error| format!("序列化失败：{error}"))?;
        let (status, _) = self.request("PUT", &remote, Some(&body))?;
        if (200..300).contains(&status) { Ok(()) } else { Err(format!("上传曲库失败（HTTP {status}）")) }
    }
}

/// 合并远端与本地：歌单按名字并集，收藏取并集，文件夹与曲目以本地为准。
pub fn merge(local: &Library, remote: &Library) -> Library {
    let mut merged = local.clone();
    for favorite in &remote.favorites {
        if !merged.favorites.contains(favorite) {
            merged.favorites.push(favorite.clone());
        }
    }
    for remote_playlist in &remote.playlists {
        match merged.playlists.iter_mut().find(|item| item.name == remote_playlist.name) {
            Some(existing) => {
                for track_id in &remote_playlist.track_ids {
                    if !existing.track_ids.contains(track_id) {
                        existing.track_ids.push(track_id.clone());
                    }
                }
            }
            None => merged.playlists.push(remote_playlist.clone()),
        }
    }
    merged
}

pub fn base64(data: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[(triple >> 18) as usize & 63] as char);
        out.push(TABLE[(triple >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { TABLE[(triple >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[triple as usize & 63] as char } else { '=' });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_encodes_basic_auth_pairs() {
        assert_eq!(base64(b"user:pass"), "dXNlcjpwYXNz");
        assert_eq!(base64(b"a"), "YQ==");
    }

    #[test]
    fn merge_unions_playlists_by_name() {
        let local = Library {
            playlists: vec![crate::model::Playlist { id: "pl-1".into(), name: "夜跑".into(), track_ids: vec!["a".into()] }],
            favorites: vec!["a".into()],
            ..Default::default()
        };
        let remote = Library {
            playlists: vec![
                crate::model::Playlist { id: "r1".into(), name: "夜跑".into(), track_ids: vec!["b".into()] },
                crate::model::Playlist { id: "r2".into(), name: "专注".into(), track_ids: vec!["c".into()] },
            ],
            favorites: vec!["b".into()],
            ..Default::default()
        };
        let merged = merge(&local, &remote);
        assert_eq!(merged.playlists.len(), 2);
        assert_eq!(merged.playlists[0].track_ids, vec!["a".to_string(), "b".to_string()]);
        assert_eq!(merged.favorites.len(), 2);
    }
}
