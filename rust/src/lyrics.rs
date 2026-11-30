use std::fs;
use std::path::Path;

#[derive(Clone, Debug, Default)]
pub struct Lyrics {
    pub lines: Vec<(f64, String)>,
}

impl Lyrics {
    pub fn load_for_audio(audio: &Path) -> Self {
        let lrc = audio.with_extension("lrc");
        if let Ok(text) = fs::read_to_string(&lrc) {
            return Self::parse(&text);
        }
        Self::default()
    }

    pub fn parse(text: &str) -> Self {
        let mut lines = Vec::new();
        for raw in text.lines() {
            let mut rest = raw.trim();
            let mut times = Vec::new();
            while rest.starts_with('[') {
                let Some(end) = rest.find(']') else { break };
                let tag = &rest[1..end];
                if let Some(stamp) = parse_stamp(tag) {
                    times.push(stamp);
                    rest = rest[end + 1..].trim_start();
                } else {
                    break;
                }
            }
            let content = rest.trim();
            if content.is_empty() || times.is_empty() { continue; }
            for time in times {
                lines.push((time, content.to_string()));
            }
        }
        lines.sort_by(|a, b| a.0.total_cmp(&b.0));
        Self { lines }
    }

    pub fn index_at(&self, position: f64) -> Option<usize> {
        if self.lines.is_empty() { return None; }
        let mut current = 0;
        for (index, (time, _)) in self.lines.iter().enumerate() {
            if *time <= position + 0.05 { current = index; } else { break; }
        }
        Some(current)
    }

    pub fn current(&self, position: f64) -> Option<&str> {
        self.index_at(position).map(|index| self.lines[index].1.as_str())
    }
}

fn parse_stamp(tag: &str) -> Option<f64> {
    let mut parts = tag.split(':');
    let minutes: f64 = parts.next()?.parse().ok()?;
    let seconds: f64 = parts.next()?.parse().ok()?;
    Some(minutes * 60.0 + seconds)
}

#[cfg(test)]
mod tests {
    use super::Lyrics;

    #[test]
    fn parses_multiple_timestamps() {
        let lyrics = Lyrics::parse("[00:01.00][00:03.50]第一句\n[00:05.00]第二句");
        assert_eq!(lyrics.lines.len(), 3);
        assert_eq!(lyrics.current(1.2), Some("第一句"));
        assert_eq!(lyrics.current(3.8), Some("第一句"));
        assert_eq!(lyrics.current(5.1), Some("第二句"));
    }

    #[test]
    fn ignores_metadata_tags() {
        let lyrics = Lyrics::parse("[ar:某人]\n[00:01.00]正文");
        assert_eq!(lyrics.lines.len(), 1);
    }
}
