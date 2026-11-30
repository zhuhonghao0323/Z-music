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

pub fn scan_folders(folders: &[String]) -> Vec<Track> {
    let mut tracks = Vec::new();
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
}
