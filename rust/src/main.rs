mod account;
mod app;
mod cover;
mod http;
mod icons;
mod island_lyrics;
mod library;
mod lyrics;
mod model;
mod online;
mod player;
mod service;
mod session_volume;
mod smtc_pub;
mod store;
mod theme;
mod tray;
mod ui;
mod webdav;

use eframe::egui;

fn main() -> eframe::Result<()> {
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_title("Z music")
            .with_inner_size([1280.0, 840.0])
            .with_min_inner_size([960.0, 620.0])
            .with_position([40.0, 40.0])
            .with_decorations(false)
            .with_always_on_top()
            .with_transparent(false),
        ..Default::default()
    };
    eframe::run_native(
        "Z music",
        options,
        Box::new(|cc| Ok(Box::new(app::ZMusicApp::new(cc)))),
    )
}
