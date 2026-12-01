//! 与仓库里原有的 Node 音源服务通信。
//!
//! 在线音源（酷狗 / 波点 / 网易云 / 酷我、脚本源、扫码登录、签到）这套逻辑
//! 已经完整存在于 `server.js` + `src/scriptSources.js`，而且依赖大量 Node 生态。
//! 重写成 Rust 的成本远高于收益，所以这里把 Node 服务当作本地 sidecar：
//! Rust 负责界面与播放，sidecar 负责取数与取流，通过 127.0.0.1 上的普通 HTTP 通信。
//!
//! 因为目标是 localhost，不需要 TLS，用标准库的 TcpStream 手写一个极简 HTTP/1.1
//! 客户端即可，不必为此引入 reqwest。

use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

/// 默认端口避开 Electron 版常用的 17866，两者可以同时跑。
pub const PORT: u16 = 17977;

pub struct Service {
    child: Option<Child>,
    pub port: u16,
    pub last_error: Option<String>,
    pub ready: bool,
    last_probe: Option<Instant>,
}

impl Default for Service {
    fn default() -> Self {
        Self { child: None, port: PORT, last_error: None, ready: false, last_probe: None }
    }
}

impl Drop for Service {
    fn drop(&mut self) {
        self.stop();
    }
}

impl Service {
    /// 找到 desktop-app 根目录（含 server.js 的那一层）。
    pub fn project_root() -> Option<PathBuf> {
        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Ok(exe) = std::env::current_exe() {
            let mut dir = exe.parent().map(Path::to_path_buf);
            while let Some(current) = dir {
                candidates.push(current.clone());
                dir = current.parent().map(Path::to_path_buf);
                if candidates.len() > 6 { break; }
            }
        }
        if let Ok(cwd) = std::env::current_dir() { candidates.push(cwd); }
        candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(".."));
        candidates.into_iter().find(|dir| dir.join("server.js").is_file())
    }

    pub fn node_available() -> bool {
        Command::new("node")
            .arg("--version")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    }

    pub fn running(&mut self) -> bool {
        if let Some(child) = &mut self.child {
            match child.try_wait() {
                Ok(Some(_)) => { self.child = None; self.ready = false; false }
                Ok(None) => true,
                Err(_) => { self.child = None; self.ready = false; false }
            }
        } else {
            false
        }
    }

    pub fn start(&mut self) -> Result<(), String> {
        if self.running() { return Ok(()); }
        let root = Self::project_root().ok_or_else(|| "没找到 server.js：请从 desktop-app 目录运行".to_string())?;
        let child = Command::new("node")
            .arg("server.js")
            .current_dir(&root)
            .env("BEANS_PORT", self.port.to_string())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| format!("启动音源服务失败：{error}（需要本机安装 Node.js）"))?;
        self.child = Some(child);
        self.last_error = None;
        self.ready = false;
        Ok(())
    }

    pub fn stop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        self.ready = false;
    }

    /// 每帧调用：没起来就按需拉起，起来后做一次健康检查。
    pub fn sync(&mut self, desired: bool) {
        if !desired {
            if self.running() { self.stop(); }
            return;
        }
        if !self.running() {
            if self.last_error.is_none() {
                if let Err(error) = self.start() { self.last_error = Some(error); }
            }
            return;
        }
        let due = self.last_probe.map(|at| at.elapsed() >= Duration::from_secs(2)).unwrap_or(true);
        if !due { return; }
        self.last_probe = Some(Instant::now());
        self.ready = http_get(self.port, "/api/health").is_ok();
    }

    pub fn status_text(&mut self) -> String {
        if let Some(error) = &self.last_error { return error.clone(); }
        if self.running() {
            if self.ready { format!("运行中 · 127.0.0.1:{}", self.port) } else { "启动中…".into() }
        } else if Self::node_available() {
            "未启动".into()
        } else {
            "未启动 · 未检测到 Node.js".into()
        }
    }
}

// ───────────────────────── 极简 HTTP/1.1 客户端 ─────────────────────────

/// GET 一个本地接口，返回 (状态码, 响应体)。响应体已处理 Content-Length 与 chunked。
pub fn http_get(port: u16, path: &str) -> Result<(u16, Vec<u8>), String> {
    request(port, "GET", path, None)
}

/// 发一个本地请求；`body` 非空时按 JSON POST 发送。
pub fn request(port: u16, method: &str, path: &str, body: Option<&str>) -> Result<(u16, Vec<u8>), String> {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).map_err(|error| format!("连接音源服务失败：{error}"))?;
    stream.set_read_timeout(Some(Duration::from_secs(40))).ok();
    stream.set_write_timeout(Some(Duration::from_secs(10))).ok();
    let payload = body.unwrap_or("");
    let head = if body.is_some() {
        format!(
            "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAccept: */*\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            payload.len()
        )
    } else {
        format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAccept: */*\r\nConnection: close\r\n\r\n")
    };
    stream.write_all(head.as_bytes()).map_err(|error| format!("请求失败：{error}"))?;
    if body.is_some() {
        stream.write_all(payload.as_bytes()).map_err(|error| format!("发送请求体失败：{error}"))?;
    }
    let mut raw = Vec::new();
    stream.read_to_end(&mut raw).map_err(|error| format!("读取响应失败：{error}"))?;
    parse_response(&raw)
}

fn parse_response(raw: &[u8]) -> Result<(u16, Vec<u8>), String> {
    let split = raw.windows(4).position(|window| window == b"\r\n\r\n").ok_or("响应格式异常")?;
    let head = String::from_utf8_lossy(&raw[..split]).to_string();
    let body = &raw[split + 4..];
    let status = head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|code| code.parse::<u16>().ok())
        .ok_or("缺少状态码")?;
    let chunked = head.to_ascii_lowercase().contains("transfer-encoding: chunked");
    if chunked { Ok((status, dechunk(body))) } else { Ok((status, body.to_vec())) }
}

fn dechunk(mut body: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    loop {
        let Some(position) = body.windows(2).position(|window| window == b"\r\n") else { break };
        let size_text = String::from_utf8_lossy(&body[..position]);
        let size = usize::from_str_radix(size_text.trim(), 16).unwrap_or(0);
        body = &body[position + 2..];
        if size == 0 { break; }
        if body.len() < size { out.extend_from_slice(body); break; }
        out.extend_from_slice(&body[..size]);
        body = &body[size..];
        if body.starts_with(b"\r\n") { body = &body[2..]; }
    }
    out
}

/// 把字符串做百分号编码，拼 query 时用。
pub fn urlencode(value: &str) -> String {
    let mut out = String::with_capacity(value.len() * 3);
    for byte in value.as_bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(*byte as char),
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

/// 下载一段音频到本地缓存，返回文件路径。
pub fn download(port: u16, path: &str, target: &Path) -> Result<PathBuf, String> {
    let (status, body) = http_get(port, path)?;
    if status != 200 { return Err(format!("取流失败（HTTP {status}）")); }
    if body.len() < 1024 { return Err("音频数据为空".into()); }
    if let Some(parent) = target.parent() { std::fs::create_dir_all(parent).ok(); }
    std::fs::write(target, &body).map_err(|error| format!("写入缓存失败：{error}"))?;
    Ok(target.to_path_buf())
}
