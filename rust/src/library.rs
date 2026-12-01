use crate::model::Track;
use lofty::file::{AudioFile, TaggedFileExt};
use lofty::probe::Probe;
use lofty::tag::Accessor;
use std::path::Path;
use std::time::UNIX_EPOCH;
use walkdir::WalkDir;

const AUDIO_EXTS: [&str; 7] = ["mp3", "flac", "m4a", "wav", "ogg", "aac", "opus"];

pub fn is_audio(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| AUDIO_EXTS.contains(&ext.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

pub fn track_from_path(path: &Path) -> Track {
    let mut title = path.file_stem().and_then(|s| s.to_str()).unwrap_or("未知歌曲").to_string();
    let mut artist = String::new();
    let mut album = String::new();
    let mut duration = 0.0;

    if let Ok(tagged) = Probe::open(path).and_then(|probe| probe.read()) {
        duration = tagged.properties().duration().as_secs_f64();
        if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
            if let Some(value) = tag.title() { title = value.to_string(); }
            if let Some(value) = tag.artist() { artist = value.to_string(); }
            if let Some(value) = tag.album() { album = value.to_string(); }
        }
    }

    // 很多本地文件（尤其是裸 WAV）没有标签，lofty 拿不到时长。
    // 时长一旦为 0，进度条、seek 和同步到岛体的时间轴都会失效，这里补一次回退。
    if duration <= 0.0 {
        duration = fallback_duration(path).unwrap_or(0.0);
    }

    let added_at = std::fs::metadata(path)
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_secs())
        .unwrap_or(0);

    Track {
        id: path.to_string_lossy().to_string(),
        path: path.to_string_lossy().to_string(),
        title,
        artist,
        album,
        duration,
        added_at,
    }
}

/// 标签里没有时长时的回退：先问解码器，再按 WAV 头里的 byte_rate / data 大小算。
fn fallback_duration(path: &Path) -> Option<f64> {
    decoder_duration(path).or_else(|| wav_header_duration(path))
}

fn decoder_duration(path: &Path) -> Option<f64> {
    use rodio::{Decoder, Source};
    let file = std::fs::File::open(path).ok()?;
    let decoder = Decoder::new(std::io::BufReader::new(file)).ok()?;
    let duration = decoder.total_duration()?.as_secs_f64();
    (duration.is_finite() && duration > 0.0).then_some(duration)
}

fn wav_header_duration(path: &Path) -> Option<f64> {
    if !path.extension()?.to_str()?.eq_ignore_ascii_case("wav") { return None; }
    let data = std::fs::read(path).ok()?;
    if data.len() < 44 || &data[0..4] != b"RIFF" || &data[8..12] != b"WAVE" { return None; }
    let mut byte_rate = 0u32;
    let mut data_size = 0u32;
    let mut offset = 12usize;
    while offset + 8 <= data.len() {
        let id = &data[offset..offset + 4];
        let size = u32::from_le_bytes(data[offset + 4..offset + 8].try_into().ok()?) as usize;
        if id == b"fmt " && offset + 20 <= data.len() {
            byte_rate = u32::from_le_bytes(data[offset + 16..offset + 20].try_into().ok()?);
        } else if id == b"data" {
            let available = data.len().saturating_sub(offset + 8);
            data_size = size.min(available) as u32;
            break;
        }
        offset += 8 + size + (size & 1);
    }
    if byte_rate == 0 || data_size == 0 { return None; }
    Some(data_size as f64 / byte_rate as f64)
}

pub fn scan_folders(folders: &[String]) -> Vec<Track> {    let mut tracks = Vec::new();
    for folder in folders {
        for entry in WalkDir::new(folder).follow_links(true).into_iter().filter_map(Result::ok) {
            if !entry.file_type().is_file() || !is_audio(entry.path()) { continue; }
            tracks.push(track_from_path(entry.path()));
        }
    }
    tracks.sort_by(|a, b| b.added_at.cmp(&a.added_at).then_with(|| a.title.cmp(&b.title)));
    tracks.dedup_by(|a, b| a.path == b.path);
    tracks
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_audio_extensions_case_insensitively() {
        assert!(is_audio(Path::new("a.MP3")));
        assert!(is_audio(Path::new("a.flac")));
        assert!(!is_audio(Path::new("cover.jpg")));
    }

    #[test]
    fn falls_back_to_file_stem() {
        let track = track_from_path(Path::new("D:/music/夏夜晚风.mp3"));
        assert_eq!(track.title, "夏夜晚风");
        assert_eq!(track.id, "D:/music/夏夜晚风.mp3");
    }

    #[test]
    fn reads_duration_of_tagless_wav() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("testdata").join("demo.wav");
        if !path.exists() { return; }
        let track = track_from_path(&path);
        assert!(track.duration > 2.0, "demo.wav 时长应大于 2 秒，实际 {}", track.duration);
    }
}
