use crate::model::{Library, Settings};
use anyhow::{Context, Result};
use std::fs;
use std::path::{Path, PathBuf};

pub struct Store {
    pub dir: PathBuf,
}

impl Default for Store {
    fn default() -> Self {
        Self::new()
    }
}

impl Store {
    pub fn new() -> Self {
        let dir = dirs::data_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("ZMusicRS");
        let _ = fs::create_dir_all(&dir);
        Self { dir }
    }

    fn settings_path(&self) -> PathBuf { self.dir.join("settings.json") }
    fn library_path(&self) -> PathBuf { self.dir.join("library.json") }

    pub fn load(&self) -> (Settings, Library) {
        let mut settings: Settings = read_json(&self.settings_path()).unwrap_or_default();
        let mut library: Library = read_json(&self.library_path()).unwrap_or_default();

        // 首次运行从旧 Electron 版迁移，避免用户重新添加文件夹
        if !self.settings_path().exists() {
            if let Some(old) = legacy_dir() {
                if let Ok(old_settings) = read_json::<serde_json::Value>(&old.join("settings.json")) {
                    migrate_settings(&old_settings, &mut settings);
                }
                if let Ok(old_library) = read_json::<serde_json::Value>(&old.join("library.json")) {
                    migrate_library(&old_library, &mut library);
                }
            }
        }

        settings.last_volume = settings.last_volume.clamp(0.0, 1.0);
        settings.island.size = settings.island.size.clamp(80, 140);

        // 首次启动（含刚完成迁移）立即落盘，避免用户还没改设置时找不到配置文件。
        if !self.settings_path().exists() {
            let _ = self.save_settings(&settings);
        }
        if !self.library_path().exists() {
            let _ = self.save_library(&library);
        }
        (settings, library)
    }

    pub fn save_settings(&self, settings: &Settings) -> Result<()> {
        write_json(&self.settings_path(), settings)
    }

    pub fn save_library(&self, library: &Library) -> Result<()> {
        write_json(&self.library_path(), library)
    }
}

fn legacy_dir() -> Option<PathBuf> {
    dirs::data_dir().map(|dir| dir.join("BeansMusic")).filter(|dir| dir.exists())
}

fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Result<T> {
    let text = fs::read_to_string(path).with_context(|| format!("读取 {} 失败", path.display()))?;
    serde_json::from_str(&text).with_context(|| format!("解析 {} 失败", path.display()))
}

fn write_json<T: serde::Serialize>(path: &Path, value: &T) -> Result<()> {
    let tmp = path.with_extension("json.tmp");
    let text = serde_json::to_string_pretty(value)?;
    fs::write(&tmp, text)?;
    fs::rename(&tmp, path)?;
    Ok(())
}

fn migrate_settings(old: &serde_json::Value, settings: &mut Settings) {
    if let Some(theme) = old.get("theme").and_then(|v| v.as_str()) {
        settings.theme = theme.to_string();
    }
    if let Some(gradient) = old.get("gradient").and_then(|v| v.as_bool()) {
        settings.gradient = gradient;
    }
    if let Some(volume) = old.get("lastVolume").and_then(|v| v.as_f64()) {
        settings.last_volume = volume as f32;
    }
    if let Some(mode) = old.get("playMode").and_then(|v| v.as_str()) {
        settings.play_mode = mode.to_string();
    }
    if let Some(island) = old.get("island") {
        if let Some(shape) = island.get("shape").and_then(|v| v.as_str()) { settings.island.shape = shape.to_string(); }
        if let Some(dock) = island.get("dock").and_then(|v| v.as_str()) { settings.island.dock = dock.to_string(); }
        if let Some(size) = island.get("size").and_then(|v| v.as_u64()) { settings.island.size = size as u32; }
        if let Some(lyrics) = island.get("lyrics").and_then(|v| v.as_bool()) { settings.island.lyrics = lyrics; }
    }
}

fn migrate_library(old: &serde_json::Value, library: &mut Library) {
    if let Some(folders) = old.get("folders").and_then(|v| v.as_array()) {
        library.folders = folders.iter().filter_map(|v| v.as_str().map(str::to_string)).collect();
    }
    if let Some(tracks) = old.get("tracks").and_then(|v| v.as_array()) {
        for item in tracks {
            let Some(path) = item.get("path").and_then(|v| v.as_str()) else { continue };
            library.tracks.push(crate::library::track_from_path(Path::new(path)));
        }
    }
    if let Some(favorites) = old.get("favorites").and_then(|v| v.as_array()) {
        library.favorites = favorites.iter().filter_map(|v| v.as_str().map(str::to_string)).collect();
    }
    if let Some(playlists) = old.get("playlists").and_then(|v| v.as_array()) {
        for item in playlists {
            let Some(id) = item.get("id").and_then(|v| v.as_str()) else { continue };
            let Some(name) = item.get("name").and_then(|v| v.as_str()) else { continue };
            let track_ids = item.get("trackIds").and_then(|v| v.as_array())
                .map(|ids| ids.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
                .unwrap_or_default();
            library.playlists.push(crate::model::Playlist { id: id.to_string(), name: name.to_string(), track_ids });
        }
    }
}
