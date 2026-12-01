use crate::cover::Covers;
use crate::account::ProviderStatus;
use crate::online::{HomeFeed, OnlineSong};
use crate::service::Service;
use crate::tray::TrayCommand;
use crate::library;
use crate::lyrics::Lyrics;
use crate::model::{Library, PlayMode, Settings, SortKey, Track};
use crate::player::Player;
use crate::store::Store;
use crate::theme::Palette;
use crate::ui;
use eframe::egui;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::Receiver;
use std::time::{Duration, Instant};
use walkdir::WalkDir;

/// 分类列表由后台线程拉取，先放全局槽再回到应用状态，避免线程直接碰 app。
static CATEGORIES: std::sync::Mutex<Vec<(String, String)>> = std::sync::Mutex::new(Vec::new());

/// 品牌色：没有封面、或封面没有可用主色时的兜底强调色。
pub const BRAND: egui::Color32 = egui::Color32::from_rgb(226, 160, 58);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum View {
    Home,
    Library,
    Playlists,
    Search,
    Settings,
}

impl View {
    pub fn title(self) -> &'static str {
        match self {
            Self::Home => "主页",
            Self::Library => "音乐库",
            Self::Playlists => "歌单",
            Self::Search => "搜索",
            Self::Settings => "设置",
        }
    }
}

/// 全局提示条：播放失败、扫描完成、岛仔状态都用它，保持右下角堆叠。
pub struct Notice {
    pub text: String,
    pub born: f64,
}

/// 扫码登录弹窗的状态。
pub struct LoginUi {
    pub image: Option<egui::ColorImage>,
    pub texture: Option<egui::TextureHandle>,
    pub key: String,
    pub status: String,
    pub started: Instant,
    pub expires_in: u32,
}

/// 岛仔原版进程托管器。
/// 本轮不做任何岛体自绘 / 状态桥接：Z music 大面板只负责启动和关闭官方 daozai.exe。
/// 岛体形态、吸附、悬停展开、图钉、拖动、透明命中全部由岛仔原版进程自己管理。
pub struct IslandProcess {
    pub exe: Option<PathBuf>,
    child: Option<Child>,
    pub last_error: Option<String>,
    desired: bool,
    last_attempt: Option<Instant>,
}

impl Default for IslandProcess {
    fn default() -> Self {
        Self { exe: None, child: None, last_error: None, desired: false, last_attempt: None }
    }
}

impl IslandProcess {
    /// 按优先级定位官方便携包里的 daozai.exe：
    /// 显式覆盖路径 → 环境变量 → 运行目录/上级目录的 island/bin → 开发目录 → %APPDATA%/Daozai。
    fn locate(override_path: &str) -> Option<PathBuf> {
        let override_path = override_path.trim();
        if !override_path.is_empty() {
            let path = PathBuf::from(override_path);
            if path.is_file() { return Some(path); }
        }
        if let Ok(value) = std::env::var("ZMUSIC_DAOZAI_EXE") {
            let path = PathBuf::from(value);
            if path.is_file() { return Some(path); }
        }

        let mut roots: Vec<PathBuf> = Vec::new();
        if let Ok(current) = std::env::current_exe() {
            if let Some(dir) = current.parent() {
                roots.push(dir.to_path_buf());
                if let Some(parent) = dir.parent() { roots.push(parent.to_path_buf()); }
                if let Some(parent) = dir.parent().and_then(Path::parent) { roots.push(parent.to_path_buf()); }
            }
        }
        if let Ok(cwd) = std::env::current_dir() { roots.push(cwd); }
        roots.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(".."));
        if let Some(data) = dirs::data_dir() { roots.push(data.join("Daozai")); }

        for root in roots {
            let direct = root.join("daozai.exe");
            if direct.is_file() { return Some(direct); }
            let bin = root.join("island").join("bin");
            if !bin.is_dir() { continue; }
            let candidate = bin.join("daozai.exe");
            if candidate.is_file() { return Some(candidate); }
            let files: Vec<PathBuf> = WalkDir::new(&bin)
                .max_depth(3)
                .into_iter()
                .filter_map(Result::ok)
                .filter(|entry| entry.file_type().is_file())
                .map(|entry| entry.path().to_path_buf())
                .filter(|path| path.extension().map(|ext| ext.eq_ignore_ascii_case("exe")).unwrap_or(false))
                .collect();
            // 官方便携包里同时含有 daozai.exe 与 daozai-codex-adapter.exe，
            // 只认精确文件名，避免误启动适配器。
            let mut exact: Vec<PathBuf> = files.iter()
                .filter(|path| path.file_name().map(|name| name.to_string_lossy().eq_ignore_ascii_case("daozai.exe")).unwrap_or(false))
                .cloned()
                .collect();
            exact.sort();
            if let Some(path) = exact.first() { return Some(path.clone()); }
            let mut fallback: Vec<PathBuf> = files.iter()
                .filter(|path| {
                    let name = path.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
                    name.starts_with("daozai") && !name.contains("adapter")
                })
                .cloned()
                .collect();
            fallback.sort();
            if let Some(path) = fallback.first() { return Some(path.clone()); }
        }
        None
    }

    fn start(&mut self, override_path: &str) -> Result<(), String> {
        if self.running() { return Ok(()); }
        let exe = Self::locate(override_path)
            .ok_or_else(|| "未找到 daozai.exe：请把岛仔官方便携包解压到 island/bin/".to_string())?;
        self.exe = Some(exe.clone());
        let workdir = exe.parent().unwrap_or_else(|| Path::new(".")).to_path_buf();
        let child = Command::new(&exe)
            .current_dir(workdir)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| format!("启动岛仔失败：{error}"))?;
        self.child = Some(child);
        self.last_error = None;
        Ok(())
    }

    fn stop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        self.last_error = None;
    }

    pub fn running(&mut self) -> bool {
        if let Some(child) = &mut self.child {
            match child.try_wait() {
                Ok(Some(_)) => { self.child = None; false }
                Ok(None) => true,
                Err(_) => { self.child = None; false }
            }
        } else {
            false
        }
    }

    /// 每帧对齐「期望状态」与「实际进程」。启动失败按 6 秒节流重试，避免反复拉起。
    pub fn sync(&mut self, desired: bool, override_path: &str) {
        let changed = desired != self.desired;
        self.desired = desired;
        let running = self.running();
        if !desired {
            if running { self.stop(); }
            self.last_attempt = None;
            return;
        }
        if running {
            self.last_error = None;
            return;
        }
        let due = changed
            || self.last_attempt.map(|at| at.elapsed() >= Duration::from_secs(6)).unwrap_or(true);
        if !due { return; }
        self.last_attempt = Some(Instant::now());
        if let Err(error) = self.start(override_path) {
            self.last_error = Some(error);
        }
    }

    pub fn status_text(&mut self) -> String {
        if self.running() {
            let name = self.exe.as_ref()
                .and_then(|path| path.file_name())
                .map(|name| name.to_string_lossy().to_string())
                .unwrap_or_else(|| "daozai.exe".into());
            format!("运行中 · {name}")
        } else if let Some(error) = &self.last_error {
            error.clone()
        } else {
            "未运行".into()
        }
    }
}

