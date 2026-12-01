//! 系统托盘：托盘图标 + 右键菜单。
//!
//! 托盘必须在自己的消息循环里跑（eframe 不暴露窗口过程），所以这里单独开一个线程，
//! 建一个 message-only 窗口接收 `Shell_NotifyIcon` 的回调，再把用户选择通过 channel
//! 交回主线程。图标是运行时用 GDI 画出来的：琥珀色圆角块 + 三根音柱，不依赖资源文件。

use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Mutex, OnceLock};
use std::thread;

use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::Graphics::Gdi::{
    CreateBitmap, CreateDIBSection, DeleteObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
    DIB_RGB_COLORS, HGDIOBJ,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Shell::{
    Shell_NotifyIconW, NIF_ICON, NIF_MESSAGE, NIF_TIP, NIM_ADD, NIM_DELETE, NOTIFYICONDATAW,
};
use windows::Win32::UI::WindowsAndMessaging::{
    AppendMenuW, CreateIconIndirect, CreatePopupMenu, CreateWindowExW, DefWindowProcW,
    DestroyMenu, DispatchMessageW, GetMessageW, PostQuitMessage,
    RegisterClassW, SetForegroundWindow, TrackPopupMenu, TranslateMessage,
    MSG, TPM_NONOTIFY, TPM_RETURNCMD, WM_APP, WM_CONTEXTMENU, WM_DESTROY, WM_LBUTTONDBLCLK,
    WM_LBUTTONUP, WM_RBUTTONUP, WNDCLASSW, WS_OVERLAPPED, ICONINFO,
};

const TRAY_ID: u32 = 1;
const CALLBACK_MESSAGE: u32 = WM_APP + 1;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TrayCommand {
    Show,
    Toggle,
    PlayPause,
    Next,
    Prev,
    Quit,
}

static SENDER: OnceLock<Mutex<Option<Sender<TrayCommand>>>> = OnceLock::new();

/// 创建托盘图标。返回 None 表示系统不支持或创建失败，界面不受影响。
pub fn spawn() -> Option<Receiver<TrayCommand>> {
    let (tx, rx) = channel();
    *SENDER.get_or_init(|| Mutex::new(None)).lock().ok()? = Some(tx);
    thread::Builder::new()
        .name("zmusic-tray".into())
        .spawn(|| unsafe {
            if let Err(error) = run() {
                eprintln!("tray: {error}");
            }
        })
        .ok()?;
    Some(rx)
}

fn send(command: TrayCommand) {
    if let Some(sender) = SENDER.get().and_then(|slot| slot.lock().ok()).as_ref().and_then(|slot| slot.as_ref()) {
        let _ = sender.send(command);
    }
}

unsafe fn run() -> Result<(), String> {
    let instance = GetModuleHandleW(PCWSTR::null()).map_err(|error| error.to_string())?;
    let class_name = w!("ZMusicTrayWindow");
    let window_class = WNDCLASSW {
        lpfnWndProc: Some(window_proc),
        hInstance: instance.into(),
        lpszClassName: class_name,
        ..Default::default()
    };
    if RegisterClassW(&window_class) == 0 {
        return Err("注册托盘窗口类失败".into());
    }
    let hwnd = CreateWindowExW(
        Default::default(),
        class_name,
        w!("Z music 托盘"),
        WS_OVERLAPPED,
        0, 0, 0, 0,
        HWND::default(),
        None,
        instance,
        None,
    );
    if hwnd.0 == 0 {
        return Err("创建托盘窗口失败".into());
    }

    let icon = create_icon().unwrap_or_default();
    let mut data = NOTIFYICONDATAW {
        cbSize: std::mem::size_of::<NOTIFYICONDATAW>() as u32,
        hWnd: hwnd,
        uID: TRAY_ID,
        uFlags: NIF_MESSAGE | NIF_ICON | NIF_TIP,
        uCallbackMessage: CALLBACK_MESSAGE,
        hIcon: icon,
        ..Default::default()
    };
    let tip: Vec<u16> = "Z music".encode_utf16().chain(std::iter::once(0)).collect();
    let copy = tip.len().min(data.szTip.len());
    data.szTip[..copy].copy_from_slice(&tip[..copy]);

    if !Shell_NotifyIconW(NIM_ADD, &data).as_bool() {
        return Err("添加托盘图标失败".into());
    }

    let mut message = MSG::default();
    loop {
        let result = GetMessageW(&mut message, HWND::default(), 0, 0).0;
        if result <= 0 { break; }
        TranslateMessage(&message);
        DispatchMessageW(&message);
        if message.message == WM_DESTROY { break; }
    }
    let _ = Shell_NotifyIconW(NIM_DELETE, &data);
    let _ = DeleteObject(HGDIOBJ(icon.0));
    Ok(())
}

unsafe extern "system" fn window_proc(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match message {
        CALLBACK_MESSAGE => {
            match lparam.0 as u32 {
                WM_LBUTTONUP => send(TrayCommand::Show),
                WM_LBUTTONDBLCLK => send(TrayCommand::Toggle),
                WM_RBUTTONUP | WM_CONTEXTMENU => show_menu(hwnd),
                _ => {}
            }
            LRESULT(0)
        }
        WM_DESTROY => {
            PostQuitMessage(0);
            LRESULT(0)
        }
        _ => DefWindowProcW(hwnd, message, wparam, lparam),
    }
}

unsafe fn show_menu(hwnd: HWND) {
    let Ok(menu) = CreatePopupMenu() else { return };
    let items: [(u32, &str); 6] = [
        (1, "显示主窗口"),
        (2, "播放 / 暂停"),
        (3, "上一首"),
        (4, "下一首"),
        (0, ""),
        (5, "退出 Z music"),
    ];
    for (id, label) in items {
        if id == 0 {
            let _ = AppendMenuW(menu, windows::Win32::UI::WindowsAndMessaging::MF_SEPARATOR, 0, w!(""));
            continue;
        }
        let text: Vec<u16> = label.encode_utf16().chain(std::iter::once(0)).collect();
        let _ = AppendMenuW(menu, windows::Win32::UI::WindowsAndMessaging::MF_STRING, id as usize, PCWSTR(text.as_ptr()));
    }
    // TrackPopupMenu 要求窗口在前台，否则点外面收不起来。
    let _ = SetForegroundWindow(hwnd);
    let command = TrackPopupMenu(
        menu,
        TPM_RETURNCMD | TPM_NONOTIFY,
        0, 0, 0, hwnd, None,
    );
    let _ = DestroyMenu(menu);
    match command.0 {
        1 => send(TrayCommand::Show),
        2 => send(TrayCommand::PlayPause),
        3 => send(TrayCommand::Prev),
        4 => send(TrayCommand::Next),
        5 => send(TrayCommand::Quit),
        _ => {}
    }
}

/// 运行时画一个 32×32 的图标：琥珀圆角底 + 三根深色音柱。
unsafe fn create_icon() -> Result<windows::Win32::UI::WindowsAndMessaging::HICON, String> {
    const SIZE: i32 = 32;
    let mut pixels = vec![0u8; (SIZE * SIZE * 4) as usize];
    for y in 0..SIZE {
        for x in 0..SIZE {
            let index = ((y * SIZE + x) * 4) as usize;
            let dx = x as f32 - 15.5;
            let dy = y as f32 - 15.5;
            let inside = dx * dx + dy * dy <= 15.0 * 15.0;
            if !inside { continue; }
            pixels[index] = 58;      // B
            pixels[index + 1] = 160; // G
            pixels[index + 2] = 226; // R  → 琥珀
            pixels[index + 3] = 255;
        }
    }
    for (bar, height) in [(10usize, 10usize), (15, 16), (20, 12)] {
        for y in (26 - height)..24 {
            for x in bar..bar + 3 {
                let index = ((y as i32 * SIZE + x as i32) * 4) as usize;
                pixels[index] = 22;
                pixels[index + 1] = 20;
                pixels[index + 2] = 24;
            }
        }
    }

    let header = BITMAPINFOHEADER {
        biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
        biWidth: SIZE,
        biHeight: -SIZE,
        biPlanes: 1,
        biBitCount: 32,
        biCompression: BI_RGB.0,
        ..Default::default()
    };
    let info = BITMAPINFO { bmiHeader: header, ..Default::default() };
    let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
    let color = CreateDIBSection(None, &info, DIB_RGB_COLORS, &mut bits, None, 0)
        .map_err(|error| error.to_string())?;
    if bits.is_null() { return Err("图标位图创建失败".into()); }
    std::ptr::copy_nonoverlapping(pixels.as_ptr(), bits as *mut u8, pixels.len());

    let mask = CreateBitmap(SIZE, SIZE, 1, 1, None);
    let icon = CreateIconIndirect(&ICONINFO {
        fIcon: true.into(),
        xHotspot: 0,
        yHotspot: 0,
        hbmMask: mask,
        hbmColor: color,
    })
    .map_err(|error| error.to_string())?;
    let _ = DeleteObject(HGDIOBJ(mask.0));
    let _ = DeleteObject(HGDIOBJ(color.0));
    Ok(icon)
}
