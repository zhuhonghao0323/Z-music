use crate::library;
use crate::lyrics::Lyrics;
use crate::model::{Library, PlayMode, Settings, Track};
use crate::player::Player;
use crate::store::Store;
use crate::ui;
use eframe::egui;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};
use walkdir::WalkDir;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum View {
    Home,
    Library,
    Playlists,
    Search,
    Settings,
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
    pub view: View,
    pub search: String,
    pub selected_playlist: Option<String>,
    pub new_folder: String,
    pub toast: Option<(String, f64)>,
    pub settings_dirty: bool,
    pub library_dirty: bool,
    pub lyrics_track: String,
    /// 已经写进岛仔歌词缓存的「歌名|歌手|时长」键，避免每帧重复写盘。
    pub island_lyrics_key: String,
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
            view: View::Home,
            search: String::new(),
            selected_playlist: None,
            new_folder: String::new(),
            toast: None,
            settings_dirty: false,
            library_dirty: false,
            lyrics_track: String::new(),
            island_lyrics_key: String::new(),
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
        self.toast = Some((message.into(), 0.0));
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

    pub fn add_to_playlist(&mut self, track_id: &str) {
        let Some(id) = self.selected_playlist.clone() else {
            self.toast("先在左侧选择一个歌单");
            return;
        };
        if let Some(playlist) = self.library.playlists.iter_mut().find(|item| item.id == id) {
            if !playlist.track_ids.contains(&track_id.to_string()) {
                playlist.track_ids.push(track_id.to_string());
                self.library_dirty = true;
                self.toast("已加入歌单");
            }
        }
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

        ui::titlebar(self, ctx);
        ui::sidebar(self, ctx);
        ui::player_bar(self, ctx);
        ui::main_view(self, ctx);
        ui::toast(self, ctx);

        if let Some((_, started)) = &mut self.toast {
            *started += ctx.input(|i| i.stable_dt).min(0.1) as f64;
            if *started > 2.6 { self.toast = None; }
        }

        self.save_if_needed();
        ctx.request_repaint_after(std::time::Duration::from_millis(33));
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
    let light = settings.theme == "light";
    // egui 0.31 默认 ThemePreference::System：set_visuals 只会写入「系统当前主题」
    // 对应的那份 style。启动时系统主题尚未上报，随后 winit 切到浅色会导致
    // 深色设置被未修改的 light_style 覆盖。这里显式锁定主题偏好。
    ctx.set_theme(if light { egui::ThemePreference::Light } else { egui::ThemePreference::Dark });
    let mut visuals = if light { egui::Visuals::light() } else { egui::Visuals::dark() };
    visuals.window_fill = if settings.theme == "light" {
        egui::Color32::from_rgb(240, 243, 249)
    } else {
        egui::Color32::from_rgb(16, 15, 18)
    };
    visuals.panel_fill = visuals.window_fill;
    visuals.override_text_color = Some(if settings.theme == "light" {
        egui::Color32::from_rgb(24, 26, 32)
    } else {
        egui::Color32::from_rgb(246, 241, 232)
    });
    visuals.widgets.noninteractive.bg_stroke = egui::Stroke::new(1.0_f32, egui::Color32::from_white_alpha(18));
    // 圆角与悬浮反馈贴近液态玻璃
    visuals.widgets.inactive.corner_radius = egui::CornerRadius::same(10);
    visuals.widgets.hovered.corner_radius = egui::CornerRadius::same(10);
    visuals.widgets.active.corner_radius = egui::CornerRadius::same(10);
    ctx.set_visuals(visuals);
}