impl Drop for IslandProcess {
    fn drop(&mut self) {
        self.stop();
    }
}

pub struct ZMusicApp {
    pub store: Store,
    pub settings: Settings,
    pub library: Library,
    pub player: Player,
    pub lyrics: Lyrics,
    pub island_host: IslandProcess,
    /// 把当前播放状态发布成 Windows 媒体会话，供岛仔原版读取与反控。
    pub smtc: crate::smtc_pub::Publisher,
    pub covers: Covers,
    pub view: View,
    pub search: String,
    pub selected_playlist: Option<String>,
    pub new_folder: String,
    pub notices: Vec<Notice>,
    pub settings_dirty: bool,
    pub library_dirty: bool,
    pub lyrics_track: String,
    /// 已经写进岛仔歌词缓存的「歌名|歌手|时长」键，避免每帧重复写盘。
    pub island_lyrics_key: String,
    /// 当前封面主色，驱动整窗霞光与强调色。
    pub accent: egui::Color32,
    pub queue_open: bool,
    pub lyrics_open: bool,
    /// 正在重命名的歌单：(id, 输入框内容)。
    pub renaming: Option<(String, String)>,
    /// 视图切换时间，用于入场淡入。
    pub view_since: f64,
    pub clock: f64,
    /// 本地音源 sidecar（Node）。
    pub service: Service,
    pub tray_rx: Option<Receiver<TrayCommand>>,
    /// 搜索页：是否切到在线结果。
    pub search_online: bool,
    pub online_results: Vec<OnlineSong>,
    pub online_error: Option<String>,
    pub online_loading: bool,
    online_task: Option<Receiver<Result<Vec<OnlineSong>, String>>>,
    online_play_task: Option<Receiver<Result<Track, String>>>,
    pub online_query: String,
    online_debounce: Option<(String, Instant)>,
    sync_task: Option<Receiver<Result<(Library, String), String>>>,
    sync_test_task: Option<Receiver<Result<String, String>>>,
    /// 托盘「显示/隐藏」用；ViewportInfo 不提供当前可见性。
    pub hidden: bool,
    bootstrapped: bool,
    pub sync_busy: bool,
    pub sync_message: String,
    /// 账号状态（酷狗 / 波点）。
    pub account: ProviderStatus,
    account_task: Option<Receiver<Result<ProviderStatus, String>>>,
    pub login: Option<LoginUi>,
    login_task: Option<Receiver<Result<crate::account::LoginQr, String>>>,
    login_check_task: Option<Receiver<Result<(i64, String), String>>>,
    login_check_at: Option<Instant>,
    /// 歌单集市。
    pub remote_covers: crate::cover::RemoteCovers,
    /// 首页推荐流（来自 /api/home）。
    pub feed: HomeFeed,
    feed_task: Option<Receiver<Result<HomeFeed, String>>>,
    /// 当前选中的在线平台：aggregate / kugou / netease / kuwo / bodian
    pub provider: String,
    pub categories: Vec<(String, String)>,
    pub market_category: String,
    pub market: Vec<crate::online::MarketPlaylist>,
    market_task: Option<Receiver<Result<Vec<crate::online::MarketPlaylist>, String>>>,
    pub market_open: Option<crate::online::MarketPlaylist>,
    pub market_songs: Vec<OnlineSong>,
    pub market_loading: bool,
    pub market_error: Option<String>,
    market_songs_task: Option<Receiver<Result<(String, Vec<OnlineSong>), String>>>,
    sign_task: Option<Receiver<String>>,
}

