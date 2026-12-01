//! 把 Z music 发布成 Windows 系统媒体会话（SMTC）。
//!
//! 岛仔原版订阅的是 `GlobalSystemMediaTransportControlsSessionManager`：
//! `vendor/xiaotang-daozai/src/smtc.rs` 的 `query_system()` 会枚举系统里所有媒体会话，
//! 按 `media_rank()` 挑一个，再用 `read_session()` 读标题 / 歌手 / 状态 / 时间轴；
//! 岛体上的播放控制同样通过这个会话的 `TryTogglePlayPauseAsync` 等发回。
//!
//! 所以只要 Z music 自己成为一个标准媒体会话：
//! - 岛体自动显示当前曲目，不需要给 `daozai.exe` 打补丁；
//! - 岛上的播放 / 暂停 / 上一首 / 下一首 / 进度拖动会自动回到这里；
//! 完全满足「岛体用官仔原版、不做二次开发」的约定。
//!
//! 实现要点：
//! - 桌面程序发布 SMTC 必须走 `ISystemMediaTransportControlsInterop::GetForWindow`，
//!   这是唯一给 Win32 顶层窗口取 `SystemMediaTransportControls` 的入口；
//! - WinRT 对象与事件回调放在独立 MTA 线程，主线程只做「发快照 / 收命令」，
//!   避免和 eframe 自己的消息循环、COM 单元状态互相干扰；
//! - 回调里只往 channel 里塞命令，不碰播放器状态，杜绝跨线程数据竞争。

use std::sync::mpsc::{channel, Receiver, Sender, TryRecvError};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use windows::core::{factory, HSTRING};
use windows::Foundation::{TimeSpan, TypedEventHandler};
use windows::Media::{
    MediaPlaybackStatus, MediaPlaybackType, PlaybackPositionChangeRequestedEventArgs,
    SystemMediaTransportControls, SystemMediaTransportControlsButton,
    SystemMediaTransportControlsButtonPressedEventArgs, SystemMediaTransportControlsTimelineProperties,
};
use windows::Win32::Foundation::HWND;
use windows::Storage::Streams::{DataWriter, InMemoryRandomAccessStream, RandomAccessStreamReference};
use windows::Win32::System::WinRT::{
    ISystemMediaTransportControlsInterop, RoInitialize, RO_INIT_MULTITHREADED,
};

/// 岛体发回来的控制命令。
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Command {
    Play,
    Pause,
    Next,
    Prev,
    /// 跳到第几秒。
    Seek(f64),
}

/// 一次状态快照。只放纯数据，保证可以安全跨线程。
#[derive(Clone, Debug, Default)]
pub struct Snapshot {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub playing: bool,
    pub position: f64,
    pub duration: f64,
    /// 封面原始字节；岛体读的是 SMTC 会话缩略图，所以必须写进会话。
    pub cover: Option<Arc<Vec<u8>>>,
}

impl Snapshot {
    /// 元数据是否变化（用于避免每帧重写展示信息）。
    fn meta_key(&self) -> String {
        format!("{}\u{1}{}\u{1}{}\u{1}{:.3}", self.title, self.artist, self.album, self.duration)
    }
}

/// 主线程侧的发布器。没有窗口句柄、或岛仔关闭时不做事。
pub struct Publisher {
    tx: Option<Sender<Snapshot>>,
    rx: Option<Receiver<Command>>,
    hwnd: Option<isize>,
    last_meta: Option<String>,
    last_playing: Option<bool>,
    last_sent: Option<Instant>,
    pub error: Option<String>,
    reported: bool,
}

impl Default for Publisher {
    fn default() -> Self {
        Self { tx: None, rx: None, hwnd: None, last_meta: None, last_playing: None, last_sent: None, error: None, reported: false }
    }
}

impl Publisher {
    pub fn is_active(&self) -> bool {
        self.tx.is_some()
    }

    /// 停止发布：丢弃发送端后 MTA 线程会自己退出，并把会话状态置为 Closed。
    pub fn stop(&mut self) {
        self.tx = None;
        self.rx = None;
        self.last_meta = None;
        self.last_playing = None;
        self.last_sent = None;
    }

    /// 保证 MTA 线程已就绪。同一个 HWND 只初始化一次。
    pub fn ensure(&mut self, hwnd: isize) {
        if self.tx.is_some() && self.hwnd == Some(hwnd) {
            return;
        }
        self.stop();
        self.hwnd = Some(hwnd);
        match spawn_worker(hwnd) {
            Ok((tx, rx)) => {
                self.tx = Some(tx);
                self.rx = Some(rx);
                self.error = None;
            }
            Err(error) => {
                self.error = Some(error);
                self.tx = None;
                self.rx = None;
            }
        }
    }

