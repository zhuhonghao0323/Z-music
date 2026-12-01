use crate::model::{PlayMode, Track};
use anyhow::{Context, Result};
use rand::Rng;
use rodio::{Decoder, OutputStream, OutputStreamHandle, Sink};
use std::fs::File;
use std::io::BufReader;
use std::path::Path;
use std::time::{Duration, Instant};

pub struct Player {
    _stream: Option<OutputStream>,
    handle: Option<OutputStreamHandle>,
    sink: Option<Sink>,
    pub queue: Vec<Track>,
    pub index: usize,
    pub playing: bool,
    pub volume: f32,
    pub mode: PlayMode,
    started: bool,
    /// 音量是否由系统音频会话承载（岛仔改的就是它）。
    session_volume: bool,
    last_volume_sync: Option<Instant>,
}

impl Default for Player {
    fn default() -> Self {
        Self::new()
    }
}

impl Player {
    pub fn new() -> Self {
        let (stream, handle) = OutputStream::try_default().ok().unzip();
        Self {
            _stream: stream, handle, sink: None, queue: Vec::new(), index: 0,
            playing: false, volume: 0.8, mode: PlayMode::Sequential, started: false,
            session_volume: false, last_volume_sync: None,
        }
    }

    pub fn current(&self) -> Option<&Track> {
        self.queue.get(self.index)
    }

    pub fn position(&self) -> f64 {
        self.sink.as_ref().map(|sink| sink.get_pos().as_secs_f64()).unwrap_or(0.0)
    }

    pub fn duration(&self) -> f64 {
        self.current().map(|track| track.duration).unwrap_or(0.0)
    }

    /// 音量以系统音频会话为准：岛仔的音量按钮改的正是这条会话，
    /// 所以播放器自身保持 1.0，避免「会话音量 × 播放器音量」被乘两次。
    pub fn set_volume(&mut self, volume: f32) {
        self.volume = volume.clamp(0.0, 1.0);
        self.session_volume = crate::session_volume::set((self.volume * 100.0).round() as u32);
        self.apply_gain();
    }

    fn sink_gain(&self) -> f32 {
        if self.session_volume { 1.0 } else { self.volume }
    }

    fn apply_gain(&mut self) {
        let gain = self.sink_gain();
        if let Some(sink) = &self.sink { sink.set_volume(gain); }
    }

    /// 定期读会话音量，把岛仔那边拖动的结果同步回大面板滑块。
    pub fn sync_external_volume(&mut self) {
        let now = Instant::now();
        if self.last_volume_sync.is_some_and(|at| now.duration_since(at) < Duration::from_millis(400)) {
            return;
        }
        self.last_volume_sync = Some(now);

        let Some((percent, _muted)) = crate::session_volume::get() else {
            // 还没有音频会话（尚未播放过）：退回用播放器自身音量。
            if self.session_volume {
                self.session_volume = false;
                self.apply_gain();
            }
            return;
        };
        if !self.session_volume {
            // 会话刚出现：把当前音量写进去，改用会话作为唯一来源。
            self.session_volume = crate::session_volume::set((self.volume * 100.0).round() as u32);
            self.apply_gain();
            return;
        }
        let value = percent.min(100) as f32 / 100.0;
        if (value - self.volume).abs() > 0.011 {
            self.volume = value;
        }
    }

    pub fn play_queue(&mut self, queue: Vec<Track>, index: usize) {
        self.queue = queue;
        self.index = index.min(self.queue.len().saturating_sub(1));
        let _ = self.restart();
    }

    pub fn toggle(&mut self) {
        let Some(sink) = &self.sink else {
            if !self.queue.is_empty() { let _ = self.restart(); }
            return;
        };
        if self.playing {
            sink.pause();
            self.playing = false;
        } else {
            sink.play();
            self.playing = true;
        }
    }