impl ZMusicApp {
    pub fn new(cc: &eframe::CreationContext<'_>) -> Self {
        let store = Store::new();
        let (settings, library) = store.load();
        let mut app = Self {
            store,
            settings,
            library,
            player: Player::new(),
            lyrics: Lyrics::default(),
            island_host: IslandProcess::default(),
            smtc: crate::smtc_pub::Publisher::default(),
            covers: Covers::default(),
            view: View::Home,
            search: String::new(),
            selected_playlist: None,
            new_folder: String::new(),
            notices: Vec::new(),
            settings_dirty: false,
            library_dirty: false,
            lyrics_track: String::new(),
            island_lyrics_key: String::new(),
            accent: BRAND,
            queue_open: false,
            lyrics_open: false,
            renaming: None,
            view_since: 0.0,
            clock: 0.0,
            service: Service::default(),
            tray_rx: crate::tray::spawn(),
            search_online: false,
            online_results: Vec::new(),
            online_error: None,
            online_loading: false,
            online_task: None,
            online_play_task: None,
            online_query: String::new(),
            online_debounce: None,
            sync_task: None,
            sync_test_task: None,
            hidden: false,
            bootstrapped: false,
            sync_busy: false,
            sync_message: String::new(),
            account: ProviderStatus::default(),
            account_task: None,
            login: None,
            login_task: None,
            login_check_task: None,
            login_check_at: None,
            remote_covers: crate::cover::RemoteCovers::default(),
            feed: HomeFeed::default(),
            feed_task: None,
            provider: "aggregate".into(),
            categories: Vec::new(),
            market_category: String::new(),
            market: Vec::new(),
            market_task: None,
            market_open: None,
            market_songs: Vec::new(),
            market_loading: false,
            market_error: None,
            market_songs_task: None,
            sign_task: None,
        };
        app.player.set_volume(app.settings.last_volume);
        app.player.mode = PlayMode::from_key(&app.settings.play_mode);
        install_fonts(&cc.egui_ctx);
        apply_theme(&cc.egui_ctx, &app.settings);
        if std::env::args().any(|arg| arg == "--demo") {
            let demo = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("testdata");
            let folder = demo.to_string_lossy().to_string();
            if demo.exists() && !app.library.folders.contains(&folder) {
                app.library.folders.push(folder);
            }
            app.library.tracks = library::scan_folders(&app.library.folders);
            app.library_dirty = true;
            if !app.library.tracks.is_empty() {
                app.player.play_queue(app.library.tracks.clone(), 0);
                app.lyrics = Lyrics::load_for_audio(std::path::Path::new(&app.library.tracks[0].path));
                app.lyrics_track = app.library.tracks[0].id.clone();
            }
        }
        // 按设置启动岛仔原版进程，灵动岛本身完全交给岛仔。
        let desired = app.settings.island.enabled;
        let exe_override = app.settings.island.executable.clone();
        app.island_host.sync(desired, &exe_override);
        if let Some(error) = app.island_host.last_error.clone() {
            app.toast(error);
        }
        app
    }

    /// 设置页 / 底栏统一入口：持久化开关并立刻对齐进程状态。
    pub fn set_island_enabled(&mut self, enabled: bool) {
        self.settings.island.enabled = enabled;
        self.settings_dirty = true;
        let exe_override = self.settings.island.executable.clone();
        self.island_host.sync(enabled, &exe_override);
        if let Some(error) = self.island_host.last_error.clone() {
            self.toast(error);
        } else {
            self.toast(if enabled { "已启动岛仔原版灵动岛" } else { "已关闭岛仔原版灵动岛" });
        }
    }

    pub fn toast(&mut self, message: impl Into<String>) {
        let text = message.into();
        self.notices.push(Notice { text, born: self.clock });
        if self.notices.len() > 4 {
            self.notices.remove(0);
        }
    }

    /// 当前配色：深/浅主题 + 封面主色。
    pub fn palette(&self) -> Palette {
        Palette::of(self.settings.theme != "light", self.accent)
    }

    pub fn goto(&mut self, view: View) {
        if self.view != view {
            self.view = view;
            self.view_since = self.clock;
        }
    }

    /// 当前视图里显示的歌（已按设置排序 / 过滤）。
    pub fn visible_tracks(&self) -> Vec<Track> {
        let mut tracks = self.library.tracks.clone();
        match SortKey::from_key(&self.settings.sort) {
            SortKey::Recent => tracks.sort_by(|a, b| b.added_at.cmp(&a.added_at)),
            SortKey::Title => tracks.sort_by(|a, b| a.title.to_lowercase().cmp(&b.title.to_lowercase())),
            SortKey::Artist => tracks.sort_by(|a, b| {
                a.artist.to_lowercase().cmp(&b.artist.to_lowercase()).then_with(|| a.title.cmp(&b.title))
            }),
            SortKey::Album => tracks.sort_by(|a, b| {
                a.album.to_lowercase().cmp(&b.album.to_lowercase()).then_with(|| a.title.cmp(&b.title))
            }),
        }
        tracks
    }

    pub fn favorite_tracks(&self) -> Vec<Track> {
        self.visible_tracks()
            .into_iter()
            .filter(|track| self.library.is_favorite(&track.id))
            .collect()
    }

    pub fn playlist_tracks(&self, id: &str) -> Vec<Track> {
        let Some(playlist) = self.library.playlists.iter().find(|item| item.id == id) else {
            return Vec::new();
        };
        playlist
            .track_ids
            .iter()
            .filter_map(|track_id| self.library.track(track_id).cloned())
            .collect()
    }