    /// 推送状态。元数据变化立即推送，否则按 700ms 节流补进度。
    pub fn publish(&mut self, snapshot: &Snapshot) {
        let Some(tx) = &self.tx else { return };
        let meta = snapshot.meta_key();
        let changed = self.last_meta.as_deref() != Some(meta.as_str())
            || self.last_playing != Some(snapshot.playing);
        let due = self
            .last_sent
            .map(|at| at.elapsed() >= Duration::from_millis(700))
            .unwrap_or(true);
        if !changed && !due {
            return;
        }
        if tx.send(snapshot.clone()).is_ok() {
            self.last_meta = Some(meta);
            self.last_playing = Some(snapshot.playing);
            self.last_sent = Some(Instant::now());
        } else {
            // 线程已退出（例如窗口被销毁），下帧重新初始化。
            self.stop();
        }
    }

    /// 取出岛体发回来的命令。
    pub fn drain(&mut self) -> Vec<Command> {
        let Some(rx) = &self.rx else { return Vec::new() };
        let mut commands = Vec::new();
        loop {
            match rx.try_recv() {
                Ok(command) => commands.push(command),
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => {
                    self.tx = None;
                    self.rx = None;
                    break;
                }
            }
        }
        commands
    }

    /// 错误只提示一次，避免每帧刷屏。
    pub fn take_error(&mut self) -> Option<String> {
        if self.reported {
            return None;
        }
        let error = self.error.clone()?;
        self.reported = true;
        Some(error)
    }
}

impl Drop for Publisher {
    fn drop(&mut self) {
        self.stop();
    }
}

fn spawn_worker(hwnd: isize) -> Result<(Sender<Snapshot>, Receiver<Command>), String> {
    let (meta_tx, meta_rx) = channel::<Snapshot>();
    let (cmd_tx, cmd_rx) = channel::<Command>();
    let (ready_tx, ready_rx) = channel::<Result<(), String>>();

    thread::Builder::new()
        .name("zmusic-smtc".into())
        .spawn(move || worker(hwnd, meta_rx, cmd_tx, ready_tx))
        .map_err(|error| format!("无法创建 SMTC 线程：{error}"))?;

    match ready_rx.recv_timeout(Duration::from_secs(4)) {
        Ok(Ok(())) => Ok((meta_tx, cmd_rx)),
        Ok(Err(error)) => Err(error),
        Err(_) => Err("SMTC 初始化超时".into()),
    }
}

fn worker(
    hwnd: isize,
    meta_rx: Receiver<Snapshot>,
    cmd_tx: Sender<Command>,
    ready: Sender<Result<(), String>>,
) {
    // MTA：事件回调由 RPC 线程池投递，不需要消息泵。
    // 若单元已经被设置为 STA（RPC_E_CHANGED_MODE），WinRT 依然可用，忽略即可。
    unsafe {
        let _ = RoInitialize(RO_INIT_MULTITHREADED);
    }

    let controls: SystemMediaTransportControls =
        match factory::<SystemMediaTransportControls, ISystemMediaTransportControlsInterop>() {
            Ok(interop) => match unsafe { interop.GetForWindow(HWND(hwnd)) } {
                Ok(controls) => controls,
                Err(error) => {
                    let _ = ready.send(Err(format!("取窗口媒体控件失败：{error}")));
                    return;
                }
            },
            Err(error) => {
                let _ = ready.send(Err(format!("取系统媒体控件失败：{error}")));
                return;
            }
        };

    let _ = controls.SetIsEnabled(true);
    let _ = controls.SetIsPlayEnabled(true);
    let _ = controls.SetIsPauseEnabled(true);
    let _ = controls.SetIsNextEnabled(true);
    let _ = controls.SetIsPreviousEnabled(true);

    let buttons = cmd_tx.clone();
    let handler = TypedEventHandler::<
        SystemMediaTransportControls,
        SystemMediaTransportControlsButtonPressedEventArgs,
    >::new(move |_sender, args| {
        if let Some(args) = args {
            if let Ok(button) = args.Button() {
                let command = if button == SystemMediaTransportControlsButton::Play {
                    Some(Command::Play)
                } else if button == SystemMediaTransportControlsButton::Pause {
                    Some(Command::Pause)
                } else if button == SystemMediaTransportControlsButton::Next {
                    Some(Command::Next)
                } else if button == SystemMediaTransportControlsButton::Previous {
                    Some(Command::Prev)
                } else {
                    None
                };
                if let Some(command) = command {
                    let _ = buttons.send(command);
                }
            }
        }
        Ok(())
    });
    let token = controls.ButtonPressed(&handler).ok();

    // 岛体拖进度条走的是 TryChangePlaybackPositionAsync，落到这里而不是按钮事件。
    let seek_tx = cmd_tx.clone();
    let seek_handler = TypedEventHandler::<
        SystemMediaTransportControls,
        PlaybackPositionChangeRequestedEventArgs,
    >::new(move |_sender, args| {
        if let Some(args) = args {
            if let Ok(requested) = args.RequestedPlaybackPosition() {
                let seconds = requested.Duration as f64 / 10_000_000.0;
                if seconds.is_finite() && seconds >= 0.0 {
                    let _ = seek_tx.send(Command::Seek(seconds));
                }
            }
        }
        Ok(())
    });
    let seek_token = controls.PlaybackPositionChangeRequested(&seek_handler).ok();

    let _ = ready.send(Ok(()));

    let mut last_cover: Option<usize> = None;
    while let Ok(snapshot) = meta_rx.recv() {
        apply(&controls, &snapshot, &mut last_cover);
    }

    if let Some(token) = token {
        let _ = controls.RemoveButtonPressed(token);
    }
    if let Some(token) = seek_token {
        let _ = controls.RemovePlaybackPositionChangeRequested(token);
    }
    let _ = controls.SetPlaybackStatus(MediaPlaybackStatus::Closed);
}

