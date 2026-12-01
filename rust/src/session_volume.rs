//! 读写本进程在 Windows 音量混合器里的那条音频会话。
//!
//! 岛仔的音量按钮走的就是这里：`vendor/xiaotang-daozai/src/music_volume.rs` 按来源进程名
//! 找到对应进程的 `ISimpleAudioVolume`，直接改会话音量。我们的来源是 `zmusic.exe`，
//! 所以只要 Z music 也读写同一个会话，岛体和大面板的音量滑块就是同一份状态，
//! 不会出现「一边 80% 一边 50%，实际响度却是两者相乘」的错位。

use windows::core::Interface;
use windows::Win32::Media::Audio::{
    eConsole, eRender, IAudioSessionControl2, IAudioSessionManager2, IMMDeviceEnumerator,
    ISimpleAudioVolume, MMDeviceEnumerator,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED,
};

/// 找到属于本进程的渲染会话并执行操作。没有会话（还没播过声音）时返回 None。
fn with_volume<T>(action: impl FnOnce(&ISimpleAudioVolume) -> T) -> Option<T> {
    unsafe {
        // 主线程可能已经是 winit 初始化过的 STA，这里再按 MTA 初始化会返回
        // RPC_E_CHANGED_MODE；单元已经初始化过就不影响后续调用，忽略错误即可。
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);

        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
        let device = enumerator.GetDefaultAudioEndpoint(eRender, eConsole).ok()?;
        let manager: IAudioSessionManager2 = device.Activate(CLSCTX_ALL, None).ok()?;
        let sessions = manager.GetSessionEnumerator().ok()?;
        let count = sessions.GetCount().ok()?;
        let pid = std::process::id();

        for index in 0..count as i32 {
            let Ok(control) = sessions.GetSession(index) else { continue };
            let Ok(control) = control.cast::<IAudioSessionControl2>() else { continue };
            if control.GetProcessId().ok() != Some(pid) { continue; }
            let Ok(volume) = control.cast::<ISimpleAudioVolume>() else { continue };
            return Some(action(&volume));
        }
        None
    }
}

/// 当前会话音量（0..=100）与静音状态。
pub fn get() -> Option<(u32, bool)> {
    with_volume(|volume| {
        let level = unsafe { volume.GetMasterVolume() }.ok()?;
        let muted = unsafe { volume.GetMute() }.ok()?.as_bool();
        Some(((level.clamp(0.0, 1.0) * 100.0).round() as u32, muted))
    })
    .flatten()
}

/// 写入会话音量；成功返回 true。
pub fn set(percent: u32) -> bool {
    let level = percent.min(100) as f32 / 100.0;
    with_volume(|volume| unsafe { volume.SetMasterVolume(level, std::ptr::null()) }.is_ok())
        .unwrap_or(false)
}
