import { icon, escapeHTML, fmtTime, toast } from './ui.js';
import { Visualizer, VISUALIZER_MODES } from './visualizer.js';

function encodeSong(song) {
  const json = JSON.stringify(song);
  const base64 = btoa(unescape(encodeURIComponent(json)));
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const audio = new Audio();
audio.preload = 'metadata';

export class Player {
  constructor(options = {}) {
    this.options = options;
    this.queue = [];
    this.index = -1;
    this.mode = 'sequential';
    this.volume = 0.8;
    this.lyrics = [];
    this.lyricIndex = -1;
    this.lastReport = 0;
    this.lastLyricKey = '';
    this.lyricRequest = 0;

    this.el = {
      bar: document.getElementById('player-bar'),
      cover: document.querySelector('#pb-cover img'),
      title: document.getElementById('pb-title'),
      artist: document.getElementById('pb-artist'),
      play: document.getElementById('pb-play'),
      prev: document.getElementById('pb-prev'),
      next: document.getElementById('pb-next'),
      mode: document.getElementById('pb-mode'),
      fav: document.getElementById('pb-fav'),
      current: document.getElementById('pb-current'),
      duration: document.getElementById('pb-duration'),
      track: document.getElementById('pb-track'),
      fill: document.getElementById('pb-fill'),
      knob: document.getElementById('pb-knob'),
      volume: document.getElementById('volume'),
      volumeFill: document.getElementById('volume-fill'),
      volumeIcon: document.getElementById('pb-volume-icon'),
      queueBtn: document.getElementById('pb-queue'),
      np: document.getElementById('now-playing'),
      npBg: document.getElementById('np-bg'),
      npCover: document.querySelector('#np-cover img'),
      npTitle: document.getElementById('np-title'),
      npArtist: document.getElementById('np-artist'),
      npAlbum: document.getElementById('np-album'),
      npState: document.getElementById('np-state'),
      npLyrics: document.getElementById('np-lyrics'),
      npFill: document.getElementById('np-fill'),
      npKnob: document.getElementById('np-knob'),
      npCurrent: document.getElementById('np-current'),
      npDuration: document.getElementById('np-duration'),
      npPlay: document.getElementById('np-play'),
      npPrev: document.getElementById('np-prev'),
      npNext: document.getElementById('np-next'),
      npMode: document.getElementById('np-mode'),
      npFav: document.getElementById('np-fav'),
      npClose: document.getElementById('np-close'),
      npTrack: document.getElementById('np-track')
    };

    this.visualizer = new Visualizer(document.getElementById('np-visual'));
    this.bind();
    this.bindEffects();
    this.setVolume(this.volume, false);
    this.render();

    // 跨窗口播放状态同步（桌面小组件 / mini 胶囊共用同一播放器）
    this.channel = null;
    this.lastBroadcast = 0;
    try {
      this.channel = new BroadcastChannel('z-music-playback');
      this.channel.onmessage = (e) => {
        const msg = e.data || {};
        if (msg.type === 'command') {
          if (msg.cmd === 'toggle') this.toggle();
          else if (msg.cmd === 'next') this.next();
          else if (msg.cmd === 'prev') this.prev();
          else if (msg.cmd === 'seek' && Number.isFinite(msg.ratio)) this.seekRatio(msg.ratio);
          else if (msg.cmd === 'favorite') this.options.toggleFavorite?.(this.current, () => this.render());
          else if (msg.cmd === 'queue') this.options.onQueue?.();
        } else if (msg.type === 'hello') {
          this.broadcast(true);
        }
      };
    } catch { /* BroadcastChannel 不可用则跳过 */ }
  }

  // ---------- 数据 ----------

  get current() {
    return this.queue[this.index] || null;
  }

  itemTitle(item) {
    return item?.kind === 'local' ? item.track.title : item?.song?.name || '未在播放';
  }

  itemArtist(item) {
    if (!item) return '';
    if (item.kind === 'local') return item.track.artist || '未知歌手';
    return item.song.artists || '未知歌手';
  }

  itemAlbum(item) {
    if (!item) return '';
    return item.kind === 'local' ? item.track.album || '本地音乐' : item.song.album || '';
  }

  itemCover(item) {
    if (!item) return '';
    return item.kind === 'local' ? item.track.cover || '' : item.song.coverURL || '';
  }

  itemKey(item) {
    if (!item) return '';
    return item.kind === 'local' ? item.track.id : `${item.song.source}-${item.song.id}`;
  }

  srcFor(item) {
    if (!item) return null;
    if (item.kind === 'local') return '/media?path=' + encodeURIComponent(item.track.path);
    // 在线歌曲（搜索结果 / 平台歌单 / 榜单）统一走服务端解析 + 代理，
    // 官方地址与自定义音源都在服务端完成，顺便解决 Referer 与跨域。
    const options = this.options.getStreamOptions?.() || {};
    const params = new URLSearchParams();
    params.set('song', encodeSong(item.song));
    if (options.quality) params.set('quality', options.quality);
    if (options.layer && options.layer !== 'auto') params.set('layer', options.layer);
    return '/api/stream?' + params.toString();
  }

  // ---------- 播放控制 ----------

  async playQueue(items, index = 0, startPosition = 0) {
    if (!items.length) return;
    this.queue = items;
    this.failures = 0;
    this.pendingSeek = Number(startPosition) || 0;
    this.index = Math.max(0, Math.min(index, items.length - 1));
    await this.load(true);
  }

  /** 在线歌曲缺封面/时长时，用平台详情接口补一次（酷狗列表接口不返回封面） */
  async refineOnlineMeta(item) {
    if (!item || item.kind !== 'online') return;
    if (item.song.coverURL && item.song.duration) return;
    const source = item.song.source;
    if (!['kugou', 'kuwo', 'netease', 'bodian'].includes(source)) return;
    try {
      const detail = await fetch(`/api/online-detail?source=${encodeURIComponent(source)}&id=${encodeURIComponent(item.song.id)}`).then((r) => r.json());
      if (!detail?.ok) return;
      if (detail.coverURL) item.song.coverURL = detail.coverURL;
      if (detail.duration && !item.song.duration) item.song.duration = detail.duration;
      this.render();
    } catch {
      // 补不到就保持占位
    }
  }

  async load(autoplay = true) {
    const item = this.current;
    if (!item) return;
    const src = this.srcFor(item);
    this.lyrics = [];
    this.lyricIndex = -1;
    this.lastLyricKey = '';
    this.el.npLyrics.innerHTML = '<div class="np-empty">正在加载歌词…</div>';
    if (!src) {
      this.failures = (this.failures || 0) + 1;
      if (this.failures >= Math.max(2, this.queue.length)) {
        this.failures = 0;
        toast('队列里没有桌面端可播放的歌曲');
        this.render();
        return;
      }
      toast('该音源暂不支持桌面端播放，已跳过');
      this.next(true);
      return;
    }
    this.failures = 0;
    audio.src = src;
    audio.volume = this.volume;
    if (autoplay) {
      // 不等待 play() 的 Promise：部分环境（无音频设备、自动播放受限）会一直不 settle，
      // 等待会把整个切换流程卡住。失败时由 error 事件接管。
      audio.play().catch(() => {
        toast('播放失败，可能是 VIP 歌曲或网络受限');
      });
    }
    this.render();
    this.loadLyrics(item);
    this.report(true);
    this.updateMediaSession();
  }

  /** 用当前曲目和进度重新解析播放地址（切换音质/音源后立即生效） */
  reload() {
    if (!this.current) return;
    const position = audio.currentTime || 0;
    const wasPlaying = !audio.paused;
    this.pendingSeek = position;
    this.load(wasPlaying);
  }

  async toggle() {
    if (!this.current) {
      if (this.queue.length) await this.load(true);
      return;
    }
    if (audio.paused) {
      try { await audio.play(); } catch { toast('无法播放当前歌曲'); }
    } else {
      audio.pause();
    }
  }

  next(auto = false) {
    if (!this.queue.length) return;
    if (this.mode === 'repeatOne' && auto) {
      audio.currentTime = 0;
      audio.play().catch(() => {});
      return;
    }
    if (this.mode === 'shuffle') {
      this.index = Math.floor(Math.random() * this.queue.length);
    } else {
      this.index = (this.index + 1) % this.queue.length;
    }
    this.load(true);
  }

  prev() {
    if (!this.queue.length) return;
    if (audio.currentTime > 3) {
      audio.currentTime = 0;
      return;
    }
    this.index = (this.index - 1 + this.queue.length) % this.queue.length;
    this.load(true);
  }

  playAt(index) {
    if (index < 0 || index >= this.queue.length) return;
    this.index = index;
    this.load(true);
  }

  seekRatio(ratio) {
    if (!Number.isFinite(audio.duration) || audio.duration <= 0) return;
    audio.currentTime = Math.max(0, Math.min(1, ratio)) * audio.duration;
    this.renderProgress();
    this.report(true);
  }

  setVolume(value, persist = true) {
    this.volume = Math.max(0, Math.min(1, value));
    audio.volume = this.volume;
    this.el.volumeFill.style.width = `${this.volume * 100}%`;
    this.el.volumeIcon.innerHTML = icon(this.volume === 0 ? 'volume' : 'volume');
    if (persist && this.options.onVolume) this.options.onVolume(this.volume);
    this.renderProgress();
  }

  cycleMode() {
    const order = ['sequential', 'repeatOne', 'shuffle'];
    this.mode = order[(order.indexOf(this.mode) + 1) % order.length];
    this.renderMode();
    toast({ sequential: '列表循环', repeatOne: '单曲循环', shuffle: '随机播放' }[this.mode]);
    if (this.options.onMode) this.options.onMode(this.mode);
  }

  setMode(mode) {
    this.mode = ['sequential', 'repeatOne', 'shuffle'].includes(mode) ? mode : 'sequential';
    this.renderMode();
  }

  // ---------- 渲染 ----------

  broadcast(force = false) {
    if (!this.channel) return;
    const now = performance.now();
    if (!force && now - this.lastBroadcast < 200) return;
    this.lastBroadcast = now;
    const item = this.current;
    const line = this.lyricIndex >= 0 ? this.lyrics[this.lyricIndex] : null;
    const at = (offset) => {
      const index = this.lyricIndex + offset;
      return index >= 0 && index < this.lyrics.length ? (this.lyrics[index]?.text || '') : '';
    };
    this.channel.postMessage({
      type: 'state',
      title: item ? this.itemTitle(item) : '',
      artist: item ? this.itemArtist(item) : '',
      cover: item ? this.itemCover(item) : '',
      playing: !audio.paused && !!item,
      current: audio.currentTime || 0,
      duration: Number.isFinite(audio.duration) ? audio.duration : 0,
      lyric: line?.text || '',
      lyricLines: [at(-1), at(0), at(1)],
      liked: item ? Boolean(this.options.isFavorite?.(item)) : false
    });
  }

  render() {
    const item = this.current;
    const title = item ? this.itemTitle(item) : '未在播放';
    const artist = item ? this.itemArtist(item) : '选择一首歌开始';
    const cover = item ? this.itemCover(item) : '';

    this.el.title.textContent = title;
    this.el.artist.textContent = artist;
    if (cover) this.el.cover.src = cover;
    else this.el.cover.removeAttribute('src');

    this.el.npTitle.textContent = title;
    this.el.npArtist.textContent = artist;
    this.el.npAlbum.textContent = item ? this.itemAlbum(item) : 'Z music';
    if (cover) {
      this.el.npCover.src = cover;
      this.el.npBg.style.backgroundImage = `url("${cover}")`;
    } else {
      this.el.npCover.removeAttribute('src');
      this.el.npBg.style.backgroundImage = 'none';
    }

    const playing = !audio.paused && !!this.current;
    this.el.play.innerHTML = icon(playing ? 'pause' : 'play');
    this.el.npPlay.innerHTML = icon(playing ? 'pause' : 'play');
    this.el.npState.textContent = playing ? '正在播放' : (this.current ? '已暂停' : '未在播放');
    // 迷你胶囊：播放时封面旋转
    this.el.cover.parentElement.classList.toggle('spinning', playing);

    const liked = item ? Boolean(this.options.isFavorite?.(item)) : false;
    this.el.fav.innerHTML = icon('heart');
    this.el.fav.classList.toggle('liked', liked);
    this.el.npFav.innerHTML = icon('heart');
    this.el.npFav.classList.toggle('active', liked);
    this.el.npFav.style.color = liked ? '#e8a33d' : '';

    this.renderMode();
    this.renderProgress();
    this.renderBarLyric();
    this.broadcast(true);
  }

  /** 播放条 / 胶囊上的迷你歌词（当前行） */
  renderBarLyric() {
    const node = document.getElementById('pb-lyric');
    if (!node) return;
    const line = this.lyricIndex >= 0 ? this.lyrics[this.lyricIndex] : null;
    const text = line?.text || '';
    if (text === node.textContent) return;
    node.textContent = text;
    node.classList.toggle('empty', !text);
  }

  renderMode() {
    const name = this.mode === 'repeatOne' ? 'repeatOne' : this.mode === 'shuffle' ? 'shuffle' : 'repeat';
    this.el.mode.innerHTML = icon(name);
    this.el.npMode.innerHTML = icon(name);
    this.el.mode.classList.toggle('active', this.mode !== 'sequential');
    this.el.npMode.classList.toggle('active', this.mode !== 'sequential');
  }

  renderProgress() {
    const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
    const current = audio.currentTime || 0;
    const ratio = duration ? current / duration : 0;
    this.el.fill.style.width = `${ratio * 100}%`;
    this.el.knob.style.left = `${ratio * 100}%`;
    this.el.npFill.style.width = `${ratio * 100}%`;
    this.el.npKnob.style.left = `${ratio * 100}%`;
    this.el.current.textContent = fmtTime(current);
    this.el.duration.textContent = fmtTime(duration);
    this.el.npCurrent.textContent = fmtTime(current);
    this.el.npDuration.textContent = fmtTime(duration);
    this.renderLyrics(current);
    this.broadcast();
  }

  renderLyrics(current) {
    if (!this.lyrics.length) return;
    let index = -1;
    for (let i = 0; i < this.lyrics.length; i += 1) {
      if (this.lyrics[i].time <= current + 0.12) index = i;
      else break;
    }
    if (index === this.lyricIndex) return;
    this.lyricIndex = index;
    const start = Math.max(0, index - 2);
    const window_ = this.lyrics.slice(start, start + 5);
    this.el.npLyrics.innerHTML = window_.map((line, offset) => {
      const distance = Math.abs(start + offset - index);
      const cls = start + offset === index ? 'current' : distance === 1 ? 'near' : '';
      const translation = line.translation ? `<span class="trans">${escapeHTML(line.translation)}</span>` : '';
      return `<div class="np-line ${cls}">${escapeHTML(line.text)}${translation}</div>`;
    }).join('');
    this.renderBarLyric();
    this.broadcast();
  }

  async loadLyrics(item) {
    const key = this.itemKey(item);
    const request = ++this.lyricRequest;
    this.el.npLyrics.innerHTML = '<div class="np-empty">正在加载歌词…</div>';
    try {
      let url;
      if (item.kind === 'local') {
        url = '/api/lyrics?trackId=' + encodeURIComponent(item.track.id);
      } else if (item.kind === 'online' || item.song) {
        // 所有平台都走在线歌词接口（酷狗/波点/网易云/酷我均已在服务端实现 lyric）
        const source = item.song.source || 'kugou';
        url = '/api/online-lyric?source=' + encodeURIComponent(source)
          + '&id=' + encodeURIComponent(item.song.id)
          + '&name=' + encodeURIComponent(item.song.name || '')
          + '&artists=' + encodeURIComponent(item.song.artists || '')
          + '&duration=' + encodeURIComponent(item.song.duration || '');
      } else {
        this.lyrics = [];
        this.el.npLyrics.innerHTML = '<div class="np-empty">暂无歌词</div>';
        return;
      }
      const response = await fetch(url);
      const data = await response.json();
      if (request !== this.lyricRequest) return;
      this.lyrics = Array.isArray(data.lines) ? data.lines : [];
      this.lyricIndex = -1;
      if (!this.lyrics.length) {
        this.el.npLyrics.innerHTML = '<div class="np-empty">暂无歌词</div>';
      } else {
        this.renderLyrics(audio.currentTime || 0);
      }
    } catch {
      if (request === this.lyricRequest) {
        this.lyrics = [];
        this.el.npLyrics.innerHTML = '<div class="np-empty">暂无歌词</div>';
      }
    }
  }

  // ---------- 上报 ----------

  report(force = false) {
    const now = Date.now();
    if (!force && now - this.lastReport < 15000) return;
    this.lastReport = now;
    const item = this.current;
    if (!item) return;
    const payload = {
      kind: item.kind === 'local' ? 'local' : 'remote',
      position: audio.currentTime || 0,
      duration: Number.isFinite(audio.duration) ? audio.duration : 0,
      isPlaying: !audio.paused,
      playMode: this.mode
    };
    if (item.kind === 'local') payload.track = item.track;
    else payload.song = item.song;
    fetch('/api/playback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).catch(() => {});
  }

  updateMediaSession() {
    if (!('mediaSession' in navigator) || !this.current) return;
    const item = this.current;
    const artwork = this.itemCover(item);
    navigator.mediaSession.metadata = new MediaMetadata({
      title: this.itemTitle(item),
      artist: this.itemArtist(item),
      album: this.itemAlbum(item),
      artwork: artwork ? [{ src: artwork, sizes: '512x512', type: 'image/jpeg' }] : []
    });
    navigator.mediaSession.setActionHandler('play', () => this.toggle());
    navigator.mediaSession.setActionHandler('pause', () => this.toggle());
    navigator.mediaSession.setActionHandler('nexttrack', () => this.next());
    navigator.mediaSession.setActionHandler('previoustrack', () => this.prev());
  }

  // ---------- 事件 ----------

  /** 播放特效：模式与强度来自设置，切换即时生效并回写 */
  bindEffects() {
    const bar = document.getElementById('np-effects');
    if (!bar) return;
    const trigger = document.getElementById('np-fx-trigger');
    const fxBar = bar.closest('.np-fxbar');
    trigger?.addEventListener('click', (event) => {
      event.stopPropagation();
      fxBar?.classList.toggle('open');
    });
    document.addEventListener('click', (event) => {
      if (fxBar && !fxBar.contains(event.target)) fxBar.classList.remove('open');
    });
    bar.addEventListener('click', (event) => {
      const target = event.target.closest('[data-fx]');
      if (!target) return;
      const mode = target.dataset.fx;
      this.setEffects({ mode: mode === 'off' ? this.effectMode : mode, enabled: mode !== 'off' });
      fxBar?.classList.remove('open');
    });
    this.refreshEffectChips();
  }

  setEffects(patch) {
    if (patch.mode) this.effectMode = patch.mode;
    if (typeof patch.enabled === 'boolean') this.effectEnabled = patch.enabled;
    this.visualizer.setMode(this.effectMode);
    this.visualizer.setEnabled(this.effectEnabled);
    this.visualizer.setIntensity(this.effectIntensity ?? 0.62);
    this.refreshEffectChips();
    this.options.onEffectsChange?.({
      enabled: this.effectEnabled,
      mode: this.effectMode,
      intensity: this.effectIntensity ?? 0.62
    });
  }

  applyEffects(effects = {}) {
    this.effectMode = VISUALIZER_MODES.some((item) => item.id === effects.mode) ? effects.mode : 'aurora';
    this.effectEnabled = effects.enabled !== false;
    this.effectIntensity = Number(effects.intensity) || 0.62;
    this.visualizer.setMode(this.effectMode);
    this.visualizer.setIntensity(this.effectIntensity);
    this.visualizer.setEnabled(this.effectEnabled);
    this.refreshEffectChips();
  }

  refreshEffectChips() {
    const bar = document.getElementById('np-effects');
    if (!bar) return;
    const active = this.effectEnabled === false ? 'off' : this.effectMode;
    for (const chip of bar.querySelectorAll('[data-fx]')) {
      chip.classList.toggle('active', chip.dataset.fx === active);
    }
    const label = document.getElementById('np-fx-name');
    if (label) {
      const chip = bar.querySelector(`[data-fx="${active}"]`);
      label.textContent = active === 'off' ? '关闭' : (chip?.textContent || '特效');
    }
  }

  bind() {
    this.el.play.addEventListener('click', () => this.toggle());
    this.el.npPlay.addEventListener('click', () => this.toggle());
    this.el.prev.addEventListener('click', () => this.prev());
    this.el.npPrev.addEventListener('click', () => this.prev());
    this.el.next.addEventListener('click', () => this.next());
    this.el.npNext.addEventListener('click', () => this.next());
    this.el.mode.addEventListener('click', () => this.cycleMode());
    this.el.npMode.addEventListener('click', () => this.cycleMode());
    this.el.fav.addEventListener('click', () => this.options.toggleFavorite?.(this.current, () => this.render()));
    this.el.npFav.addEventListener('click', () => this.options.toggleFavorite?.(this.current, () => this.render()));
    this.el.queueBtn.addEventListener('click', () => this.options.onQueue?.(this.queue, this.index));
    document.getElementById('np-queue').addEventListener('click', () => this.options.onQueue?.(this.queue, this.index));

    document.getElementById('pb-cover').addEventListener('click', () => this.openNowPlaying());
    document.getElementById('np-close').addEventListener('click', () => {
      this.el.np.classList.remove('open');
      document.body.classList.remove('np-open');
    });

    this.bindSeek(this.el.track, this.el);
    this.bindSeek(this.el.npTrack, {});
    this.el.volume.addEventListener('click', (event) => {
      const rect = this.el.volume.getBoundingClientRect();
      this.setVolume((event.clientX - rect.left) / rect.width);
    });
    this.el.volumeIcon.addEventListener('click', () => this.setVolume(this.volume === 0 ? 0.8 : 0));

    audio.addEventListener('play', () => {
      this.visualizer.connect(audio);
      this.visualizer.setPlaying(true);
      this.render();
      this.refineOnlineMeta(this.current);
      this.report(true);
    });
    audio.addEventListener('pause', () => {
      this.visualizer.setPlaying(false);
      this.render();
      this.report(true);
    });
    audio.addEventListener('timeupdate', () => { this.renderProgress(); this.report(); });
    audio.addEventListener('loadedmetadata', () => {
      if (this.pendingSeek > 0 && Number.isFinite(audio.duration)) {
        audio.currentTime = Math.min(this.pendingSeek, Math.max(0, audio.duration - 1));
        this.pendingSeek = 0;
      }
      this.renderProgress();
      const item = this.current;
      if (item?.kind === 'local' && Number.isFinite(audio.duration) && audio.duration > 0) {
        fetch('/api/tracks/' + encodeURIComponent(item.track.id) + '/duration', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ duration: audio.duration })
        }).catch(() => {});
      }
    });
    audio.addEventListener('ended', () => this.next(true));
    audio.addEventListener('error', () => {
      if (!this.current) return;
      this.failures = (this.failures || 0) + 1;
      if (this.failures >= Math.max(2, this.queue.length)) {
        this.failures = 0;
        toast('队列里的歌曲都无法在桌面端播放');
        return;
      }
      toast('这首歌无法播放（可能是 VIP 或无版权）');
      setTimeout(() => this.next(true), 600);
    });
  }

  bindSeek(node, refs) {
    let dragging = false;
    const ratioFor = (event) => {
      const rect = node.getBoundingClientRect();
      return Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    };
    node.addEventListener('pointerdown', (event) => {
      dragging = true;
      node.setPointerCapture(event.pointerId);
      this.seekRatio(ratioFor(event));
    });
    node.addEventListener('pointermove', (event) => {
      if (!dragging) return;
      const ratio = ratioFor(event);
      const fill = node.querySelector('.fill');
      const knob = node.querySelector('.knob');
      if (fill) fill.style.width = `${ratio * 100}%`;
      if (knob) knob.style.left = `${ratio * 100}%`;
    });
    node.addEventListener('pointerup', (event) => {
      if (!dragging) return;
      dragging = false;
      this.seekRatio(ratioFor(event));
    });
  }

  /** 调试/无头验证用：直接按秒定位歌词（音频元数据不可用时也能看到高亮） */
  debugAt(seconds) {
    const value = Number(seconds) || 0;
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      audio.currentTime = Math.min(value, Math.max(0, audio.duration - 1));
    }
    this.lyricIndex = -1;
    this.renderLyrics(value);
  }

  openNowPlaying() {
    if (!this.current) return;
    this.el.np.classList.add('open');
    document.body.classList.add('np-open');
    this.render();
    setTimeout(() => {
      this.visualizer.resize();
      this.visualizer.connect(audio);
      this.visualizer.setPlaying(!audio.paused);
    }, 60);
  }
}