/// 把封面写进会话缩略图。岛仔的 `read_artwork` 读的就是这里。
fn apply_thumbnail(updater: &windows::Media::SystemMediaTransportControlsDisplayUpdater, bytes: &[u8]) -> bool {
    let result = (|| -> windows::core::Result<()> {
        // DataWriter 只负责把字节封成 IBuffer；真正的随机访问流要自己建，
        // 这样 Seek(0) 与 CreateFromStream 都在同一个 IRandomAccessStream 上。
        let writer = DataWriter::new()?;
        writer.WriteBytes(bytes)?;
        let buffer = writer.DetachBuffer()?;
        let stream = InMemoryRandomAccessStream::new()?;
        let output = stream.GetOutputStreamAt(0)?;
        output.WriteAsync(&buffer)?.get()?;
        output.FlushAsync()?.get()?;
        stream.Seek(0)?;
        let reference = RandomAccessStreamReference::CreateFromStream(&stream)?;
        updater.SetThumbnail(&reference)?;
        Ok(())
    })();
    result.is_ok()
}

fn apply(controls: &SystemMediaTransportControls, snapshot: &Snapshot, last_cover: &mut Option<usize>) {
    let empty = snapshot.title.trim().is_empty();
    if empty {
        let _ = controls.SetPlaybackStatus(MediaPlaybackStatus::Stopped);
        return;
    }

    if let Ok(updater) = controls.DisplayUpdater() {
        let _ = updater.SetType(MediaPlaybackType::Music);
        if let Ok(music) = updater.MusicProperties() {
            let _ = music.SetTitle(&HSTRING::from(snapshot.title.as_str()));
            let _ = music.SetArtist(&HSTRING::from(snapshot.artist.as_str()));
            let _ = music.SetAlbumTitle(&HSTRING::from(snapshot.album.as_str()));
        }
        if let Some(cover) = &snapshot.cover {
            let id = Arc::as_ptr(cover) as usize;
            if *last_cover != Some(id) {
                if apply_thumbnail(&updater, cover) {
                    *last_cover = Some(id);
                }
            }
        }
        let _ = updater.Update();
    }

    let _ = controls.SetPlaybackStatus(if snapshot.playing {
        MediaPlaybackStatus::Playing
    } else {
        MediaPlaybackStatus::Paused
    });

    // 100ns 单位。岛仔用 EndTime 当总时长、Position 当进度，
    // 并在播放中按 LastUpdatedTime 外推，所以这里给真实进度即可。
    let duration = snapshot.duration.max(0.0);
    let position = snapshot.position.clamp(0.0, if duration > 0.0 { duration } else { f64::MAX });
    if let Ok(timeline) = SystemMediaTransportControlsTimelineProperties::new() {
        let zero = TimeSpan { Duration: 0 };
        let _ = timeline.SetStartTime(zero);
        let _ = timeline.SetMinSeekTime(zero);
        let end = TimeSpan { Duration: (duration * 10_000_000.0) as i64 };
        let _ = timeline.SetEndTime(end);
        if duration > 0.0 {
            let _ = timeline.SetMaxSeekTime(end);
        }
        let _ = timeline.SetPosition(TimeSpan { Duration: (position * 10_000_000.0) as i64 });
        let _ = controls.UpdateTimelineProperties(&timeline);
    }
}