    pub fn rename_playlist(&mut self, id: &str, name: &str) {
        let name = name.trim();
        if name.is_empty() { return; }
        if let Some(playlist) = self.library.playlists.iter_mut().find(|item| item.id == id) {
            playlist.name = name.to_string();
            self.library_dirty = true;
            self.toast("歌单已重命名");
        }
    }

    pub fn delete_playlist(&mut self, id: &str) {
        self.library.playlists.retain(|item| item.id != id);
        if self.selected_playlist.as_deref() == Some(id) {
            self.selected_playlist = None;
        }
        self.library_dirty = true;
        self.toast("歌单已删除");
    }

    pub fn remove_from_playlist(&mut self, id: &str, track_id: &str) {
        if let Some(playlist) = self.library.playlists.iter_mut().find(|item| item.id == id) {
            playlist.track_ids.retain(|item| item != track_id);
            self.library_dirty = true;
        }
    }

    pub fn queue_next(&mut self) {
        self.player.next();
        self.sync_lyrics(true);
    }

    pub fn queue_prev(&mut self) {
        self.player.prev();
        self.sync_lyrics(true);
    }


    // ───────────────── 在线音源 ─────────────────

    /// 发起在线搜索（后台线程，避免卡界面）。
    pub fn trigger_online_search(&mut self) {
        let keyword = self.search.trim().to_string();
        if keyword.is_empty() { return; }
        if !self.service.ready {
            self.online_error = Some("音源服务还没就绪".into());
            return;
        }
        self.online_query = keyword.clone();
        self.online_loading = true;
        self.online_error = None;
        let port = self.service.port;
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _ = tx.send(crate::online::search(port, &keyword, "all"));
        });
        self.online_task = Some(rx);
    }

    /// 播放在线歌曲：先看缓存，没有就后台取流。
    pub fn play_online(&mut self, song: OnlineSong) {
        let quality = self.settings.quality.clone();
        let layer = self.settings.stream_layer.clone();
        let cached = crate::online::cache_path(&song, &quality);
        if cached.is_file() && std::fs::metadata(&cached).map(|meta| meta.len() > 2048).unwrap_or(false) {
            let track = Self::online_track(&cached, &song);
            self.play_tracks(vec![track], 0);
            return;
        }
        if !self.service.ready {
            self.toast("音源服务还没就绪");
            return;
        }
        self.toast(format!("正在准备：{}", song.name));
        let port = self.service.port;
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let result = crate::online::fetch_audio(port, &song, &quality, &layer)
                .map(|path| ZMusicApp::online_track(&path, &song));
            let _ = tx.send(result);
        });
        self.online_play_task = Some(rx);
    }

    fn online_track(path: &std::path::Path, song: &OnlineSong) -> Track {
        let mut track = library::track_from_path(path);
        track.id = song.key();
        track.title = song.name.clone();
        track.artist = song.artist.clone();
        track.album = song.album.clone();
        if track.duration <= 0.0 { track.duration = song.duration; }
        track
    }

    // ───────────────── WebDAV 同步 ─────────────────

    pub fn test_sync(&mut self) {
        let Some(dav) = crate::webdav::Dav::from_settings(&self.settings.sync) else {
            self.sync_message = "先填写 WebDAV 地址".into();
            return;
        };
        self.sync_busy = true;
        self.sync_message = "正在连接…".into();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let result = dav.test().map(|status| {
                if (200..300).contains(&status) {
                    format!("连接成功（HTTP {status}）")
                } else {
                    format!("服务器返回 HTTP {status}")
                }
            });
            let _ = tx.send(result);
        });
        self.sync_test_task = Some(rx);
    }

    pub fn start_sync(&mut self) {
        let Some(dav) = crate::webdav::Dav::from_settings(&self.settings.sync) else {
            self.sync_message = "先填写 WebDAV 地址".into();
            return;
        };
        self.sync_busy = true;
        self.sync_message = "正在同步…".into();
        let local = self.library.clone();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let result = (|| -> Result<(Library, String), String> {
                dav.ensure_dir()?;
                let remote = dav.get_library()?.unwrap_or_default();
                let merged = crate::webdav::merge(&local, &remote);
                dav.put_library(&merged)?;
                let text = format!("已同步 · 歌单 {} 个 · 收藏 {} 首", merged.playlists.len(), merged.favorites.len());
                Ok((merged, text))
            })();
            let _ = tx.send(result);
        });
        self.sync_task = Some(rx);
    }



    // ───────────────── 推荐流与平台切换 ─────────────────

    pub fn load_home(&mut self) {
        if !self.service.ready || self.feed_task.is_some() { return; }
        let port = self.service.port;
        let provider = self.provider.clone();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || { let _ = tx.send(crate::online::home(port, &provider)); });
        self.feed_task = Some(rx);
    }

    pub fn set_provider(&mut self, provider: &str) {
        if self.provider == provider { return; }
        self.provider = provider.to_string();
        self.feed = HomeFeed::default();
        self.market.clear();
        self.feed_task = None;
        self.market_task = None;
        if self.service.ready {
            self.load_home();
            self.load_market();
        }
    }

    pub fn set_category(&mut self, category: &str) {
        if self.market_category == category { return; }
        self.market_category = category.to_string();
        self.market.clear();
        self.market_task = None;
        if self.service.ready { self.load_market(); }
    }

    fn load_categories(&mut self) {
        if !self.service.ready || !self.categories.is_empty() { return; }
        let port = self.service.port;
        std::thread::spawn(move || {
            let list = crate::online::categories(port).unwrap_or_default();
            if list.is_empty() { return; }
            CATEGORIES.lock().map(|mut slot| *slot = list).ok();
        });
    }
    // ───────────────── 账号 / 扫码登录 / 签到 ─────────────────

    pub fn refresh_account(&mut self) {
        if !self.service.ready { return; }
        let port = self.service.port;
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || { let _ = tx.send(crate::account::status(port)); });
        self.account_task = Some(rx);
    }

    pub fn open_login(&mut self) {
        if !self.service.ready {
            self.toast("音源服务还没就绪");
            return;
        }
        let port = self.service.port;
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || { let _ = tx.send(crate::account::kugou_qr(port)); });
        self.login_task = Some(rx);
        self.login_check_at = None;
        self.login = Some(LoginUi {
            image: None,
            texture: None,
            key: String::new(),
            status: "正在获取二维码…".into(),
            started: Instant::now(),
            expires_in: 180,
        });
    }

    pub fn close_login(&mut self) {
        self.login = None;
        self.login_task = None;
        self.login_check_task = None;
        self.login_check_at = None;
    }

    pub fn sign_in(&mut self) {
        if !self.service.ready {
            self.toast("音源服务还没就绪");
            return;
        }
        let port = self.service.port;
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut parts = Vec::new();
            match crate::account::kugou_sign(port) {
                Ok(message) => parts.push(format!("酷狗：{message}")),
                Err(error) => parts.push(format!("酷狗：{error}")),
            }
            if let Ok(message) = crate::account::bodian_sign(port) {
                parts.push(format!("波点：{message}"));
            }
            let _ = tx.send(parts.join("　"));
        });
        self.sign_task = Some(rx);
    }

    // ───────────────── 歌单集市 ─────────────────

    pub fn load_market(&mut self) {
        if !self.service.ready || self.market_task.is_some() { return; }
        let port = self.service.port;
        let provider = self.provider.clone();
        let category = self.market_category.clone();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || { let _ = tx.send(crate::online::market(port, &provider, &category)); });
        self.market_task = Some(rx);
    }

    pub fn open_market(&mut self, playlist: crate::online::MarketPlaylist) {
        if !self.service.ready {
            self.toast("音源服务还没就绪");
            return;
        }
        self.market_open = Some(playlist.clone());
        self.market_songs.clear();
        self.market_loading = true;
        self.market_error = None;
        let port = self.service.port;
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _ = tx.send(crate::online::playlist_songs(port, &playlist.source, &playlist.id));
        });
        self.market_songs_task = Some(rx);
    }

    pub fn close_market(&mut self) {
        self.market_open = None;
        self.market_songs.clear();
        self.market_loading = false;
        self.market_songs_task = None;
    }
    // ───────────────── 后台任务与托盘 ─────────────────


    fn poll_account(&mut self) {
        if self.categories.is_empty() {
            if let Ok(list) = CATEGORIES.lock() {
                if !list.is_empty() { self.categories = list.clone(); }
            }
        }
        if self.service.ready && !self.bootstrapped {
            self.bootstrapped = true;
            self.refresh_account();
            self.load_home();
            self.load_categories();
            self.load_market();
        }

        if let Some(rx) = self.account_task.take() {
            match rx.try_recv() {
                Ok(Ok(status)) => self.account = status,
                Ok(Err(error)) => self.toast(error),
                Err(std::sync::mpsc::TryRecvError::Empty) => self.account_task = Some(rx),
                Err(std::sync::mpsc::TryRecvError::Disconnected) => {}
            }
        }

        if let Some(rx) = self.login_task.take() {
            match rx.try_recv() {
                Ok(Ok(qr)) => {
                    if let Some(login) = &mut self.login {
                        login.key = qr.key;
                        login.expires_in = qr.expires_in;
                        login.image = crate::cover::decode_image(&qr.png);
                        login.status = "请用酷狗 App 扫码".into();
                        login.started = Instant::now();
                    }
                }
                Ok(Err(error)) => {
                    if let Some(login) = &mut self.login { login.status = error; }
                }
                Err(std::sync::mpsc::TryRecvError::Empty) => self.login_task = Some(rx),
                Err(std::sync::mpsc::TryRecvError::Disconnected) => {}
            }
        }

        // 每 2 秒轮询一次扫码结果
        let poll_now = self.login.as_ref().map(|login| {
            !login.key.is_empty() && self.login_check_at.map(|at| at.elapsed() >= Duration::from_secs(2)).unwrap_or(true)
        }).unwrap_or(false);
        if poll_now {
            if let Some(login) = &self.login {
                let key = login.key.clone();
                let port = self.service.port;
                let (tx, rx) = std::sync::mpsc::channel();
                std::thread::spawn(move || { let _ = tx.send(crate::account::kugou_check(port, &key)); });
                self.login_check_task = Some(rx);
                self.login_check_at = Some(Instant::now());
            }
        }
        if let Some(rx) = self.login_check_task.take() {
            match rx.try_recv() {
                Ok(Ok((status, message))) => {
                    if status == 4 {
                        self.close_login();
                        self.toast("酷狗登录成功");
                        self.refresh_account();
                        self.load_market();
                    } else if let Some(login) = &mut self.login {
                        login.status = if status == 0 { "二维码已过期，点刷新".into() } else { message };
                    }
                }
                Ok(Err(error)) => {
                    if let Some(login) = &mut self.login { login.status = error; }
                }
                Err(std::sync::mpsc::TryRecvError::Empty) => self.login_check_task = Some(rx),
                Err(std::sync::mpsc::TryRecvError::Disconnected) => {}
            }
        }
        // 二维码过期太久就提示刷新
        if let Some(login) = &mut self.login {
            if login.key.is_empty() && login.status.starts_with("请用") {
                login.status = "二维码已过期，点刷新".into();
            }
        }

        if let Some(rx) = self.sign_task.take() {
            match rx.try_recv() {
                Ok(message) => {
                    self.toast(message);
                    self.refresh_account();
                }
                Err(std::sync::mpsc::TryRecvError::Empty) => self.sign_task = Some(rx),
                Err(std::sync::mpsc::TryRecvError::Disconnected) => {}
            }
        }

        if let Some(rx) = self.feed_task.take() {
            match rx.try_recv() {
                Ok(Ok(feed)) => self.feed = feed,
                Ok(Err(error)) => self.toast(error),
                Err(std::sync::mpsc::TryRecvError::Empty) => self.feed_task = Some(rx),
                Err(std::sync::mpsc::TryRecvError::Disconnected) => {}
            }
        }
        if let Some(rx) = self.market_task.take() {
            match rx.try_recv() {
                Ok(Ok(list)) => self.market = list,
                Ok(Err(error)) => self.toast(error),
                Err(std::sync::mpsc::TryRecvError::Empty) => self.market_task = Some(rx),
                Err(std::sync::mpsc::TryRecvError::Disconnected) => {}
            }
        }

        if let Some(rx) = self.market_songs_task.take() {
            match rx.try_recv() {
                Ok(Ok((_name, songs))) => {
                    self.market_songs = songs;
                    self.market_loading = false;
                }
                Ok(Err(error)) => {
                    self.market_error = Some(error);
                    self.market_loading = false;
                }
                Err(std::sync::mpsc::TryRecvError::Empty) => self.market_songs_task = Some(rx),
                Err(std::sync::mpsc::TryRecvError::Disconnected) => self.market_loading = false,
            }
        }
    }

    fn poll_tasks(&mut self) {
        if let Some(rx) = self.online_task.take() {
            match rx.try_recv() {
                Ok(Ok(songs)) => {
                    self.online_results = songs;
                    self.online_loading = false;
                }
                Ok(Err(error)) => {
                    self.online_error = Some(error);
                    self.online_loading = false;
                }
                Err(std::sync::mpsc::TryRecvError::Empty) => self.online_task = Some(rx),
                Err(std::sync::mpsc::TryRecvError::Disconnected) => self.online_loading = false,
            }
        }
        if let Some(rx) = self.online_play_task.take() {
            match rx.try_recv() {
                Ok(Ok(track)) => {
                    let title = track.title.clone();
                    self.play_tracks(vec![track], 0);
                    self.toast(format!("正在播放：{title}"));
                }
                Ok(Err(error)) => self.toast(error),
                Err(std::sync::mpsc::TryRecvError::Empty) => self.online_play_task = Some(rx),
                Err(std::sync::mpsc::TryRecvError::Disconnected) => {}
            }
        }
        if let Some(rx) = self.sync_test_task.take() {
            match rx.try_recv() {
                Ok(Ok(message)) | Ok(Err(message)) => {
                    self.sync_busy = false;
                    self.sync_message = message.clone();
                    self.toast(message);
                }
                Err(std::sync::mpsc::TryRecvError::Empty) => self.sync_test_task = Some(rx),
                Err(std::sync::mpsc::TryRecvError::Disconnected) => self.sync_busy = false,
            }
        }
        if let Some(rx) = self.sync_task.take() {
            match rx.try_recv() {
                Ok(Ok((library, message))) => {
                    self.library = library;
                    self.library_dirty = true;
                    self.sync_busy = false;
                    self.sync_message = message.clone();
                    self.toast(message);
                }
                Ok(Err(error)) => {
                    self.sync_busy = false;
                    self.sync_message = error.clone();
                    self.toast(error);
                }
                Err(std::sync::mpsc::TryRecvError::Empty) => self.sync_task = Some(rx),
                Err(std::sync::mpsc::TryRecvError::Disconnected) => self.sync_busy = false,
            }
        }

        // 在线搜索防抖：输入停顿 600ms 才发请求
        if self.search_online {
            let text = self.search.trim().to_string();
            if text.is_empty() {
                self.online_debounce = None;
            } else if text != self.online_query {
                match &self.online_debounce {
                    Some((pending, at)) if pending == &text => {
                        if at.elapsed() >= Duration::from_millis(600) {
                            self.online_debounce = None;
                            self.trigger_online_search();
                        }
                    }
                    _ => self.online_debounce = Some((text, Instant::now())),
                }
            }
        }
    }

    fn handle_tray(&mut self, ctx: &egui::Context) {
        let Some(rx) = &self.tray_rx else { return; };
        let commands: Vec<TrayCommand> = rx.try_iter().collect();
        for command in commands {
            match command {
                TrayCommand::Show => {
                    self.hidden = false;
                    ctx.send_viewport_cmd(egui::ViewportCommand::Visible(true));
                    ctx.send_viewport_cmd(egui::ViewportCommand::Focus);
                }
                TrayCommand::Toggle => {
                    self.hidden = !self.hidden;
                    ctx.send_viewport_cmd(egui::ViewportCommand::Visible(!self.hidden));
                    if !self.hidden { ctx.send_viewport_cmd(egui::ViewportCommand::Focus); }
                }
                TrayCommand::PlayPause => self.player.toggle(),
                TrayCommand::Next => self.queue_next(),
                TrayCommand::Prev => self.queue_prev(),
                TrayCommand::Quit => ctx.send_viewport_cmd(egui::ViewportCommand::Close),
            }
        }
    }

    fn keyboard(&mut self, ctx: &egui::Context) {
        if ctx.wants_keyboard_input() { return; }
        let (space, left, right, up, down, escape) = ctx.input(|input| (
            input.key_pressed(egui::Key::Space),
            input.modifiers.command && input.key_pressed(egui::Key::ArrowLeft),
            input.modifiers.command && input.key_pressed(egui::Key::ArrowRight),
            input.key_pressed(egui::Key::ArrowUp),
            input.key_pressed(egui::Key::ArrowDown),
            input.key_pressed(egui::Key::Escape),
        ));
        if space { self.player.toggle(); }
        if right { self.queue_next(); }
        if left { self.queue_prev(); }
        if up {
            let volume = (self.player.volume + 0.05).min(1.0);
            self.player.set_volume(volume);
            self.settings.last_volume = volume;
            self.settings_dirty = true;
        }
        if down {
            let volume = (self.player.volume - 0.05).max(0.0);
            self.player.set_volume(volume);
            self.settings.last_volume = volume;
            self.settings_dirty = true;
        }
        if escape {
            self.lyrics_open = false;
            self.queue_open = false;
        }
    }

    pub fn play_tracks(&mut self, tracks: Vec<Track>, index: usize) {
        if tracks.is_empty() { return; }
        self.player.play_queue(tracks, index);
        self.sync_lyrics(true);
        self.settings_dirty = true;
    }

    pub fn play_track(&mut self, track: Track) {
        let queue = if self.library.tracks.iter().any(|item| item.id == track.id) {
            self.library.tracks.clone()
        } else {
            vec![track.clone()]
        };
        let index = queue.iter().position(|item| item.id == track.id).unwrap_or(0);
        self.play_tracks(queue, index);
    }

    pub fn toggle_favorite(&mut self, id: &str) {
        self.library.toggle_favorite(id);
        self.library_dirty = true;
    }

    pub fn scan(&mut self) {
        let tracks = library::scan_folders(&self.library.folders);
        self.library.tracks = tracks;
        self.library_dirty = true;
        self.toast(format!("扫描完成，共 {} 首", self.library.tracks.len()));
    }

    pub fn add_playlist(&mut self) {
        let id = format!("pl-{}", self.library.playlists.len() + 1);
        let name = format!("新建歌单 {}", self.library.playlists.len() + 1);
        self.library.playlists.push(crate::model::Playlist { id, name, track_ids: Vec::new() });
        self.library_dirty = true;
    }


    fn sync_lyrics(&mut self, force: bool) {
        let Some(track) = self.player.current() else { return; };
        if !force && self.lyrics_track == track.id { return; }
        self.lyrics_track = track.id.clone();
        self.lyrics = Lyrics::load_for_audio(Path::new(&track.path));
    }

    /// 每帧把播放状态同步到系统媒体会话，并处理岛体发回来的控制命令。
    /// 岛仔关闭时不发布，避免任务栏/音量浮层里出现一个点了没反应的幽灵会话。
    fn sync_media_session(&mut self, frame: &eframe::Frame) {
        if !self.settings.island.enabled {
            if self.smtc.is_active() { self.smtc.stop(); }
            return;
        }
        let Some(hwnd) = window_hwnd(frame) else { return; };
        self.smtc.ensure(hwnd);

        let track = self.player.current().cloned();
        let cover = track.as_ref().and_then(|track| self.covers.raw(track));
        let snapshot = {
            let player = &self.player;
            match player.current() {
                Some(track) => crate::smtc_pub::Snapshot {
                    title: track.title.clone(),
                    artist: if track.artist.trim().is_empty() { "未知艺术家".to_string() } else { track.artist.clone() },
                    album: track.album.clone(),
                    playing: player.playing,
                    position: player.position(),
                    duration: player.duration(),
                    cover: cover.clone(),
                },
                None => crate::smtc_pub::Snapshot::default(),
            }
        };
        self.smtc.publish(&snapshot);

        // 本地 LRC 直接写进岛仔的歌词缓存：岛仔查词顺序是「本地缓存 → 在线」，
        // 这样没有在线歌词的本地曲目（自己录的、冷门歌）也能在岛上显示歌词。
        if !self.lyrics.lines.is_empty() {
            let key = format!("{}|{}|{:.0}", snapshot.title, snapshot.artist, snapshot.duration);
            if self.island_lyrics_key != key
                && crate::island_lyrics::publish(
                    &snapshot.title,
                    &snapshot.artist,
                    snapshot.duration,
                    &self.lyrics,
                )
            {
                self.island_lyrics_key = key;
            }
        }

        if let Some(error) = self.smtc.take_error() {
            self.toast(error);
        }

        let commands = self.smtc.drain();
        for command in commands {
            use crate::smtc_pub::Command;
            match command {
                Command::Play => self.player.set_playing(true),
                Command::Pause => self.player.set_playing(false),
                Command::Next => {
                    self.player.next();
                    self.sync_lyrics(true);
                }
                Command::Prev => {
                    self.player.prev();
                    self.sync_lyrics(true);
                }
                Command::Seek(seconds) => self.player.seek_to(seconds),
            }
        }
    }

    fn save_if_needed(&mut self) {
        if self.settings_dirty {
            let _ = self.store.save_settings(&self.settings);
            self.settings_dirty = false;
        }
        if self.library_dirty {
            let _ = self.store.save_library(&self.library);
            self.library_dirty = false;
        }
    }
}