    pub fn next(&mut self) {
        if self.queue.is_empty() { return; }
        self.index = self.next_index(true);
        let _ = self.restart();
    }

    pub fn prev(&mut self) {
        if self.queue.is_empty() { return; }
        self.index = if self.index == 0 { self.queue.len() - 1 } else { self.index - 1 };
        let _ = self.restart();
    }

    pub fn seek_ratio(&mut self, ratio: f32) {
        let duration = self.duration();
        if duration <= 0.0 { return; }
        let target = Duration::from_secs_f64((duration * ratio.clamp(0.0, 1.0) as f64).max(0.0));
        if let Some(sink) = &self.sink { let _ = sink.try_seek(target); }
    }

    /// 按绝对秒数跳转（岛仔进度条回传的就是绝对秒）。
    pub fn seek_to(&mut self, seconds: f64) {
        if !seconds.is_finite() || seconds < 0.0 { return; }
        let duration = self.duration();
        let target = if duration > 0.0 { seconds.min(duration) } else { seconds };
        if let Some(sink) = &self.sink {
            let _ = sink.try_seek(Duration::from_secs_f64(target));
        }
    }

    /// 按「应该播放 / 应该暂停」对齐状态，供系统媒体会话的 Play / Pause 按钮使用。
    pub fn set_playing(&mut self, playing: bool) {
        if self.playing != playing { self.toggle(); }
    }

    pub fn tick(&mut self) {
        if !self.playing || !self.started { return; }
        if self.sink.as_ref().is_some_and(|sink| sink.empty()) {
            if self.mode == PlayMode::RepeatOne {
                let _ = self.restart();
            } else {
                self.next();
            }
        }
    }

    fn restart(&mut self) -> Result<()> {
        let Some(track) = self.queue.get(self.index).cloned() else { return Ok(()); };
        let Some(handle) = &self.handle else { return Ok(()); };
        let file = File::open(Path::new(&track.path)).with_context(|| format!("打开音频失败：{}", track.path))?;
        let source = Decoder::new(BufReader::new(file)).context("解码音频失败")?;
        let sink = Sink::try_new(handle).context("创建播放器失败")?;
        sink.set_volume(self.sink_gain());
        sink.append(source);
        sink.play();
        self.sink = Some(sink);
        self.playing = true;
        self.started = true;
        Ok(())
    }

    fn next_index(&self, auto: bool) -> usize {
        match self.mode {
            PlayMode::RepeatOne if !auto => (self.index + 1) % self.queue.len(),
            PlayMode::Shuffle => {
                if self.queue.len() <= 1 { 0 } else {
                    let mut rng = rand::thread_rng();
                    let mut next = rng.gen_range(0..self.queue.len());
                    if next == self.index { next = (next + 1) % self.queue.len(); }
                    next
                }
            }
            _ => (self.index + 1) % self.queue.len(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::PlayMode;

    fn sample_queue() -> Vec<Track> {
        (0..3).map(|index| Track {
            id: format!("{index}"), path: String::new(), title: format!("t{index}"),
            artist: String::new(), album: String::new(), duration: 10.0, added_at: 0,
        }).collect()
    }

    #[test]
    fn sequential_wraps_around() {
        let mut player = Player::new();
        player.queue = sample_queue();
        player.index = 2;
        player.mode = PlayMode::Sequential;
        assert_eq!(player.next_index(true), 0);
    }

    #[test]
    fn repeat_one_auto_restarts_same_track() {
        let mut player = Player::new();
        player.queue = sample_queue();
        player.index = 1;
        player.mode = PlayMode::RepeatOne;
        assert_eq!(player.next_index(true), 2);
    }

    #[test]
    fn shuffle_never_returns_same_index() {
        let mut player = Player::new();
        player.queue = sample_queue();
        for index in 0..3 {
            player.index = index;
            player.mode = PlayMode::Shuffle;
            assert_ne!(player.next_index(true), index);
        }
    }
}
