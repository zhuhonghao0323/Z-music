//! 通用 WinHTTP 客户端：任意 http/https URL 的 GET / POST。
//!
//! 为什么自己写：依赖集里没有 TLS 客户端，而封面 CDN 与 WebDAV 基本都跑在 https 上。
//! WinHTTP 系统自带、支持 TLS 与自动重定向，桌面端用它最省事。
//! WebDAV 与封面加载共用这一份实现，避免两处各写一遍 Win32 调用。

use windows::core::PCWSTR;
use windows::Win32::Networking::WinHttp::{
    WinHttpCloseHandle, WinHttpConnect, WinHttpOpen, WinHttpOpenRequest, WinHttpQueryHeaders,
    WinHttpReadData, WinHttpReceiveResponse, WinHttpSendRequest, WINHTTP_ACCESS_TYPE_NO_PROXY,
    WINHTTP_FLAG_SECURE, WINHTTP_OPEN_REQUEST_FLAGS, WINHTTP_QUERY_FLAG_NUMBER,
    WINHTTP_QUERY_STATUS_CODE,
};

/// 单次响应最大字节数，避免误拉大文件把内存吃满。
const MAX_BYTES: usize = 16 * 1024 * 1024;

#[derive(Clone, Debug)]
pub struct Url {
    pub secure: bool,
    pub host: String,
    pub port: u16,
    pub path: String,
}

impl Url {
    pub fn parse(raw: &str) -> Option<Self> {
        let raw = raw.trim();
        let (secure, rest) = if let Some(rest) = raw.strip_prefix("https://") {
            (true, rest)
        } else if let Some(rest) = raw.strip_prefix("http://") {
            (false, rest)
        } else if raw.starts_with("//") {
            (true, &raw[2..])
        } else {
            return None;
        };
        let (authority, path) = match rest.find('/') {
            Some(index) => (&rest[..index], rest[index..].to_string()),
            None => (rest, "/".to_string()),
        };
        let (host, port) = match authority.rsplit_once(':') {
            Some((host, port)) if port.chars().all(|c| c.is_ascii_digit()) && !port.is_empty() => {
                (host.to_string(), port.parse().ok()?)
            }
            _ => (authority.to_string(), if secure { 443 } else { 80 }),
        };
        if host.is_empty() { return None; }
        Some(Self { secure, host, port, path })
    }
}

struct Handle(*mut core::ffi::c_void);
impl Drop for Handle {
    fn drop(&mut self) {
        unsafe { let _ = WinHttpCloseHandle(self.0); }
    }
}

/// 发请求并读回完整响应体。`headers` 传 `"\r\n"` 分隔的头部行（可空）。
pub fn fetch(url: &str, method: &str, headers: &str, body: Option<&[u8]>) -> Result<(u16, Vec<u8>), String> {
    let parsed = Url::parse(url).ok_or_else(|| format!("地址无法解析：{url}"))?;
    unsafe { send(&parsed, method, headers, body) }
}

unsafe fn send(parsed: &Url, method: &str, headers: &str, body: Option<&[u8]>) -> Result<(u16, Vec<u8>), String> {
    let agent = windows::core::HSTRING::from("ZMusicRS/0.1");
    let session = WinHttpOpen(&agent, WINHTTP_ACCESS_TYPE_NO_PROXY, PCWSTR::null(), PCWSTR::null(), 0);
    if session.is_null() { return Err("初始化 WinHTTP 失败".into()); }
    let session = Handle(session);

    let host = windows::core::HSTRING::from(parsed.host.as_str());
    let connect = WinHttpConnect(session.0, &host, parsed.port, 0);
    if connect.is_null() { return Err(format!("连接 {} 失败", parsed.host)); }
    let connect = Handle(connect);

    let path = windows::core::HSTRING::from(parsed.path.as_str());
    let verb = windows::core::HSTRING::from(method);
    let flags = if parsed.secure { WINHTTP_FLAG_SECURE } else { WINHTTP_OPEN_REQUEST_FLAGS(0) };
    let request = WinHttpOpenRequest(connect.0, &verb, &path, PCWSTR::null(), PCWSTR::null(), std::ptr::null(), flags);
    if request.is_null() { return Err("创建请求失败".into()); }
    let request = Handle(request);

    let mut header_buffer: Vec<u16> = headers.encode_utf16().collect();
    header_buffer.push(0);
    let header_slice = &header_buffer[..header_buffer.len() - 1];
    let body_ptr = body.map(|data| data.as_ptr() as *const core::ffi::c_void);
    let body_len = body.map(|data| data.len() as u32).unwrap_or(0);

    WinHttpSendRequest(request.0, Some(header_slice), body_ptr, body_len, body_len, 0)
        .map_err(|error| format!("{method} {url} 发送失败：{error}", url = parsed.host))?;
    WinHttpReceiveResponse(request.0, std::ptr::null_mut())
        .map_err(|error| format!("{method} {} 无响应：{error}", parsed.host))?;

    let mut status: u32 = 0;
    let mut length = std::mem::size_of::<u32>() as u32;
    let ok = WinHttpQueryHeaders(
        request.0,
        WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
        PCWSTR::null(),
        Some(&mut status as *mut u32 as *mut core::ffi::c_void),
        &mut length,
        std::ptr::null_mut(),
    );
    if ok.is_err() { return Err("读取状态码失败".into()); }

    let mut out = Vec::new();
    let mut buffer = vec![0u8; 32 * 1024];
    loop {
        let mut read: u32 = 0;
        let ok = WinHttpReadData(
            request.0,
            buffer.as_mut_ptr() as *mut core::ffi::c_void,
            buffer.len() as u32,
            &mut read,
        );
        if ok.is_err() || read == 0 { break; }
        out.extend_from_slice(&buffer[..read as usize]);
        if out.len() > MAX_BYTES { return Err("响应过大".into()); }
    }
    Ok((status as u16, out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_https_and_http_urls() {
        let url = Url::parse("https://p3.music.126.net/a/b.jpg").unwrap();
        assert!(url.secure);
        assert_eq!(url.host, "p3.music.126.net");
        assert_eq!(url.port, 443);
        assert_eq!(url.path, "/a/b.jpg");

        let url = Url::parse("http://imge.kugou.com:8080/x.png").unwrap();
        assert!(!url.secure);
        assert_eq!(url.port, 8080);

        assert!(Url::parse("ftp://a/b").is_none());
    }
}