impl eframe::App for ZMusicApp {
    fn update(&mut self, ctx: &egui::Context, frame: &mut eframe::Frame) {
        self.clock = ctx.input(|input| input.time);
        self.player.tick();
        self.player.sync_external_volume();
        // 岛仔的音量按钮改的是本进程的音频会话，和我们写回的是同一份状态，
        // 把读回来的音量落到设置里，重启后保持一致。
        if (self.player.volume - self.settings.last_volume).abs() > 0.011 {
            self.settings.last_volume = self.player.volume;
            self.settings_dirty = true;
        }
        self.sync_lyrics(false);
        let desired = self.settings.island.enabled;
        let exe_override = self.settings.island.executable.clone();
        self.island_host.sync(desired, &exe_override);
        self.sync_media_session(frame);
        self.service.sync(self.settings.online_enabled);
        self.poll_tasks();
        self.poll_account();
        self.handle_tray(ctx);

        // 强调色跟着当前封面走；换歌时整窗霞光会平滑过渡。
        let target = self.player.current().cloned().and_then(|track| self.covers.accent(&track)).unwrap_or(BRAND);
        self.accent = target;

        let palette = self.palette();
        crate::theme::paint_background(ctx, &palette, self.settings.gradient, self.clock);
        self.keyboard(ctx);

        ui::titlebar(self, ctx);
        ui::sidebar(self, ctx);
        ui::player_bar(self, ctx);
        // 队列是 SidePanel，必须在 CentralPanel 之前创建，否则会盖住内容。
        if self.queue_open { ui::queue_panel(self, ctx); }
        ui::main_view(self, ctx);
        if self.lyrics_open { ui::lyrics_overlay(self, ctx); }
        if self.login.is_some() { ui::login_overlay(self, ctx); }
        if self.market_open.is_some() { ui::market_overlay(self, ctx); }
        ui::notices(self, ctx);

        self.notices.retain(|notice| self.clock - notice.born < 3.4);

        self.save_if_needed();
        ctx.request_repaint_after(std::time::Duration::from_millis(16));
    }
}

