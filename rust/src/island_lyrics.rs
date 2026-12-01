//! 把 Z music 已解析的本地 LRC 写进岛仔的歌词缓存。
//!
//! 岛仔查词的顺序是「本地缓存 → 网易云 → QQ 音乐 → LRCLIB」，缓存文件是
//! `%APPDATA%\Daozai\lyrics\{fnv1a(title|artist|duration)}.lrc`，见
//! `vendor/xiaotang-daozai/src/lyrics.rs` 的 `cache_path()` / `read_cache()`。
//!
//! 我们按同样的键和同样的 LRC 文本写一份，岛仔就会直接显示本地歌词；
//! 本地文件通常没有在线歌词（自己录的、冷门曲目），这条路比联网匹配可靠得多。
//!
//! 两个必须对齐的细节：
//! - 归一化：`normalized()` 只保留字母数字并转小写，空格标点全部丢掉；
//! - 时长：键里是 `{duration:.0}`，必须用**发布给岛仔的同一份时长**，否则键对不上。

use crate::lyrics::Lyrics;
use std::path::PathBuf;

/// 岛仔的歌词缓存目录。
pub fn cache_dir() -> Option<PathBuf> {
    dirs::data_dir().map(|dir| dir.join("Daozai").join("lyrics"))
}

fn normalized(text: &str) -> String {
    text.chars().flat_map(char::to_lowercase).filter(|c| c.is_alphanumeric()).collect()
}

fn cache_key(title: &str, artist: &str, duration: f64) -> String {
    format!("{}|{}|{duration:.0}", normalized(title), normalized(artist))
}

/// 与岛仔 `cache_path()` 完全一致的 FNV-1a 64。
fn fnv1a(text: &str) -> u64 {
    text.bytes().fold(14695981039346656037u64, |hash, byte| {
        (hash ^ byte as u64).wrapping_mul(1099511628211)
    })
}

pub fn cache_path(title: &str, artist: &str, duration: f64) -> Option<PathBuf> {
    let dir = cache_dir()?;
    Some(dir.join(format!("{:016x}.lrc", fnv1a(&cache_key(title, artist, duration)))))
}

/// 把歌词写成岛仔能直接读取的 LRC。返回是否真的写入。
pub fn publish(title: &str, artist: &str, duration: f64, lyrics: &Lyrics) -> bool {
    if title.trim().is_empty() || lyrics.lines.is_empty() {
        return false;
    }
    let Some(path) = cache_path(title, artist, duration) else { return false };
    if let Some(parent) = path.parent() {
        if std::fs::create_dir_all(parent).is_err() { return false; }
    }

    let mut text = String::with_capacity(lyrics.lines.len() * 32);
    for (time, line) in &lyrics.lines {
        let line = line.trim();
        if line.is_empty() { continue; }
        let minutes = (time / 60.0).floor().max(0.0) as u32;
        let seconds = (*time - minutes as f64 * 60.0).clamp(0.0, 59.999);
        text.push_str(&format!("[{minutes:02}:{seconds:06.3}]{line}\n"));
    }
    if text.is_empty() { return false; }

    // 岛仔确认「所有来源都没有歌词」时会写一个同名 `.none` 记 7 天，
    // 不清掉它，即使缓存里有词也会被当成「近期已确认没有」直接跳过。
    let _ = std::fs::remove_file(path.with_extension("none"));
    std::fs::write(&path, text).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn key_matches_daozai_normalization() {
        // 空格、标点、大小写都不参与哈希键。
        assert_eq!(cache_key("Demo Song", "Some-One", 3.4), cache_key("demosong", "someone", 3.0));
        assert_eq!(cache_key("夏 夜", "某 人", 12.6), "夏夜|某人|13");
    }

    #[test]
    fn lrc_text_is_parseable_by_timestamp_rules() {
        let lyrics = Lyrics::parse("[00:01.00]第一句\n[00:03.50]第二句");
        let mut text = String::new();
        for (time, line) in &lyrics.lines {
            let minutes = (time / 60.0).floor() as u32;
            let seconds = time - minutes as f64 * 60.0;
            text.push_str(&format!("[{minutes:02}:{seconds:06.3}]{line}\n"));
        }
        assert!(text.contains("[00:01.000]第一句"));
        assert!(text.contains("[00:03.500]第二句"));
    }

    #[test]
    fn empty_lyrics_are_not_written() {
        assert!(!publish("任意歌曲", "任意歌手", 10.0, &Lyrics::default()));
    }
}
