use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub theme: String,
    pub gradient: bool,
    pub island: IslandSettings,
    pub last_volume: f32,
    pub play_mode: String,
    pub quality: String,
    pub stream_layer: String,
    pub sync: SyncSettings,
    /// 音乐库排序：recent / title / artist / album
    pub sort: String,
    /// 音乐库布局：list / grid
    pub layout: String,
    /// 播放器底栏是否显示当前歌词行
    pub bar_lyrics: bool,
    /// 是否启用在线音源（本地 Node sidecar）
    pub online_enabled: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: "light".into(),
            gradient: false,
            island: IslandSettings::default(),
            last_volume: 0.8,
            play_mode: "sequential".into(),
            quality: "128k".into(),
            stream_layer: "auto".into(),
            sync: SyncSettings::default(),
            sort: "recent".into(),
            layout: "list".into(),
            bar_lyrics: true,
            online_enabled: true,
        }
    }
}

/// Z music 只负责「是否启动岛仔原版进程」以及可执行文件位置。
/// 形态、吸附、悬停展开、图钉、拖动等全部由岛仔自身管理。
/// shape / dock / size / lyrics 是 Electron 版遗留字段，保留以兼容旧配置，本轮不再读取。
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
#[allow(dead_code)]
pub struct IslandSettings {
    pub shape: String,
    pub dock: String,
    pub size: u32,
    pub lyrics: bool,
    pub enabled: bool,
    /// 岛仔原版可执行文件覆盖路径；留空时按约定目录自动查找。
    pub executable: String,
}

impl Default for IslandSettings {
    fn default() -> Self {
        Self {
            shape: "notch".into(),
            dock: "top".into(),
            size: 100,
            lyrics: true,
            enabled: true,
            executable: String::new(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct SyncSettings {
    pub base_url: String,
    pub username: String,
    pub password: String,
    pub directory: String,
}

impl Default for SyncSettings {
    fn default() -> Self {
        Self { base_url: String::new(), username: String::new(), password: String::new(), directory: "/BeansMusic".into() }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Track {
    pub id: String,
    pub path: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration: f64,
    #[serde(default)]
    pub added_at: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Playlist {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub track_ids: Vec<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Library {
    pub folders: Vec<String>,
    pub tracks: Vec<Track>,
    pub playlists: Vec<Playlist>,
    pub favorites: Vec<String>,
    pub last_sync_at: u64,
}

impl Library {
    pub fn track(&self, id: &str) -> Option<&Track> {
        self.tracks.iter().find(|track| track.id == id)
    }

    pub fn is_favorite(&self, id: &str) -> bool {
        self.favorites.iter().any(|item| item == id)
    }

    pub fn toggle_favorite(&mut self, id: &str) {
        if self.is_favorite(id) {
            self.favorites.retain(|item| item != id);
        } else {
            self.favorites.push(id.to_string());
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SortKey {
    Recent,
    Title,
    Artist,
    Album,
}

impl SortKey {
    pub fn label(self) -> &'static str {
        match self {
            Self::Recent => "最近加入",
            Self::Title => "按歌名",
            Self::Artist => "按歌手",
            Self::Album => "按专辑",
        }
    }

    pub fn as_key(self) -> &'static str {
        match self {
            Self::Recent => "recent",
            Self::Title => "title",
            Self::Artist => "artist",
            Self::Album => "album",
        }
    }

    pub fn from_key(value: &str) -> Self {
        match value {
            "title" => Self::Title,
            "artist" => Self::Artist,
            "album" => Self::Album,
            _ => Self::Recent,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PlayMode {
    Sequential,
    RepeatOne,
    Shuffle,
}

impl PlayMode {
    pub fn label(self) -> &'static str {
        match self {
            Self::Sequential => "顺序播放",
            Self::RepeatOne => "单曲循环",
            Self::Shuffle => "随机播放",
        }
    }

    pub fn next(self) -> Self {
        match self {
            Self::Sequential => Self::RepeatOne,
            Self::RepeatOne => Self::Shuffle,
            Self::Shuffle => Self::Sequential,
        }
    }

    pub fn as_key(self) -> &'static str {
        match self {
            Self::Sequential => "sequential",
            Self::RepeatOne => "repeat-one",
            Self::Shuffle => "shuffle",
        }
    }

    pub fn from_key(value: &str) -> Self {
        match value {
            "repeat-one" => Self::RepeatOne,
            "shuffle" => Self::Shuffle,
            _ => Self::Sequential,
        }
    }
}