/// 取主窗口的原生句柄：发布 SMTC 必须绑定一个属于本进程的顶层窗口。
fn window_hwnd(frame: &eframe::Frame) -> Option<isize> {
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    let handle = frame.window_handle().ok()?;
    match handle.as_raw() {
        RawWindowHandle::Win32(win32) => Some(win32.hwnd.get()),
        _ => None,
    }
}

fn install_fonts(ctx: &egui::Context) {
    let mut fonts = egui::FontDefinitions::default();
    for path in ["C:/Windows/Fonts/msyh.ttc", "C:/Windows/Fonts/msyhbd.ttc", "C:/Windows/Fonts/simhei.ttf"] {
        if let Ok(bytes) = std::fs::read(path) {
            fonts.font_data.insert("cjk".into(), egui::FontData::from_owned(bytes).into());
            if let Some(family) = fonts.families.get_mut(&egui::FontFamily::Proportional) {
                family.insert(0, "cjk".into());
            }
            if let Some(family) = fonts.families.get_mut(&egui::FontFamily::Monospace) {
                family.push("cjk".into());
            }
            break;
        }
    }
    ctx.set_fonts(fonts);
}

pub fn apply_theme(ctx: &egui::Context, settings: &Settings) {
    let palette = Palette::of(settings.theme != "light", BRAND);
    // egui 0.31 默认 ThemePreference::System：set_visuals 只会写入「系统当前主题」
    // 对应的那份 style。启动时系统主题尚未上报，随后 winit 切到浅色会导致
    // 深色设置被未修改的 light_style 覆盖。这里显式锁定主题偏好。
    ctx.set_theme(if palette.dark { egui::ThemePreference::Dark } else { egui::ThemePreference::Light });
    let mut visuals = if palette.dark { egui::Visuals::dark() } else { egui::Visuals::light() };
    visuals.window_fill = palette.bg_top;
    visuals.panel_fill = egui::Color32::TRANSPARENT;
    visuals.faint_bg_color = egui::Color32::TRANSPARENT;
    visuals.extreme_bg_color = if palette.dark {
        egui::Color32::from_rgba_unmultiplied(12, 12, 16, 200)
    } else {
        egui::Color32::from_rgba_unmultiplied(255, 255, 255, 220)
    };
    visuals.override_text_color = Some(palette.text);
    visuals.widgets.noninteractive.bg_stroke = egui::Stroke::new(1.0_f32, palette.divider);
    visuals.selection.bg_fill = palette.accent.gamma_multiply(0.45);
    visuals.selection.stroke = egui::Stroke::new(1.0_f32, palette.accent);
    // 圆角与悬浮反馈贴近液态玻璃
    for widget in [
        &mut visuals.widgets.inactive,
        &mut visuals.widgets.hovered,
        &mut visuals.widgets.active,
        &mut visuals.widgets.open,
    ] {
        widget.corner_radius = egui::CornerRadius::same(10);
    }
    ctx.set_visuals(visuals);
}
