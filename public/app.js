import { Player } from './player.js';
import { icon, hydrateIcons, escapeHTML, fmtTime, toast, platformLogo } from './ui.js';
import { initGlass, applyGlass, refreshGlass } from './glass.js';

// 首屏先用本地缓存套用主题/渐变，等接口数据回来再校正，避免浅色用户先看到深色闪一下
try {
  document.body.classList.toggle('light', localStorage.getItem('z-theme') === 'light');
  document.body.classList.toggle('gradient', localStorage.getItem('z-gradient') === '1');
} catch { /* 隐私模式下 localStorage 不可用时忽略 */ }

const state = {
  library: { tracks: [], playlists: [], favorites: [], folders: [], remotePlaylists: [], remotePlayback: null, lastSyncAt: 0 },
  settings: { sync: { baseURL: '', username: '', directory: '/BeansMusic', auto: true, hasPassword: false }, playMode: 'sequential', lastVolume: 0.8 },
  sync: {},
  view: 'home',
  playlistId: null,
  remoteId: null,
  query: '',
  favoritesOnly: false,
  libTab: 'fav-songs',
  online: { provider: 'aggregate', name: '聚合', daily: [], toplists: [], playlists: [] },
  homeCache: {}, // provider -> 首页数据，切换平台时先秒显缓存再后台刷新
  playlistCache: {}, // provider:cat -> 歌单数据
  playlistCatsCache: {}, // provider -> 分类列表
  collection: null,
  sources: [],
  searchProvider: 'all',
  searchGroups: [],
  providerStatus: null,
  earn: null,
  kgEarn: null,
  hotPlaylists: [],
  playlistCats: [],
  playlistCat: '全部',
  playlistProvider: 'aggregate',
  onlinePlaylists: [],
  hotSearch: []
};

let player = null;

const PROVIDER_NAMES = {
  aggregate: '聚合', kugou: '酷狗', netease: '网易云', kuwo: '酷我', bodian: '波点'
};

/** 平台分类：聚合打头，其后为真实平台；note 展示在图标下方 */
function platformTabs(kind = 'home') {
  const list = [
    { id: 'aggregate', name: '聚合', note: '全部平台' },
    { id: 'kugou', name: '酷狗', note: '概念版曲库' },
    { id: 'netease', name: '网易云', note: '推荐 · 榜单' },
    { id: 'kuwo', name: '酷我', note: '320k 直链' },
    { id: 'bodian', name: '波点', note: state.providerStatus?.bodian?.connected ? '已连接' : '未连接' }
  ];
  const active = kind === 'playlists' ? (state.playlistProvider || 'netease') : state.online.provider;
  const action = kind === 'playlists' ? 'pick-playlist-provider' : 'pick-provider';
  return `<div class="platform-tabs" data-kind="${kind}">
    ${list.map((item) => `
      <button class="platform-tab ${active === item.id ? 'active' : ''}" data-action="${action}" data-provider="${item.id}" title="${item.name}" data-glass>
        ${platformLogo(item.id, 'lg')}
        <span class="pt-meta"><b>${item.name}</b><span>${item.note}</span></span>
      </button>`).join('')}
  </div>`;
}

// ---------- 工具 ----------

async function api(path, options = {}) {
  const init = { ...options };
  if (init.body && typeof init.body !== 'string') {
    init.body = JSON.stringify(init.body);
    init.headers = { 'Content-Type': 'application/json', ...(init.headers || {}) };
  }
  const response = await fetch(path, init);
  const text = await response.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { message: text }; }
  if (!response.ok) throw new Error(data.message || `HTTP ${response.status}`);
  return data;
}

function isFavorite(item) {
  if (!item) return false;
  if (item.kind === 'local') return state.library.favorites.includes(item.track.id);
  const song = item.song;
  if (!song) return false;
  return (state.library.remoteFavorites || [])
    .some((one) => `${one.source}-${one.id}` === `${song.source}-${song.id}`);
}

async function toggleFavorite(item, refresh) {
  if (!item) return;
  try {
    if (item.kind === 'local') {
      const data = await api('/api/favorites', { method: 'POST', body: { trackId: item.track.id } });
      state.library.favorites = data.favorites || [];
      refresh?.();
      renderView();
      renderPlaylists();
      return;
    }
    // 在线歌曲：把整条信息存进收藏，离线也能看到
    const song = item.song;
    if (!song?.source || !song?.id) return;
    const data = await api('/api/favorites', { method: 'POST', body: { song } });
    state.library.remoteFavorites = data.remoteFavorites || [];
    refresh?.();
    renderView();
    toast(isFavorite(item) ? '已收藏到音乐库' : '已取消收藏');
  } catch (error) {
    toast(error.message);
  }
}

function trackById(id) {
  return state.library.tracks.find((track) => track.id === id);
}

function localItems(tracks) {
  return tracks.map((track) => ({ kind: 'local', track }));
}

function remoteItems(songs) {
  return songs.map((song) => ({ kind: 'remote', song }));
}

function playLocalList(tracks, index) {
  if (!tracks.length) return;
  player.playQueue(localItems(tracks), index);
}

function greeting() {
  const hour = new Date().getHours();
  if (hour < 6) return '凌晨好';
  if (hour < 11) return '早上好';
  if (hour < 14) return '中午好';
  if (hour < 18) return '下午好';
  return '晚上好';
}

function encodeSong(song) {
  const json = JSON.stringify(song);
  const base64 = btoa(unescape(encodeURIComponent(json)));
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function onlineItems(songs) {
  return songs.map((song) => ({ kind: 'online', song }));
}

async function loadProviderStatus() {
  try {
    state.providerStatus = await api('/api/providers/status');
    if (state.view === 'settings') scheduleViewRefresh();
  } catch {
    state.providerStatus = null;
  }
}

async function loadHotPlaylists() {
  try {
    const data = await api('/api/home?provider=netease');
    state.hotPlaylists = (data.playlists || []).slice(0, 12);
    if (state.view === 'home' && !state.collection) scheduleViewRefresh();
  } catch {
    // 忽略
  }
}

async function loadOnlineHome(refresh = false) {
  const provider = state.online.provider;
  try {
    const data = await api('/api/home?provider=' + encodeURIComponent(provider) + (refresh ? '&refresh=1' : ''));
    state.homeCache[provider] = data;
    // 用户可能已经切到别的平台，别用旧数据覆盖当前视图
    if (state.online.provider !== provider) return;
    state.online = { ...state.online, ...data };
    if (state.view === 'home' && !state.collection) scheduleViewRefresh();
  } catch {
    // 平台接口不可用时保持本地视图
  }
}

/** 切换平台：先渲染命中缓存的旧数据（零等待），再后台刷新 */
function switchHomeProvider(provider) {
  state.online.provider = provider;
  state.online.name = PROVIDER_NAMES[provider] || '聚合';
  state.online.daily = [];
  state.online.toplists = [];
  state.online.playlists = [];
  const cachedData = state.homeCache[provider];
  if (cachedData) state.online = { ...state.online, ...cachedData };
  state.collection = null;
  renderView();
  loadOnlineHome();
}

async function loadPlaylistCats() {
  const provider = state.playlistProvider || 'netease';
  try {
    const data = await api(`/api/playlist-categories?provider=${encodeURIComponent(provider)}`);
    state.playlistCats = data.categories || [];
    if (!state.playlistCats.length) state.playlistCats = [{ id: '全部', name: '全部', hot: true }];
    state.playlistCatsCache[provider] = state.playlistCats;
  } catch {
    state.playlistCats = [{ id: '全部', name: '全部', hot: true }];
  }
}

async function loadOnlinePlaylists() {
  const provider = state.playlistProvider || 'netease';
  const cat = state.playlistCat;
  const key = `${provider}:${cat}`;
  try {
    const data = await api(`/api/online-playlists?provider=${encodeURIComponent(provider)}&cat=${encodeURIComponent(cat)}`);
    state.playlistCache[key] = (data.playlists || []).map((item) => ({ ...item, source: item.source || provider }));
    if (state.playlistProvider !== provider || state.playlistCat !== cat) return;
    state.onlinePlaylists = state.playlistCache[key];
    if (state.view === 'playlists') scheduleViewRefresh();
  } catch {
    state.onlinePlaylists = [];
  }
}

async function loadHotSearch() {
  try {
    const data = await api('/api/hot-search?provider=kugou');
    state.hotSearch = data.hots || [];
    if (state.view === 'search' && !state.query.trim()) scheduleViewRefresh();
  } catch {
    state.hotSearch = [];
  }
}

async function loadSources() {
  try {
    const data = await api('/api/sources');
    state.sources = data.sources || [];
    if (state.view === 'settings') scheduleViewRefresh();
  } catch {
    state.sources = [];
  }
}

/**
 * 有封面就用图；没有则按名字生成一块渐变色块 + 音符，
 * 比留空白好看，也不会像「猜封面」那样给错图。
 */
const COVER_FALLBACK = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='200'%3E%3Cdefs%3E%3ClinearGradient id='g' x1='0' y1='0' x2='1' y2='1'%3E%3Cstop offset='0' stop-color='%23241e16'/%3E%3Cstop offset='1' stop-color='%2317110e'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect width='200' height='200' fill='url(%23g)'/%3E%3C/svg%3E";

function coverNode(src, seed = '', glyph = '♪') {
  if (src) {
    return `<img src="${escapeHTML(src)}" alt="" loading="lazy" onerror="this.onerror=null;this.src='${COVER_FALLBACK}'" />`;
  }
  const text = String(seed || '');
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) % 360;
  const hue = Math.abs(hash);
  return `<span class="cover-ph" style="background:linear-gradient(135deg, hsl(${hue} 38% 26%), hsl(${(hue + 46) % 360} 32% 14%))">${glyph}</span>`;
}

// ---------- 初始化 ----------

/** 桌面小组件：独立窗口，通过 BroadcastChannel 与主窗口同步播放状态 */
/** 秒 → m:ss */
function widgetTime(value) {
  const total = Math.max(0, Math.floor(Number(value) || 0));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

async function bootWidget() {
  document.body.classList.add('widget-mode');
  hydrateIcons();
  initGlass();
  const channel = new BroadcastChannel('z-music-playback');
  const cover = document.querySelector('#w-cover img');
  const title = document.getElementById('w-title');
  const artist = document.getElementById('w-artist');
  const fill = document.getElementById('w-fill');
  const play = document.getElementById('w-play');
  const currentEl = document.getElementById('w-current');
  const durationEl = document.getElementById('w-duration');
  const lyricLines = [...document.querySelectorAll('#w-lyrics .w-line')];
  const favBtn = document.getElementById('w-fav');
  let liked = false;

  const widgetEl = document.getElementById('widget');
  let lastCover = '';

  /** Atrium §5.2：按封面平均亮度自动切换墨色，亮玻璃用深色字 */
  function sampleInk(url) {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 16;
        canvas.height = 16;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, 16, 16);
        const px = ctx.getImageData(0, 0, 16, 16).data;
        let sum = 0;
        for (let i = 0; i < px.length; i += 4) {
          sum += 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
        }
        const luma = sum / (px.length / 4) / 255;
        document.body.classList.toggle('w-light', luma > 0.48);
      } catch {
        document.body.classList.remove('w-light');
      }
    };
    img.onerror = () => document.body.classList.remove('w-light');
    img.src = url;
  }

  function apply(data) {
    if (data.cover) { cover.src = data.cover; cover.style.display = ''; }
    else cover.style.display = 'none';
    if (widgetEl) {
      if (data.cover) widgetEl.style.setProperty('--w-cover', `url("${data.cover}")`);
      else widgetEl.style.removeProperty('--w-cover');
    }
    if (data.cover && data.cover !== lastCover) {
      lastCover = data.cover;
      sampleInk(data.cover);
    }
    title.textContent = data.title || '未在播放';
    artist.textContent = data.artist || 'Z music';
    const ratio = data.duration ? Math.min(1, data.current / data.duration) : 0;
    fill.style.width = `${ratio * 100}%`;
    play.innerHTML = icon(data.playing ? 'pause' : 'play');
    if (currentEl) currentEl.textContent = widgetTime(data.current);
    if (durationEl) durationEl.textContent = widgetTime(data.duration);
    const lines = Array.isArray(data.lyricLines) && data.lyricLines.some(Boolean)
      ? data.lyricLines
      : ['', data.lyric || '', ''];
    lyricLines.forEach((node, i) => { node.textContent = lines[i] || ''; });
    const hasLyric = lines.some(Boolean);
    document.body.classList.toggle('has-lyric', hasLyric);
    liked = Boolean(data.liked);
    favBtn?.classList.toggle('liked', liked);
  }

  channel.onmessage = (e) => {
    const msg = e.data || {};
    if (msg.type === 'state') apply(msg);
  };
  channel.postMessage({ type: 'hello' });

  // 预览用：?w=1&demo=1 用一条假数据渲染，方便检查玻璃与排版
  const demoParams = new URLSearchParams(location.search);
  if (demoParams.get('demo') === '1') {
    apply({
      title: demoParams.get('title') || '夜航',
      artist: demoParams.get('artist') || '测试歌手',
      cover: demoParams.get('cover') || '/cover/ada48dd5c33b5b10a9f4',
      playing: true,
      current: Number(demoParams.get('pos') || 68),
      duration: Number(demoParams.get('dur') || 203),
      lyric: demoParams.get('lyric') || '夜色像海 把城市轻轻盖住',
      lyricLines: [
        demoParams.get('l1') || '风把路灯吹得很轻',
        demoParams.get('lyric') || '夜色像海 把城市轻轻盖住',
        demoParams.get('l3') || '我在甲板上等你回信'
      ]
    });
  }

  const send = (cmd, extra = {}) => channel.postMessage({ type: 'command', cmd, ...extra });
  document.getElementById('w-play').addEventListener('click', () => send('toggle'));
  document.getElementById('w-prev').addEventListener('click', () => send('prev'));
  document.getElementById('w-next').addEventListener('click', () => send('next'));
  favBtn?.addEventListener('click', () => {
    favBtn.classList.toggle('liked');
    send('favorite');
  });
  document.getElementById('w-lyric-btn')?.addEventListener('click', () => {
    document.getElementById('w-lyric-btn').classList.toggle('active');
    document.body.classList.toggle('hide-lyric');
  });
  // 小组件窗口按钮
  const pinBtn = document.getElementById('w-pin');
  window.desktop?.widgetTopState?.().then((on) => pinBtn?.classList.toggle('active', Boolean(on))).catch(() => {});
  document.getElementById('w-back')?.addEventListener('click', () => window.desktop?.showMain?.());
  document.getElementById('w-close')?.addEventListener('click', () => window.desktop?.widgetClose?.());
  document.getElementById('w-queue')?.addEventListener('click', () => send('queue'));
  pinBtn?.addEventListener('click', async () => {
    const on = await window.desktop?.widgetTop?.().catch(() => null);
    if (typeof on === 'boolean') pinBtn.classList.toggle('active', on);
  });
  document.getElementById('w-track').addEventListener('click', (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    send('seek', { ratio: (e.clientX - rect.left) / rect.width });
  });
  // atrium 三种小组件材质：跟随玻璃 → 暮色 → 原色
  const materials = [
    { cls: '', label: '玻璃' },
    { cls: 'dusk', label: '暮色' },
    { cls: 'original', label: '原色' }
  ];
  let materialIndex = Number(localStorage.getItem('z-widget-material') || 0) % materials.length;
  const materialBtn = document.getElementById('w-material');
  const applyMaterial = () => {
    const m = materials[materialIndex];
    document.body.classList.remove('dusk', 'original');
    if (m.cls) document.body.classList.add(m.cls);
    materialBtn.textContent = m.label;
  };
  applyMaterial();
  // 预览用：?win=1 常显窗口按钮簇，方便截图检查
  if (new URLSearchParams(location.search).get('win') === '1') document.body.classList.add('show-winbar');
  materialBtn.addEventListener('click', () => {
    materialIndex = (materialIndex + 1) % materials.length;
    localStorage.setItem('z-widget-material', String(materialIndex));
    applyMaterial();
  });
}

async function boot() {
  hydrateIcons();
  // 桌面小组件模式：只渲染 widget，不初始化完整 App
  if (new URLSearchParams(location.search).get('w') === '1') {
    return bootWidget();
  }
  const data = await api('/api/state');
  state.library = data.library;
  state.settings = data.settings;
  state.sync = data.sync;

  player = new Player({
    isFavorite,
    toggleFavorite,
    onQueue: showQueue,
    onMode: (mode) => saveSettings({ playMode: mode }),
    onVolume: (volume) => saveSettings({ lastVolume: volume }),
    getStreamOptions: () => ({
      quality: state.settings.quality || '128k',
      layer: state.settings.streamLayer || 'auto'
    })
  });
  const themeParam = new URLSearchParams(location.search).get('theme');
  applyTheme(themeParam || state.settings.theme || 'dark');
  const gradientParam = new URLSearchParams(location.search).get('gradient');
  applyGradient(gradientParam === null ? state.settings.gradient === true : gradientParam === '1');
  applyIslandAppearance();
  player.setMode(state.settings.playMode || 'sequential');
  player.setVolume(Number(state.settings.lastVolume ?? 0.8), false);
  player.applyEffects(state.settings.effects || {});
  // 特效切换即时生效，并把偏好写回设置
  player.options.onEffectsChange = (effects) => {
    saveSettings({ effects }).catch(() => {});
  };

  const params = new URLSearchParams(location.search);
  if (params.get('view')) state.view = params.get('view');
  if (params.get('mini') === '1') document.body.classList.add('mini');
  if (params.get('playlist')) {
    const id = params.get('playlist');
    if ((state.library.remotePlaylists || []).some((item) => item.id === id)) {
      state.remoteId = id;
      state.view = 'home';
    } else {
      state.view = 'playlist';
      state.playlistId = id;
    }
  }

  // Electron 环境：标题栏窗口按钮（Windows 风格）+ mini 模式
  if (window.desktop?.isElectron) {
    document.body.classList.add('electron');
    // data-win 按钮现在分布在标题栏与底栏，统一用 document 委托
    document.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-win]');
      if (!btn) return;
      const action = btn.dataset.win;
      if (action === 'close') window.desktop.close();
      else if (action === 'minimize') window.desktop.minimize();
      else if (action === 'maximize') {
        window.desktop.maximize();
        setTimeout(() => window.desktop.isMaximized?.().then((v) => {
          btn.querySelector('[data-icon]')?.setAttribute('data-icon', v ? 'winRestore' : 'winMax');
          hydrateIcons(btn);
        }).catch(() => {}), 120);
      }
      else if (action === 'toggle-mini') window.desktop.toggleMini();
      else if (action === 'toggle-widget') {
        btn.classList.toggle('active');
        window.desktop.toggleWidget();
      }
    });
    window.desktop.onIslandDock?.((dock) => {
      if (!['top', 'bottom', 'left', 'right'].includes(dock)) return;
      state.settings.island = { ...islandConfig(), dock };
      applyIslandAppearance();
      applyIslandLayout(islandExpanded);
      renderView();
      saveSettings({ island: { dock } }).catch(() => {});
    });
    window.desktop.onMini((mini) => {
      document.body.classList.toggle('mini', mini);
      document.getElementById('modal-root').innerHTML = '';
      document.body.style.removeProperty('--mini-h');
      if (mini) {
        document.body.classList.add('electron');
        document.getElementById('titlebar').style.display = 'none';
        islandExpanded = false;
        document.body.classList.remove('island-expanded');
        applyIslandLayout(false);
      } else {
        document.getElementById('titlebar').style.display = 'flex';
        islandPinned = false;
        document.body.classList.remove('island-pinned');
      }
    });
    document.getElementById('pb-expand').addEventListener('click', () => window.desktop.toggleMini());
    document.getElementById('pb-cover').addEventListener('click', () => {
      if (document.body.classList.contains('mini')) window.desktop.toggleMini();
    });
  }

  bindChrome();
  bindStreamSelectors();
  bindPinButton();
  initIsland();
  initGlass();
  renderAll();
  setInterval(() => refreshSyncBadge(), 60000);
  const forcedProvider = new URLSearchParams(location.search).get('provider');
  if (forcedProvider) state.online.provider = forcedProvider;
  // 默认聚合，不再被「首选音源」改写；单平台可在主页顶部切换
  state.online.name = PROVIDER_NAMES[state.online.provider] || '聚合';
  loadOnlineHome();
  loadHotPlaylists();
  loadSources();
  loadProviderStatus();

  if (params.get('q')) {
    state.view = 'search';
    state.query = params.get('q');
    renderAll();
    setTimeout(() => runSearch(), 400);
  }
  if (params.get('toplist')) {
    setTimeout(() => openCollection('toplist', params.get('toplist')), 1200);
  }

  if (params.get('selftest') === '1') {
    const { runSelfTest } = await import('./selftest.js');
    await runSelfTest({ state, player });
    return;
  }

  if (params.get('kugouqr') === '1') setTimeout(() => showKugouLogin(), 600);

  // 预览用：?demo=1 用本地第一首歌渲染播放条（不自动播放）
  if (params.get('demo') === '1' && state.library.tracks.length) {
    const track = state.library.tracks[0];
    player.queue = [{ kind: 'local', track }];
    player.index = 0;
    player.lyrics = [
      { time: 0, text: '风把路灯吹得很轻' },
      { time: 4, text: '夜色像海 把城市轻轻盖住' },
      { time: 8, text: '我在甲板上等你回信' }
    ];
    player.lyricIndex = 1;
    player.render();
  }
  if (params.get('fxd') === '1') player.visualizer.debugFill = true;
  // 预览用：?view=library&lib=xxx 直接定位到某个标签
  if (params.get('lib')) { state.libTab = params.get('lib'); state.view = 'library'; renderView(); }
  // 预览：?queue=1 直接展开播放队列（配合 ?mini=1 检查胶囊浮层）
  if (params.get('queue') === '1') setTimeout(() => document.getElementById('pb-queue')?.click(), 600);

  if (params.get('demo') === '1') {
    // 演示模式：用合成电平预览特效，不依赖音频设备
    player.visualizer.demo = true;
    player.setEffects({ enabled: true, mode: params.get('fx') || 'aurora' });
  }

  if (params.get('np') === '1' && state.library.tracks.length) {
    const wanted = params.get('track');
    const track = state.library.tracks.find((item) => item.id === wanted)
      || [...state.library.tracks].sort((a, b) => b.addedAt - a.addedAt)[0];
    setTimeout(() => {
      const position = Number(params.get('pos')) || 3;
      player.playQueue(localItems([track]), 0, position);
      player.openNowPlaying();
      setTimeout(() => player.debugAt(position), 900);
    }, 700);
  }
}

/** 底栏音质 / 音源选择器：写入设置，下一首播放时生效；切换音质立即重载当前曲 */
function bindStreamSelectors() {
  const qualityLabels = { '128k': '标准', '320k': '高品质', flac: '无损', wav: 'WAV' };
  const layerLabels = { auto: '自动', native: '官方', cross: '跨源', script: '脚本' };
  const quality = state.settings.quality || '128k';
  const layer = state.settings.streamLayer || 'auto';
  const qualityValue = document.getElementById('pb-quality-value');
  const sourceValue = document.getElementById('pb-source-value');
  if (qualityValue) qualityValue.textContent = qualityLabels[quality] || '标准';
  if (sourceValue) sourceValue.textContent = layerLabels[layer] || '自动';

  const wraps = [document.getElementById('quality-wrap'), document.getElementById('source-wrap')];
  wraps.forEach((wrap) => {
    if (!wrap) return;
    const trigger = wrap.querySelector('.pb-select');
    trigger.addEventListener('click', (event) => {
      event.stopPropagation();
      const wasOpen = wrap.classList.contains('open');
      wraps.forEach((w) => w?.classList.remove('open'));
      if (!wasOpen) wrap.classList.add('open');
    });
  });
  document.addEventListener('click', (event) => {
    wraps.forEach((w) => { if (w && !w.contains(event.target)) w.classList.remove('open'); });
  });

  const qualityMenu = document.getElementById('quality-menu');
  qualityMenu?.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-quality]');
    if (!btn) return;
    const value = btn.dataset.quality;
    state.settings.quality = value;
    qualityMenu.querySelectorAll('[data-quality]').forEach((b) => b.classList.toggle('active', b === btn));
    if (qualityValue) qualityValue.textContent = qualityLabels[value] || value;
    wraps.forEach((w) => w?.classList.remove('open'));
    saveSettings({ quality: value }).catch(() => {});
    toast(`音质已切换为 ${qualityLabels[value] || value}，正在重播`);
    player?.reload();
  });

  const sourceMenu = document.getElementById('source-menu');
  sourceMenu?.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-layer]');
    if (!btn) return;
    const value = btn.dataset.layer;
    state.settings.streamLayer = value;
    sourceMenu.querySelectorAll('[data-layer]').forEach((b) => b.classList.toggle('active', b === btn));
    if (sourceValue) sourceValue.textContent = layerLabels[value] || value;
    wraps.forEach((w) => w?.classList.remove('open'));
    saveSettings({ streamLayer: value }).catch(() => {});
    toast(`音源方式已切换为 ${layerLabels[value] || value}，正在重播`);
    player?.reload();
  });
}

function bindPinButton() {
  const pin = document.getElementById('pb-pin');
  if (!pin || !window.desktop?.mainTop) return;
  window.desktop.mainTopState?.().then((on) => pin.classList.toggle('active', Boolean(on))).catch(() => {});
  pin.addEventListener('click', async () => {
    const on = await window.desktop.mainTop().catch(() => null);
    if (typeof on === 'boolean') pin.classList.toggle('active', on);
  });
}

function bindChrome() {
  document.getElementById('nav').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-view]');
    if (!button) return;
    state.view = button.dataset.view;
    state.playlistId = null;
    state.remoteId = null;
    state.collection = null;
    renderAll();
  });

  document.getElementById('new-playlist').addEventListener('click', async () => {
    const name = await promptText('新建歌单', '给歌单起个名字', '新建歌单');
    if (!name) return;
    await api('/api/playlists', { method: 'POST', body: { name } });
    await reloadState();
    toast('歌单已创建');
  });

  document.getElementById('playlist-nav').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-playlist]');
    if (!button) return;
    state.view = 'playlist';
    state.playlistId = button.dataset.playlist;
    state.remoteId = null;
    renderAll();
  });

  document.getElementById('view').addEventListener('click', onViewClick);
  document.getElementById('topbar-actions').addEventListener('click', onViewClick);
  document.getElementById('view').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target.id === 'search-input') {
      state.query = event.target.value;
      if (state.view === 'search') runSearch();
      else filterLibraryRows(state.query);
    }
  });
  document.getElementById('view').addEventListener('input', (event) => {
    if (event.target.id === 'island-size') {
      const size = Math.min(140, Math.max(80, Number(event.target.value) || 100));
      const label = document.getElementById('island-size-value');
      if (label) label.textContent = size + '%';
      state.settings.island = { ...(state.settings.island || {}), size };
      applyIslandAppearance();
      saveSettings({ island: { size } }).catch(() => {});
      return;
    }
    if (event.target.id === 'fx-intensity') {
      const value = Number(event.target.value) / 100;
      const label = document.getElementById('fx-value');
      if (label) label.textContent = Math.round(value * 100) + '%';
      player.setEffects({ intensity: value });
      state.settings.effects = { ...(state.settings.effects || {}), intensity: value };
      return;
    }
    if (event.target.id !== 'search-input') return;
    state.query = event.target.value;
    if (state.view === 'search') scheduleSearch();
    else filterLibraryRows(state.query);
  });
  document.getElementById('view').addEventListener('focusout', (event) => {
    if (['sync-url', 'sync-user', 'sync-pass', 'sync-dir'].includes(event.target.id)) {
      saveSyncFields().catch(() => {});
    }
  });
}

async function reloadState() {
  const data = await api('/api/state');
  state.library = data.library;
  state.settings = data.settings;
  state.sync = data.sync;
  renderAll();
}

function renderAll() {
  renderNav();
  renderPlaylists();
  renderView();
  renderSyncBadge();
}

/**
 * 异步数据回来后不要各自立刻整页重绘：短时间内的多次更新合并成一次，
 * 并在重绘期间禁用进场动画，避免设置页/首页打开时反复闪屏。
 */
let viewRefreshTimer = null;
function scheduleViewRefresh() {
  if (viewRefreshTimer) return;
  viewRefreshTimer = setTimeout(() => {
    viewRefreshTimer = null;
    const view = document.getElementById('view');
    view?.classList.add('no-motion');
    renderView();
    requestAnimationFrame(() => view?.classList.remove('no-motion'));
  }, 60);
}

function renderNav() {
  for (const button of document.querySelectorAll('#nav button')) {
    button.classList.toggle('active', !state.playlistId && !state.remoteId && button.dataset.view === state.view);
  }
}

function renderPlaylists() {
  const nav = document.getElementById('playlist-nav');
  if (!state.library.playlists.length) {
    nav.innerHTML = '<div style="padding:10px;color:var(--text-faint);font-size:11.5px">还没有歌单</div>';
    return;
  }
  nav.innerHTML = state.library.playlists.map((playlist) => `
    <button data-playlist="${playlist.id}" class="${state.playlistId === playlist.id ? 'active' : ''}">
      <span style="opacity:.5">${icon('list')}</span>
      <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHTML(playlist.name)}</span>
      <span class="count">${playlist.trackIds.length}</span>
    </button>`).join('');
}

function renderSyncBadge() {
  const badge = document.getElementById('sync-badge');
  const dot = document.getElementById('sync-dot');
  if (!state.settings.sync.baseURL) {
    badge.textContent = '未配置同步';
    dot.classList.remove('on');
    return;
  }
  if (state.sync.lastSyncAt) {
    const time = new Date(state.sync.lastSyncAt);
    badge.textContent = `已同步 ${String(time.getHours()).padStart(2, '0')}:${String(time.getMinutes()).padStart(2, '0')}`;
    dot.classList.add('on');
  } else {
    badge.textContent = state.settings.sync.auto ? '自动同步已开启' : '等待同步';
    dot.classList.toggle('on', Boolean(state.settings.sync.auto));
  }
}

async function refreshSyncBadge() {
  try {
    state.sync = await api('/api/sync/status');
    renderSyncBadge();
  } catch { /* ignore */ }
}

// ---------- 视图 ----------

let lastViewSignature = null;

function renderView() {
  // 视图内容替换后（同步返回之后）再扫描动态玻璃，避免拿到旧节点
  queueMicrotask(() => initGlass(document.getElementById('view')));
  // 设置页要显示波点金币，首次进入拉一次
  if (state.view === 'settings' && state.earn === null && !state.playlistId && !state.collection) {
    loadEarnStatus();
    loadKugouEarn();
  }
  const view = document.getElementById('view');
  // 只有真正切换页面才播放进场动画；异步数据刷新引起的重绘不重放，避免设置页反复晃动
  const signature = [state.view, state.playlistId || '', state.remoteId || '', state.collection?.id || ''].join('|');
  if (signature !== lastViewSignature) {
    view.classList.remove('animate-in');
    void view.offsetWidth;
    view.classList.add('animate-in');
    lastViewSignature = signature;
  } else {
    view.classList.remove('animate-in');
  }
  const title = document.getElementById('topbar-title');
  const sub = document.getElementById('topbar-sub');
  const actions = document.getElementById('topbar-actions');

  if (state.collection) {
    title.textContent = state.collection.name || '歌单';
    sub.textContent = `${state.collection.songs?.length || 0} 首 · ${state.online.name || ''}`;
    actions.innerHTML = `<button class="icon-btn" data-action="play-collection" title="播放全部">${icon('play')}</button>`;
    view.innerHTML = collectionView(state.collection);
    hydrateIcons(view);
    hydrateIcons(actions);
    return;
  }

  if (state.playlistId) {
    const playlist = state.library.playlists.find((item) => item.id === state.playlistId);
    title.textContent = playlist ? playlist.name : '歌单';
    sub.textContent = playlist ? `${playlist.trackIds.length} 首` : '';
    actions.innerHTML = playlist ? `
      <button class="icon-btn" data-action="playlist-play" title="播放">${icon('play')}</button>
      <button class="icon-btn" data-action="playlist-rename" title="重命名">${icon('edit')}</button>
      <button class="icon-btn" data-action="playlist-delete" title="删除">${icon('trash')}</button>` : '';
    view.innerHTML = playlistView(playlist);
    hydrateIcons(view);
    hydrateIcons(actions);
    return;
  }

  if (state.remoteId) {
    const playlist = (state.library.remotePlaylists || []).find((item) => item.id === state.remoteId);
    title.textContent = playlist ? playlist.name : '同步歌单';
    sub.textContent = '来自手机';
    actions.innerHTML = `<button class="icon-btn" data-action="remote-play" title="播放">${icon('play')}</button>`;
    view.innerHTML = remotePlaylistView(playlist);
    hydrateIcons(view);
    hydrateIcons(actions);
    return;
  }

  const titles = { home: '主页', playlists: '歌单', library: '音乐库', search: '搜索', settings: '设置' };
  title.textContent = titles[state.view] || '主页';
  sub.textContent = state.view === 'library' ? `${state.library.tracks.length} 首歌曲` : '';
  actions.innerHTML = '';

  if (state.view === 'home') view.innerHTML = homeView();
  else if (state.view === 'playlists') view.innerHTML = playlistsView();
  else if (state.view === 'library') view.innerHTML = libraryView();
  else if (state.view === 'search') { view.innerHTML = searchView(); }
  else view.innerHTML = settingsView();
  hydrateIcons(view);

  // 进入歌单/搜索视图时按需拉取
  if (state.view === 'playlists') {
    if (!state.playlistCats.length) loadPlaylistCats();
    if (!state.onlinePlaylists.length) loadOnlinePlaylists();
  }
  if (state.view === 'search') {
    runSearch();
    if (!state.hotSearch.length && !state.query.trim()) loadHotSearch();
  }
}

function homeView() {
  const daily = state.online.daily || [];
  const toplists = (state.online.toplists || []).slice(0, 8);
  const playlists = (state.online.playlists || state.hotPlaylists || []).slice(0, 8);
  const providerName = state.online.name || '聚合';

  const emptyDailyHint = !daily.length && state.online.provider === 'bodian'
    ? `<div class="section">
        <div class="section-head"><h3>波点</h3><span class="hint">需要登录后才有每日推荐</span></div>
        <div class="empty" style="padding:26px 20px">
          <b>波点已连接</b>登录波点账号后这里会出现推荐与个人歌单；现在也可以直接搜歌试听
          <div style="margin-top:12px"><button class="btn" data-action="go-search">去搜索</button></div>
        </div>
      </div>`
    : '';

  const dailySection = daily.length
    ? `<div class="section">
        <div class="section-head">
          <h3>${state.online.provider === 'aggregate' ? '聚合推荐' : '每日推荐'}</h3><span class="hint">${escapeHTML(providerName)} · ${daily.length} 首</span>
          <div class="spacer"></div>
          <button class="btn" data-action="play-daily">${icon('play')} 播放全部</button>
        </div>
        <div class="grid">${daily.slice(0, 12).map((song, index) => `
          <div class="card" data-action="play-online" data-list="daily" data-index="${index}">
            <div class="cover">${coverNode(song.coverURL, song.name)}<span class="cover-badge">${platformLogo(song.source)}</span><div class="play-fab">${icon('play')}</div></div>
            <div class="card-title">${escapeHTML(song.name)}</div>
            <div class="card-sub">${escapeHTML(song.artists)}</div>
          </div>`).join('')}</div>
      </div>`
    : '';

  const toplistSection = toplists.length
    ? `<div class="section">
        <div class="section-head"><h3>排行榜</h3><span class="hint">${toplists.length} 个榜单 · 点击查看</span></div>
        <div class="grid">${toplists.map((item) => `
          <div class="card" data-action="open-toplist" data-id="${escapeHTML(item.id)}" data-provider="${escapeHTML(item.source || state.online.provider)}">
            <div class="cover">${coverNode(item.coverURL, item.name)}<span class="cover-badge">${platformLogo(item.source || state.online.provider)}</span></div>
            <div class="card-title">${escapeHTML(item.name)}</div>
            <div class="card-sub">${item.trackCount ? item.trackCount + ' 首' : '排行榜'}</div>
          </div>`).join('')}</div>
      </div>`
    : '';

  const playlistSection = playlists.length
    ? `<div class="section">
        <div class="section-head"><h3>热门歌单</h3><span class="hint">${escapeHTML(providerName)} · 精选</span></div>
        <div class="grid">${playlists.map((item) => `
          <div class="card" data-action="open-online-playlist" data-id="${escapeHTML(item.id)}" data-provider="${escapeHTML(item.source || 'netease')}">
            <div class="cover">${coverNode(item.coverURL, item.name)}<span class="cover-badge">${platformLogo(item.source || 'netease')}</span><div class="play-fab">${icon('play')}</div></div>
            <div class="card-title">${escapeHTML(item.name)}</div>
            <div class="card-sub">${item.playCount ? Math.round(item.playCount / 10000) + ' 万播放' : '歌单'}</div>
          </div>`).join('')}</div>
      </div>`
    : '';

  const loading = !daily.length && !toplists.length && !playlists.length
    ? `<div class="empty"><b>正在加载推荐…</b>内容来自所选平台，稍候即会呈现</div>`
    : '';

  return `
    ${platformTabs('home')}
    ${loading}
    ${emptyDailyHint}
    ${dailySection}
    ${toplistSection}
    ${playlistSection}`;
}

/** 音乐库：收藏的歌曲 / 收藏的歌单 / 本地歌单 / 本地歌曲 */
function libraryView() {
  const tab = state.libTab || 'fav-songs';
  const localFavs = state.library.tracks.filter((track) => (state.library.favorites || []).includes(track.id));
  const remoteFavs = state.library.remoteFavorites || [];
  const favPlaylists = state.library.favoritePlaylists || [];
  const localPlaylists = state.library.playlists || [];

  const tabs = [
    ['fav-songs', '收藏的歌曲', localFavs.length + remoteFavs.length],
    ['fav-playlists', '收藏的歌单', favPlaylists.length],
    ['local-playlists', '本地歌单', localPlaylists.length],
    ['local-songs', '本地歌曲', state.library.tracks.length]
  ];

  return `
    <div class="lib-tabs">
      ${tabs.map(([id, name, count]) => `
        <button class="lib-tab ${tab === id ? 'active' : ''}" data-action="lib-tab" data-tab="${id}">
          ${name}<i>${count}</i>
        </button>`).join('')}
    </div>
    ${tab === 'fav-songs' ? libraryFavSongs(localFavs, remoteFavs) : ''}
    ${tab === 'fav-playlists' ? libraryFavPlaylists(favPlaylists) : ''}
    ${tab === 'local-playlists' ? libraryLocalPlaylists(localPlaylists) : ''}
    ${tab === 'local-songs' ? libraryLocalSongs() : ''}`;
}

function libraryFavSongs(localFavs, remoteFavs) {
  const rows = [
    ...localFavs.map((track, index) => trackRow(track, index, 'library-fav')),
    ...remoteFavs.map((song, index) => remoteFavRow(song, index))
  ].join('');
  return `
    <div class="toolbar">
      <div class="search-box">${icon('search')}<input id="search-input" placeholder="搜索收藏的歌曲" value="${escapeHTML(state.query)}" /></div>
      <button class="btn primary" data-action="play-fav-songs">${icon('play')} 播放全部</button>
    </div>
    ${rows ? `<div class="track-table">
      <div class="track-row head"><div class="idx">#</div><div>歌曲</div><div>专辑</div><div class="dur">时长</div><div></div></div>
      ${rows}
    </div>` : `<div class="empty"><b>还没有收藏的歌曲</b>在播放条或歌曲右侧点爱心，本地与在线歌曲都会收进这里</div>`}`;
}

function remoteFavRow(song, index) {
  return `
    <div class="track-row" data-action="play-fav-remote" data-index="${index}">
      <div class="idx">${index + 1}</div>
      <div class="title">
        ${coverNode(song.coverURL, song.name)}
        <div style="min-width:0">
          <div class="name">${escapeHTML(song.name || '未知歌曲')}</div>
          <div class="artist">${escapeHTML(song.artists || '未知歌手')} · ${escapeHTML(song.source || '')}</div>
        </div>
      </div>
      <div class="album">${escapeHTML(song.album || '')}</div>
      <div class="dur">${song.duration ? fmtTime(song.duration) : '--:--'}</div>
      <div class="actions">
        <button class="row-btn liked" data-action="unfav-remote" data-index="${index}" title="取消收藏">${icon('heart')}</button>
      </div>
    </div>`;
}

function libraryFavPlaylists(list) {
  return `
    <div class="toolbar">
      <button class="btn primary" data-action="import-playlist">${icon('plus')} 导入平台歌单</button>
      <button class="btn" data-action="refresh-fav-playlists">${icon('refresh')} 刷新</button>
      <span class="hint" style="margin-left:auto">支持粘贴网易云 / QQ / 酷狗 / 酷我 / 咪咕的歌单链接</span>
    </div>
    ${list.length ? `<div class="grid">${list.map((item) => `
      <div class="card" data-action="open-fav-playlist" data-id="${escapeHTML(item.id)}" data-provider="${escapeHTML(item.source)}" data-kind="${escapeHTML(item.kind || 'playlist')}">
        <div class="cover">
          ${coverNode(item.cover, item.name)}
          <span class="cover-badge">${platformLogo(item.source)}</span>
          <div class="play-fab">${icon('play')}</div>
          <button class="fav-btn liked" data-action="unfav-playlist" data-id="${escapeHTML(item.id)}" data-provider="${escapeHTML(item.source)}" title="取消收藏">${icon('heart')}</button>
        </div>
        <div class="card-title">${escapeHTML(item.name)}</div>
        <div class="card-sub">${escapeHTML(item.source)}${item.trackCount ? ' · ' + item.trackCount + ' 首' : ''}</div>
      </div>`).join('')}</div>`
      : `<div class="empty"><b>还没有收藏的歌单</b>在歌单广场点封面右上角的爱心，或直接导入一个平台歌单链接</div>`}`;
}

function libraryLocalPlaylists(list) {
  return `
    <div class="toolbar">
      <button class="btn primary" data-action="new-playlist">${icon('plus')} 新建歌单</button>
    </div>
    ${list.length ? `<div class="lib-pl-list">${list.map((playlist) => `
      <div class="lib-pl-row" data-action="open-local-playlist" data-id="${escapeHTML(playlist.id)}">
        <div class="lib-pl-icon">${icon('list')}</div>
        <div class="lib-pl-meta">
          <div class="lib-pl-name">${escapeHTML(playlist.name)}</div>
          <div class="lib-pl-sub">${(playlist.trackIds || []).length} 首${playlist.source ? ' · 来自 ' + escapeHTML(playlist.source) : ''}</div>
        </div>
        <button class="row-btn" data-action="rename-playlist" data-id="${escapeHTML(playlist.id)}" title="重命名">${icon('edit')}</button>
        <button class="row-btn" data-action="delete-playlist" data-id="${escapeHTML(playlist.id)}" title="删除">${icon('trash')}</button>
      </div>`).join('')}</div>`
      : `<div class="empty"><b>还没有本地歌单</b>点「新建歌单」开始整理，或在音乐库里把歌曲加进来</div>`}`;
}

function libraryLocalSongs() {
  let tracks = [...state.library.tracks];
  if (state.query.trim()) {
    const query = state.query.trim().toLowerCase();
    tracks = tracks.filter((track) =>
      [track.title, track.artist, track.album].some((value) => String(value || '').toLowerCase().includes(query)));
  }
  const rows = tracks.length
    ? tracks.map((track, index) => trackRow(track, index, 'library')).join('')
    : `<div class="empty"><b>没有匹配的歌曲</b>换个关键词，或先去设置里添加音乐文件夹</div>`;
  return `
    <div class="toolbar">
      <div class="search-box">${icon('search')}<input id="search-input" placeholder="搜索本地歌曲、歌手、专辑" value="${escapeHTML(state.query)}" /></div>
      <button class="btn" data-action="rescan">${icon('refresh')} 重新扫描</button>
      <button class="btn" data-action="add-folder">${icon('folder')} 添加文件夹</button>
    </div>
    <div class="track-table">
      <div class="track-row head"><div class="idx">#</div><div>歌曲</div><div>专辑</div><div class="dur">时长</div><div></div></div>
      ${rows}
    </div>`;
}

function playlistsView() {
  const cats = state.playlistCats.length ? state.playlistCats : [{ id: '全部', name: '全部', hot: true }];
  const list = state.onlinePlaylists;
  const isToplist = list.some((item) => item.kind === 'toplist');
  const showCats = !isToplist && cats.length > 1;
  return `
    ${platformTabs('playlists')}
    ${showCats ? `<div class="cat-tabs">
      ${cats.map((cat) => `<button class="cat-chip ${state.playlistCat === cat.id ? 'active' : ''}" data-action="pick-playlist-cat" data-cat="${escapeHTML(cat.id)}">${escapeHTML(cat.name)}${cat.hot ? '<i>热</i>' : ''}</button>`).join('')}
    </div>` : ''}
    ${list.length
      ? `<div class="grid">${list.map((item) => `
          <div class="card" data-action="open-online-playlist" data-id="${escapeHTML(item.id)}" data-provider="${escapeHTML(item.source || state.playlistProvider)}" data-kind="${item.kind || 'playlist'}">
            <div class="cover">
              ${coverNode(item.coverURL, item.name)}
              <span class="cover-badge">${platformLogo(item.source || 'netease')}</span>
              <div class="play-fab">${icon('play')}</div>
              <button class="fav-btn ${isPlaylistFavorited(item.id, item.source || state.playlistProvider) ? 'liked' : ''}"
                data-action="fav-playlist" data-id="${escapeHTML(item.id)}"
                data-provider="${escapeHTML(item.source || state.playlistProvider)}"
                data-name="${escapeHTML(item.name)}" data-cover="${escapeHTML(item.coverURL || '')}"
                data-kind="${item.kind || 'playlist'}" data-count="${item.playCount || 0}"
                title="收藏歌单">${icon('heart')}</button>
            </div>
            <div class="card-title">${escapeHTML(item.name)}</div>
            <div class="card-sub">${item.playCount ? Math.round(item.playCount / 10000) + ' 万播放' : (item.kind === 'toplist' ? '排行榜' : '歌单')}</div>
          </div>`).join('')}</div>`
      : `<div class="empty"><b>正在加载歌单…</b>${isToplist ? '该平台暂无歌单广场，已为你展示热门榜单' : '按分类浏览热门歌单'}</div>`}
  `;
}

function playlistView(playlist) {
  if (!playlist) return `<div class="empty"><b>歌单不存在</b></div>`;
  const tracks = (playlist.trackIds || []).map(trackById).filter(Boolean);
  const remoteSongs = playlist.remoteSongs || [];
  const total = tracks.length + remoteSongs.length;
  const rows = total
    ? [
      ...tracks.map((track, index) => trackRow(track, index, 'playlist', playlist.id)),
      ...remoteSongs.map((song, index) => onlineRow(song, index, 'imported', playlist.id))
    ].join('')
    : `<div class="empty"><b>歌单还是空的</b>在音乐库里点歌曲右侧的 + 加进来</div>`;
  return `
    <div class="section">
      <div class="section-head"><h3>${escapeHTML(playlist.name)}</h3><span class="hint">${total} 首${playlist.source ? ' · 来自 ' + escapeHTML(playlist.source) : ''}</span></div>
      ${playlist.trackIds.length !== tracks.length ? `<div class="hint-line">有 ${playlist.trackIds.length - tracks.length} 首歌不在当前曲库（文件夹被移除或移动）</div>` : ''}
      <div class="toolbar" style="margin-top:8px">
        <button class="btn primary" data-action="play-local-playlist" data-id="${escapeHTML(playlist.id)}">${icon('play')} 播放全部</button>
        <button class="btn" data-action="rename-playlist" data-id="${escapeHTML(playlist.id)}">${icon('edit')} 重命名</button>
        <button class="btn" data-action="delete-playlist" data-id="${escapeHTML(playlist.id)}">${icon('trash')} 删除歌单</button>
      </div>
    </div>
    <div class="track-table">
      <div class="track-row head"><div class="idx">#</div><div>歌曲</div><div>专辑</div><div class="dur">时长</div><div></div></div>
      ${rows}
    </div>`;
}

function collectionView(collection) {
  const songs = collection.songs || [];
  const ref = state.collectionRef || {};
  const liked = isPlaylistFavorited(ref.id, ref.provider);
  const rows = songs.length
    ? songs.map((song, index) => onlineRow(song, index, 'collection')).join('')
    : `<div class="empty"><b>这个歌单是空的</b></div>`;
  return `
    <div class="toolbar">
      <button class="btn" data-action="back-home">← 返回主页</button>
      <div style="flex:1"></div>
      <button class="btn primary" data-action="play-collection">${icon('play')} 播放全部</button>
      <button class="btn ${liked ? 'primary' : ''}" data-action="fav-collection">
        ${icon('heart')} ${liked ? '已收藏' : '收藏歌单'}
      </button>
      <span style="font-size:12px;color:var(--text-faint)">${escapeHTML(state.online.name || '')} · ${songs.length} 首</span>
    </div>
    ${collection.name ? `<div class="coll-head">
      <div class="coll-cover">${coverNode(collection.coverURL || collection.cover, collection.name)}</div>
      <div class="coll-meta">
        <h2>${escapeHTML(collection.name)}</h2>
        <div class="hint">${escapeHTML(ref.provider || '')}${collection.playCount ? ' · ' + Math.round(collection.playCount / 10000) + ' 万播放' : ''}</div>
      </div>
    </div>` : ''}
    <div class="track-table">
      <div class="track-row head"><div class="idx">#</div><div>歌曲</div><div>专辑</div><div class="dur">时长</div><div></div></div>
      ${rows}
    </div>`;
}

function onlineRow(song, index, list, group) {
  return `
    <div class="track-row" data-action="play-online" data-list="${list}" data-group="${group || ''}" data-index="${index}">
      <div class="idx">${index + 1}</div>
      <div class="title">
        ${coverNode(song.coverURL, song.name)}
        <div style="min-width:0">
          <div class="name">${escapeHTML(song.name)}</div>
          <div class="artist">${escapeHTML(song.artists || '未知歌手')}</div>
        </div>
      </div>
      <div class="album">${escapeHTML(song.album || '')}</div>
      <div class="dur">${song.duration ? fmtTime(song.duration) : '--:--'}</div>
      <div class="actions" style="opacity:1"><span class="src-badge">${platformLogo(song.source)}</span></div>
    </div>`;
}

function remotePlaylistView(playlist) {
  if (!playlist) return `<div class="empty"><b>没有这个同步歌单</b></div>`;
  const songs = playlist.songs || [];
  const rows = songs.length
    ? songs.map((song, index) => remoteRow(song, index, playlist.id)).join('')
    : `<div class="empty"><b>歌单是空的</b></div>`;
  return `
    <div class="section">
      <div class="section-head"><h3>${escapeHTML(playlist.name)}</h3><span class="hint">${songs.length} 首 · 手机同步</span></div>
      <div class="hint-line">桌面端目前可直接播放网易云歌曲；其它音源需要手机端播放，进度仍会双向同步。</div>
    </div>
    <div class="track-table">
      <div class="track-row head"><div class="idx">#</div><div>歌曲</div><div>专辑</div><div class="dur">时长</div><div></div></div>
      ${rows}
    </div>`;
}

function trackRow(track, index, context, playlistId) {
  const liked = state.library.favorites.includes(track.id);
  return `
    <div class="track-row" data-action="play-local" data-id="${track.id}" data-index="${index}">
      <div class="idx">${index + 1}</div>
      <div class="title">
        ${coverNode(track.cover, track.title)}
        <div style="min-width:0">
          <div class="name">${escapeHTML(track.title)}</div>
          <div class="artist">${escapeHTML(track.artist || '未知歌手')}</div>
        </div>
      </div>
      <div class="album">${escapeHTML(track.album || '')}</div>
      <div class="dur">${track.duration ? fmtTime(track.duration) : '--:--'}</div>
      <div class="actions">
        <button class="row-btn ${liked ? 'liked' : ''}" data-action="fav" data-id="${track.id}" title="收藏">${icon('heart')}</button>
        <button class="row-btn" data-action="add-to" data-id="${track.id}" title="加入歌单">${icon('plus')}</button>
        ${context === 'playlist' ? `<button class="row-btn" data-action="remove-from" data-id="${track.id}" data-playlist="${playlistId}" title="从歌单移除">${icon('trash')}</button>` : ''}
        ${context === 'library' ? `<button class="row-btn" data-action="lib-remove-track" data-id="${track.id}" title="从音乐库移除（不删文件）">${icon('trash')}</button>` : ''}
      </div>
    </div>`;
}

function remoteRow(song, index, playlistId) {
  const playable = song.source === 'netease';
  return `
    <div class="track-row" data-action="play-remote" data-id="${escapeHTML(String(song.id))}" data-index="${index}" data-playlist="${playlistId}" style="${playable ? '' : 'opacity:.55'}">
      <div class="idx">${index + 1}</div>
      <div class="title">
        ${coverNode(song.coverURL, song.name)}
        <div style="min-width:0">
          <div class="name">${escapeHTML(song.name)}${playable ? '' : ' <span style="font-size:10px;color:var(--text-faint)">（手机播放）</span>'}</div>
          <div class="artist">${escapeHTML(song.artists || '未知歌手')} · ${escapeHTML(song.source || '')}</div>
        </div>
      </div>
      <div class="album">${escapeHTML(song.album || '')}</div>
      <div class="dur">${song.duration ? fmtTime(song.duration) : '--:--'}</div>
      <div class="actions"></div>
    </div>`;
}

function searchView() {
  const tabs = [['all', '全部'], ['kugou', '酷狗'], ['bodian', '波点'], ['netease', '网易云'], ['kuwo', '酷我'], ['local', '本地']];
  return `
    <div class="toolbar">
      <div class="search-box">${icon('search')}<input id="search-input" placeholder="搜索歌曲、歌手、专辑" value="${escapeHTML(state.query)}" autofocus /></div>
    </div>
    <div class="toolbar" style="margin-top:-8px">
      ${tabs.map(([id, label]) => `<button class="btn ${state.searchProvider === id ? 'primary' : ''}" data-action="search-provider" data-provider="${id}">${id !== 'all' && id !== 'local' ? platformLogo(id) : ''}${label}</button>`).join('')}
    </div>
    <div id="search-results"></div>`;
}

let searchTimer = null;

function scheduleSearch() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(runSearch, 320);
}

function hotSearchHTML() {
  const hots = state.hotSearch;
  return `
    <div class="section">
      <div class="section-head"><h3>热门搜索</h3><span class="hint">酷狗 · 实时热搜</span></div>
      ${hots.length
        ? `<div class="hot-grid">${hots.map((word, i) => `
            <button class="hot-word ${i < 3 ? 'top' : ''}" data-action="hot-search-word" data-word="${escapeHTML(word)}">
              <span class="rank">${i + 1}</span>${escapeHTML(word)}
            </button>`).join('')}</div>`
        : '<div class="empty">热搜加载中…</div>'}
    </div>
    <div class="empty" style="padding-top:6px">输入关键词，或点上面的热搜直接搜 · 「全部」会合并网易云 / 酷狗 / 酷我 / 波点</div>`;
}

async function runSearch() {
  const container = document.getElementById('search-results');
  if (!container) return;
  const query = state.query.trim();
  if (!query) {
    container.innerHTML = hotSearchHTML();
    hydrateIcons(container);
    return;
  }

  const locals = state.library.tracks.filter((track) =>
    [track.title, track.artist, track.album].some((value) => String(value || '').toLowerCase().includes(query.toLowerCase())));

  const localSection = `<div class="section">
      <div class="section-head"><h3>本地曲库</h3><span class="hint">${locals.length} 个结果</span></div>
      ${locals.length
        ? `<div class="track-table">${locals.slice(0, 30).map((track, index) => trackRow(track, index, 'search')).join('')}</div>`
        : '<div class="empty">没有匹配</div>'}
    </div>`;

  if (state.searchProvider === 'local') {
    container.innerHTML = localSection;
    hydrateIcons(container);
    return;
  }

  container.innerHTML = '<div class="empty">搜索中…</div>';
  try {
    const data = await api(`/api/search?q=${encodeURIComponent(query)}&provider=${state.searchProvider}`);
    state.searchGroups = data.groups || [];
    const sections = state.searchGroups.map((group) => `
      <div class="section">
        <div class="section-head"><h3>${escapeHTML(group.name)}</h3><span class="hint">${group.songs.length} 个结果</span></div>
        ${group.songs.length
          ? `<div class="track-table">${group.songs.slice(0, state.searchProvider === 'all' ? 10 : group.songs.length).map((song, index) => onlineRow(song, index, 'group', group.provider)).join('')}</div>`
          : `<div class="empty">${escapeHTML(group.error || '没有匹配')}</div>`}
      </div>`).join('');
    container.innerHTML = (sections || '<div class="empty">没有结果</div>') + localSection;
    hydrateIcons(container);
  } catch (error) {
    container.innerHTML = `<div class="empty"><b>搜索失败</b>${escapeHTML(error.message)}</div>` + localSection;
  }
}

async function openCollection(kind, id, provider) {
  toast('正在加载…');
  try {
    // 聚合没有对应的详情接口，回落到网易云；其余按卡片标注的平台打开
    let p = provider || (kind === 'toplist' ? state.online.provider : 'netease');
    if (p === 'aggregate') p = kind === 'toplist' ? 'kugou' : 'netease';
    const data = kind === 'toplist'
      ? await api(`/api/toplist?provider=${encodeURIComponent(p)}&id=${encodeURIComponent(id)}`)
      : await api(`/api/playlist?provider=${encodeURIComponent(p)}&id=${encodeURIComponent(id)}`);
    state.collection = data;
    state.collectionRef = { id: String(id), provider: p, kind };
    state.playlistId = null;
    state.remoteId = null;
    renderView();
  } catch (error) {
    toast(error.message);
  }
}

function settingsView() {
  const sync = state.settings.sync;
  const sources = state.settings.sources || {};
  const effects = state.settings.effects || {};
  const folders = state.library.folders.length
    ? state.library.folders.map((folder) => `
        <div class="folder-item">
          <span style="opacity:.5">${icon('folder')}</span>
          <span class="path" title="${escapeHTML(folder)}">${escapeHTML(folder)}</span>
          <button class="row-btn" data-action="remove-folder" data-path="${escapeHTML(folder)}" title="移除">${icon('trash')}</button>
        </div>`).join('')
    : '<div class="hint-line">还没有添加音乐文件夹。支持 mp3 / flac / m4a / wav / ogg，会自动读取内嵌封面与同名 .lrc 歌词。</div>';

  return `
  <div class="settings">
    <div class="panel">
      <h4>外观</h4>
      <p class="desc">整体采用 macOS 风格的液态玻璃。浅色 / 深色可随时切换。</p>
      <div class="theme-pick">
        <button class="theme-btn ${(state.settings.theme !== 'light') ? 'active' : ''}" data-action="set-theme" data-theme="dark">深色</button>
        <button class="theme-btn ${(state.settings.theme === 'light') ? 'active' : ''}" data-action="set-theme" data-theme="light">浅色</button>
      </div>
      <div class="switch-row">
        <div>
          <div style="font-size:13px">渐变背景</div>
          <div style="font-size:11.5px;color:var(--text-faint);margin-top:2px">开启后深色 / 浅色主题都使用彩色渐变；默认关闭为纯色背景</div>
        </div>
        <button class="switch ${state.settings.gradient ? 'on' : ''}" data-action="toggle-gradient" aria-label="渐变背景"></button>
      </div>

      <h4 style="margin-top:18px">灵动岛（音乐胶囊）</h4>
      <p class="desc">刘海贴住屏幕顶边，胶囊悬浮在边缘内侧；鼠标靠近展开，移开自动收起。大屏展开完整控制，小屏只保留核心操作。</p>
      <div class="island-pick-row">
        <span class="island-pick-label">形态</span>
        <button class="island-pick ${state.settings.island?.shape !== 'pill' ? 'active' : ''}" data-action="set-island-shape" data-shape="notch">刘海</button>
        <button class="island-pick ${state.settings.island?.shape === 'pill' ? 'active' : ''}" data-action="set-island-shape" data-shape="pill">胶囊</button>
      </div>
      <div class="island-pick-row">
        <span class="island-pick-label">停靠</span>
        ${['top', 'bottom', 'left', 'right'].map((dock) => `<button class="island-pick ${(state.settings.island?.dock || 'top') === dock ? 'active' : ''}" data-action="set-island-dock" data-dock="${dock}">${{ top: '顶部', bottom: '底部', left: '左侧', right: '右侧' }[dock]}</button>`).join('')}
      </div>
      <div class="field" style="margin-top:10px">
        <label>岛体大小 <span id="island-size-value">${state.settings.island?.size || 100}%</span></label>
        <input id="island-size" type="range" min="80" max="140" step="5" value="${state.settings.island?.size || 100}" />
      </div>
      <div class="switch-row">
        <div>
          <div style="font-size:13px">收起时显示单行歌词</div>
          <div style="font-size:11.5px;color:var(--text-faint);margin-top:2px">不展开也能跟着唱</div>
        </div>
        <button class="switch ${state.settings.island?.lyrics !== false ? 'on' : ''}" data-action="toggle-island-lyrics" aria-label="收起时显示单行歌词"></button>
      </div>
    </div>

    <div class="panel">
      <h4>音乐文件夹</h4>
      <p class="desc">扫描其中的音频文件入库；文件夹里的 cover.jpg 会作为封面，同名 .lrc 会作为歌词。</p>
      ${folders}
      <div class="toolbar" style="margin-top:12px;margin-bottom:0">
        <button class="btn primary" data-action="add-folder">${icon('folder')} 添加文件夹</button>
        <button class="btn" data-action="rescan">${icon('refresh')} 重新扫描</button>
      </div>
    </div>

    <div class="panel">
      <h4>数据同步（WebDAV）</h4>
      <p class="desc">与 iPhone 的「数据同步（WebDAV）」填同一套地址。同步歌单、歌曲与播放进度，两端都能接着播。</p>
      <div class="toolbar" style="margin-bottom:14px">
        <button class="btn" data-preset="jianguo">坚果云</button>
        <button class="btn" data-preset="nextcloud">Nextcloud</button>
        <button class="btn" data-preset="alist">Alist</button>
      </div>
      <div class="field">
        <label>服务器地址</label>
        <input id="sync-url" placeholder="https://dav.jianguoyun.com/dav/" value="${escapeHTML(sync.baseURL)}" />
      </div>
      <div class="field-row">
        <div class="field"><label>用户名</label><input id="sync-user" placeholder="账号或邮箱" value="${escapeHTML(sync.username)}" /></div>
        <div class="field"><label>密码 / 应用密码</label><input id="sync-pass" type="password" placeholder="${sync.hasPassword ? '已保存，留空则不修改' : '第三方应用密码'}" /></div>
      </div>
      <div class="field"><label>远程目录</label><input id="sync-dir" placeholder="/BeansMusic" value="${escapeHTML(sync.directory)}" /></div>
      <div class="switch-row">
        <div>
          <div style="font-size:13px">自动同步</div>
          <div style="font-size:11.5px;color:var(--text-faint);margin-top:2px">启动、播放状态变化 6 秒后、每分钟各同步一次</div>
        </div>
        <button class="switch ${sync.auto ? 'on' : ''}" data-action="toggle-auto" aria-label="自动同步"></button>
      </div>
      <div class="toolbar" style="margin:14px 0 0">
        <button class="btn" data-action="sync-test">测试连接</button>
        <button class="btn primary" data-action="sync-now">${icon('cloud')} 立即同步</button>
      </div>
      <div class="status-line" id="sync-status">
        <span class="dot ${state.sync.lastSyncAt ? 'on' : ''}"></span>
        <span>${syncStatusText()}</span>
      </div>
      <div class="hint-line">
        怎么填：坚果云 → 地址 https://dav.jianguoyun.com/dav/，用户名是坚果云邮箱，密码要去「账户信息 → 安全选项 → 第三方应用管理」生成应用密码。<br />
        夸克网盘没有官方 WebDAV，不能直接填夸克账号；要用夸克需先用 Alist 在常开设备上桥接。
      </div>
    </div>

    <div class="panel">
      <h4>音源与播放特效</h4>
      <p class="desc">酷狗是主音源（付费曲会依次换到酷我 / 网易云 / 自定义脚本）；波点需要本机服务就绪。特效参考 lizi 的舞台可视化，用实时频谱驱动。</p>

      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px">
        <span class="source-state ${state.providerStatus?.kugou?.vip ? 'ok' : (state.providerStatus?.kugou?.loggedIn ? 'warn' : '')}">
          酷狗：${state.providerStatus?.kugou?.loggedIn ? (state.providerStatus.kugou.vip ? '会员已登录' : '已登录（非会员）') : '未登录'}
        </span>
        <span class="source-state ${state.providerStatus?.bodian?.loggedIn ? 'ok' : (state.providerStatus?.bodian?.connected ? 'warn' : '')}">
          波点：${state.providerStatus?.bodian?.loggedIn
            ? '已登录' + (state.providerStatus.bodian.nickname ? '（' + escapeHTML(state.providerStatus.bodian.nickname) + '）' : '')
            : (state.providerStatus?.bodian?.connected ? '波点已连接，未登录' : '未连接')}
        </span>
        <button class="source-btn" data-action="refresh-status">刷新状态</button>
        <button class="source-btn" data-action="kugou-login" style="color:#f2c07a">扫码登录酷狗</button>
        <button class="source-btn" data-action="bodian-login" style="color:#f2c07a">扫码登录波点</button>
      </div>

      <div class="earn-row">
        <div style="flex:1;min-width:0">
          <div style="font-size:13px">波点金币
            <b style="color:#f2c07a">${state.earn?.balance ?? '—'}</b>
            <span style="color:var(--text-faint);font-size:11.5px">（约 ${state.earn?.amount ?? '—'} 元）</span>
          </div>
          <div style="font-size:11.5px;color:var(--text-faint);margin-top:2px">
            ${state.earn?.ok ? `连续签到 ${state.earn.conDay ?? 0} 天 · ${state.earn.todaySign ? '今日已签到' : '今日未签到'}` : (state.earn?.message || '读取中…')}
          </div>
        </div>
        <button class="source-btn" data-action="bodian-sign">立即签到</button>
        <button class="source-btn" data-action="bodian-daily">一键日常</button>
      </div>

      <div class="earn-row">
        <div style="flex:1;min-width:0">
          <div style="font-size:13px">酷狗概念版 VIP</div>
          <div style="font-size:11.5px;color:var(--text-faint);margin-top:2px">
            ${state.kgEarn?.ok
              ? (state.kgEarn.isVip
                ? `会员到 ${state.kgEarn.vipEndTime?.slice(0, 10) || '—'}（${escapeHTML(state.kgEarn.product || 'svip')}）`
                : '账号未开会员')
              : (state.kgEarn?.message || '读取中…')}
          </div>
        </div>
        <button class="source-btn" data-action="kugou-sign">酷狗签到</button>
      </div>

      <div class="field">
        <label>酷狗 Cookie（扫码登录后自动填入）</label>
        <div class="cookie-box">
          <span class="cookie-text">${escapeHTML(maskCookie(sources.kugouCookie))}</span>
          <button class="source-btn" data-action="edit-cookie">更换</button>
        </div>
      </div>
      <div class="field-row">
        <div class="field"><label>波点地址</label><input id="bodian-base" value="${escapeHTML(sources.bodianBaseURL || 'http://127.0.0.1:3213')}" placeholder="http://127.0.0.1:3213" /></div>
        <div class="field"><label>波点 Cookie（可选）</label><input id="bodian-cookie" type="password" placeholder="登录后由波点自行保存" /></div>
      </div>

      <div class="switch-row">
        <div>
          <div style="font-size:13px">跨源同名兜底</div>
          <div style="font-size:11.5px;color:var(--text-faint);margin-top:2px">主源拿不到地址时，按歌名 + 歌手去其它平台找同一首</div>
        </div>
        <button class="switch ${sources.allowCrossSource !== false ? 'on' : ''}" data-action="toggle-cross"></button>
      </div>

      <div class="switch-row">
        <div>
          <div style="font-size:13px">每日自动签到</div>
          <div style="font-size:11.5px;color:var(--text-faint);margin-top:2px">每天 00:00–01:00 之间的随机时间点自动签到，领酷狗概念版 VIP 与波点金币</div>
        </div>
        <button class="switch ${sources.autoCheckin !== false ? 'on' : ''}" data-action="toggle-autocheckin"></button>
      </div>

      <div class="toolbar" style="margin:14px 0 0">
        <button class="btn primary" data-action="save-sources">保存音源设置</button>
      </div>

      <div style="margin-top:20px;padding-top:16px;border-top:1px solid var(--border)">
        <div style="font-size:13px;font-weight:500;margin-bottom:2px">默认音质</div>
        <div style="font-size:11.5px;color:var(--text-faint);margin-bottom:8px">
          新播放的歌曲优先用这一档；该档不可用时自动逐级降级（无损 → 320k → 128k）
        </div>
        <div class="fx-grid">
          ${[['128k', '标准 128k'], ['320k', '高品质 320k'], ['flac', '无损 FLAC'], ['wav', 'WAV']].map(([id, name]) => `
            <button class="fx-chip ${(state.settings.quality || '128k') === id ? 'active' : ''}" data-action="set-quality" data-quality="${id}">${name}</button>`).join('')}
        </div>
        <div class="switch-row" style="margin-top:12px">
          <div>
            <div style="font-size:13px">音质自动降级</div>
            <div style="font-size:11.5px;color:var(--text-faint);margin-top:2px">所选音质拿不到地址时，自动换低一档重试，而不是直接播放失败</div>
          </div>
          <button class="switch ${sources.autoDowngrade !== false ? 'on' : ''}" data-action="toggle-downgrade"></button>
        </div>
      </div>

      <div style="margin-top:20px;padding-top:16px;border-top:1px solid var(--border)">
        <div style="font-size:13px;font-weight:500;margin-bottom:2px">播放特效</div>
        <div style="font-size:11.5px;color:var(--text-faint)">在播放页底部也能随时切换</div>
        <div class="fx-grid" id="fx-grid">
          ${[['off', '关闭'], ['aurora', '极光'], ['bars', '频谱'], ['wave', '波形'], ['stars', '星海'], ['ember', '火星'], ['snow', '落雪']].map(([id, name]) => `
            <button class="fx-chip ${(effects.enabled === false ? 'off' : effects.mode) === id ? 'active' : ''}" data-action="set-fx" data-fx="${id}">${name}</button>`).join('')}
        </div>
        <div class="field" style="margin-top:14px">
          <label>强度 <span id="fx-value">${Math.round((effects.intensity ?? 0.62) * 100)}%</span></label>
          <input id="fx-intensity" type="range" min="10" max="100" value="${Math.round((effects.intensity ?? 0.62) * 100)}" />
        </div>
      </div>
    </div>

    <div class="panel">
      <h4>多音源管理</h4>
      <p class="desc">LX Music 风格脚本音源，按列表顺序依次尝试（越靠前越优先）。官方解析失败时自动兜底，脚本只负责 musicUrl，搜索与歌单仍走平台官方接口。</p>
      <div>
        ${state.sources.length ? state.sources.map((source, idx) => `
          <div class="folder-item source-item">
            <span class="source-order">${idx + 1}</span>
            <span class="dot ${source.enabled ? 'on' : ''}"></span>
            <span class="path" title="${escapeHTML(source.name)}">
              ${escapeHTML(source.name)}
              <span style="color:var(--text-faint);font-size:11px">
                ${escapeHTML(source.platform)} · ${escapeHTML(source.quality || '128k')}${source.version ? ' · v' + escapeHTML(source.version) : ''}${source.updatedAt ? ' · ' + new Date(source.updatedAt).toLocaleDateString('zh-CN') : ''}
              </span>
            </span>
            <button class="source-btn" data-action="source-move" data-id="${source.id}" data-direction="up" title="上移">↑</button>
            <button class="source-btn" data-action="source-move" data-id="${source.id}" data-direction="down" title="下移">↓</button>
            ${source.updateURL ? `<button class="source-btn" data-action="source-check" data-id="${source.id}" title="从更新地址检查更新">更新</button>` : ''}
            <button class="source-btn" data-action="source-toggle" data-id="${source.id}">${source.enabled ? '停用' : '启用'}</button>
            <button class="source-btn" data-action="source-test" data-id="${source.id}">测试</button>
            <button class="row-btn" data-action="source-delete" data-id="${source.id}" title="删除">${icon('trash')}</button>
          </div>`).join('') : '<div class="hint-line">还没有音源。粘贴一个 LX 脚本即可为 QQ / 酷狗 / 咪咕等平台补齐播放地址。</div>'}
      </div>
      ${state.sources.length ? `<div class="toolbar" style="margin:10px 0 0">
        <button class="btn" data-action="source-check-all">全部检查更新</button>
        <button class="btn" data-action="source-export">导出音源</button>
        <button class="btn" data-action="source-import">批量导入</button>
      </div>` : ''}
      <div class="switch-row" style="margin-top:10px">
        <div>
          <div style="font-size:13px">音源自动更新</div>
          <div style="font-size:11.5px;color:var(--text-faint);margin-top:2px">启动后与每 6 小时检查更新地址，脚本有变动就自动替换（与 iOS 端一致）</div>
        </div>
        <button class="switch ${sources.autoUpdateSources !== false ? 'on' : ''}" data-action="toggle-auto-update"></button>
      </div>
      <div class="field" style="margin-top:12px"><label>音源名称</label><input id="source-name" placeholder="例如：GD Studio 音源" /></div>
      <div class="field"><label>脚本内容</label><textarea id="source-script" placeholder="粘贴 LX Music / BakaMusic 的 JS 音源脚本"></textarea></div>
      <div class="toolbar" style="margin-bottom:0">
        <button class="btn primary" data-action="source-add">导入脚本</button>
        <button class="btn" data-action="source-import-url">从链接导入</button>
      </div>
      <div class="hint-line">脚本在本地沙箱中执行，只能通过 lx.request 访问网络，不能读写文件。</div>
    </div>

    <div class="panel">
      <h4>关于</h4>
      <p class="desc">Z music 桌面端 · 本地曲库 + 沉浸式播放 + WebDAV 跨端同步。数据保存在 %APPDATA%\\BeansMusic。</p>
      <div class="hint-line">快捷键：空格 播放/暂停 · ← → 快退/快进 5 秒 · Esc 收起播放页</div>
    </div>
  </div>`;
}

function syncStatusText() {
  const sync = state.sync || {};
  if (!state.settings.sync.baseURL) return '未配置';
  if (sync.syncing) return '正在同步…';
  if (sync.lastError) return '同步失败：' + sync.lastError;
  if (sync.lastSyncAt) {
    const time = new Date(sync.lastSyncAt);
    return `上次同步 ${time.toLocaleString('zh-CN', { hour12: false })} · ${state.library.remotePlaylists.length} 个歌单`;
  }
  return '已配置，尚未同步';
}

// ---------- 交互 ----------

function onViewClick(event) {
  const preset = event.target.closest('[data-preset]');
  if (preset) {
    const map = {
      jianguo: 'https://dav.jianguoyun.com/dav/',
      nextcloud: 'https://你的域名/remote.php/dav/files/用户名',
      alist: 'http://192.168.1.10:5244/dav'
    };
    const input = document.getElementById('sync-url');
    if (input) {
      input.value = map[preset.dataset.preset];
      toast('已填入模板，请改成你的地址');
    }
    return;
  }

  const target = event.target.closest('[data-action]');
  if (!target) return;
  const action = target.dataset.action;

  if (action === 'pick-provider') {
    switchHomeProvider(target.dataset.provider || 'aggregate');
    return;
  }

  if (action === 'pick-playlist-provider') {
    state.playlistProvider = target.dataset.provider || 'aggregate';
    state.playlistCat = '全部';
    state.playlistCats = state.playlistCatsCache?.[state.playlistProvider] || [];
    const key = `${state.playlistProvider}:${state.playlistCat}`;
    state.onlinePlaylists = state.playlistCache[key] || [];
    renderView();
    if (!state.playlistCats.length) loadPlaylistCats();
    if (!state.onlinePlaylists.length) loadOnlinePlaylists();
    return;
  }

  if (action === 'search-provider') {
    state.searchProvider = target.dataset.provider || 'all';
    renderView();
    const input = document.getElementById('search-input');
    if (input) input.focus();
    if (state.query.trim() && state.searchProvider !== 'local') runSearch();
    return;
  }

  if (action === 'hot-search-word') {
    state.query = target.dataset.word || '';
    const input = document.getElementById('search-input');
    if (input) input.value = state.query;
    runSearch();
    return;
  }

  if (action === 'pick-playlist-cat') {
    state.playlistCat = target.dataset.cat || '全部';
    const key = `${state.playlistProvider}:${state.playlistCat}`;
    state.onlinePlaylists = state.playlistCache[key] || [];
    renderView();
    if (!state.onlinePlaylists.length) loadOnlinePlaylists();
    return;
  }

  if (action === 'play-online') {
    const list = target.dataset.list;
    const index = Number(target.dataset.index) || 0;
    let songs = [];
    if (list === 'daily') songs = state.online.daily || [];
    else if (list === 'collection') songs = state.collection?.songs || [];
    else if (list === 'imported') {
      const playlist = (state.library.playlists || []).find((item) => item.id === target.dataset.group);
      songs = playlist?.remoteSongs || [];
    } else {
      const group = state.searchGroups.find((item) => item.provider === target.dataset.group);
      songs = group?.songs || [];
    }
    if (songs.length) player.playQueue(onlineItems(songs), index);
    else toast('没有可播放的歌曲');
    return;
  }

  if (action === 'play-daily') {
    const songs = state.online.daily || [];
    if (songs.length) player.playQueue(onlineItems(songs), 0);
    else toast('每日推荐还没加载出来');
    return;
  }

  if (action === 'play-collection') {
    const songs = state.collection?.songs || [];
    if (songs.length) player.playQueue(onlineItems(songs), 0);
    return;
  }

  if (action === 'open-toplist') {
    openCollection('toplist', target.dataset.id, target.dataset.provider || state.online.provider);
    return;
  }

  if (action === 'open-online-playlist') {
    const kind = target.dataset.kind === 'toplist' ? 'toplist' : 'playlist';
    const provider = target.dataset.provider || (state.view === 'playlists' ? state.playlistProvider : 'netease');
    openCollection(kind, target.dataset.id, provider);
    return;
  }

  if (action === 'go-search') {
    state.view = 'search';
    renderAll();
    return;
  }

  if (action === 'back-home') {
    state.collection = null;
    state.view = 'home';
    renderAll();
    return;
  }

  if (action === 'play-local') {
    const id = target.dataset.id;
    const list = currentLocalList();
    const index = Math.max(0, list.findIndex((track) => track.id === id));
    playLocalList(list, index);
    return;
  }

  if (action === 'play-remote') {
    const playlist = (state.library.remotePlaylists || []).find((item) => item.id === target.dataset.playlist);
    if (!playlist) return;
    const songs = playlist.songs || [];
    const index = Number(target.dataset.index) || 0;
    player.playQueue(remoteItems(songs), index);
    return;
  }

  if (action === 'fav') {
    event.stopPropagation();
    const track = trackById(target.dataset.id);
    toggleFavorite({ kind: 'local', track }, () => player.render());
    return;
  }

  if (action === 'add-to') {
    event.stopPropagation();
    showAddToPlaylist(target.dataset.id);
    return;
  }

  if (action === 'remove-from') {
    event.stopPropagation();
    removeFromPlaylist(target.dataset.playlist, target.dataset.id);
    return;
  }

  if (action === 'open-remote') {
    state.remoteId = target.dataset.id;
    state.playlistId = null;
    renderAll();
    return;
  }

  if (action === 'resume-remote') {
    const playback = state.library.remotePlayback;
    if (playback?.song) player.playQueue(remoteItems([playback.song]), 0, playback.position);
    return;
  }

  if (action === 'toggle-favorites') {
    state.favoritesOnly = !state.favoritesOnly;
    renderView();
    return;
  }

  if (action === 'add-folder') return addFolder();
  if (action === 'rescan') return rescan();
  if (action === 'remove-folder') return removeFolder(target.dataset.path);

  if (action === 'playlist-play') {
    const playlist = state.library.playlists.find((item) => item.id === state.playlistId);
    if (playlist) {
      const tracks = playlist.trackIds.map(trackById).filter(Boolean);
      playLocalList(tracks, 0);
    }
    return;
  }
  if (action === 'playlist-rename') return renamePlaylist();
  if (action === 'playlist-delete') return deletePlaylist();
  if (action === 'remote-play') {
    const playlist = (state.library.remotePlaylists || []).find((item) => item.id === state.remoteId);
    if (playlist) player.playQueue(remoteItems(playlist.songs || []), 0);
    return;
  }

  if (action === 'save-sources') return saveSourceSettings();
  if (action === 'toggle-cross') return toggleCrossSource();
  if (action === 'toggle-autocheckin') return toggleAutoCheckin();
  if (action === 'set-theme') return setTheme(target.dataset.theme);
  if (action === 'toggle-gradient') return toggleGradient();
  if (action === 'set-island-shape') return setIslandOption('shape', target.dataset.shape);
  if (action === 'set-island-dock') return setIslandOption('dock', target.dataset.dock);
  if (action === 'toggle-island-lyrics') return setIslandOption('lyrics', !(state.settings.island?.lyrics !== false));
  if (action === 'set-fx') return applyEffectChip(target.dataset.fx);
  if (action === 'refresh-status') return refreshProviderStatus();
  if (action === 'kugou-login') return showKugouLogin('kugou');
  if (action === 'edit-cookie') return editKugouCookie();
  if (action === 'kugou-sign') return runKugouSign();
  if (action === 'bodian-sign') return runBodianSign();
  if (action === 'bodian-daily') return runBodianDaily();
  if (action === 'bodian-login') return showKugouLogin('bodian');

  if (action === 'source-add') return addSourceFromForm();
  if (action === 'source-import-url') return importSourceFromURL();
  if (action === 'source-toggle') return toggleSource(target.dataset.id);
  if (action === 'source-delete') return deleteSource(target.dataset.id);
  if (action === 'source-test') return testSource(target.dataset.id);
  if (action === 'fav-playlist') {
    event.stopPropagation();
    return toggleFavoritePlaylist({
      id: target.dataset.id,
      source: target.dataset.provider,
      name: target.dataset.name,
      coverURL: target.dataset.cover,
      kind: target.dataset.kind
    });
  }
  if (action === 'fav-collection') return favoriteCurrentCollection();
  if (action === 'play-collection') {
    const songs = state.collection?.songs || [];
    if (songs.length) player.playQueue(onlineItems(songs), 0);
    else toast('这个歌单是空的');
    return;
  }
  if (action === 'play-local-playlist') {
    const playlist = (state.library.playlists || []).find((item) => item.id === target.dataset.id);
    if (!playlist) return;
    const local = (playlist.trackIds || []).map(trackById).filter(Boolean);
    const items = [...localItems(local), ...(playlist.remoteSongs || []).map((song) => ({ kind: 'online', song }))];
    if (items.length) player.playQueue(items, 0);
    else toast('歌单是空的');
    return;
  }
  if (action === 'lib-tab') {
    state.libTab = target.dataset.tab || 'fav-songs';
    state.query = '';
    renderView();
    return;
  }
  if (action === 'play-fav-songs') return playFavoriteSongs();
  if (action === 'play-fav-remote') return playRemoteFavorite(Number(target.dataset.index));
  if (action === 'unfav-remote') return unfavoriteRemote(Number(target.dataset.index));
  if (action === 'unfav-playlist') {
    event.stopPropagation();
    return toggleFavoritePlaylist({
      id: target.dataset.id,
      source: target.dataset.provider,
      name: target.dataset.name || ''
    });
  }
  if (action === 'open-fav-playlist') return openCollection(target.dataset.kind || 'playlist', target.dataset.id, target.dataset.provider);
  if (action === 'import-playlist') return importPlaylistFromLink();
  if (action === 'refresh-fav-playlists') { toast('已刷新'); return renderView(); }
  if (action === 'new-playlist') return createLocalPlaylist();
  if (action === 'rename-playlist') { event.stopPropagation(); return renameLocalPlaylist(target.dataset.id); }
  if (action === 'delete-playlist') { event.stopPropagation(); return deleteLocalPlaylist(target.dataset.id); }
  if (action === 'open-local-playlist') return openLocalPlaylist(target.dataset.id);
  if (action === 'lib-remove-track') return removeFromLibrary(target.dataset.id);
  if (action === 'set-quality') return setDefaultQuality(target.dataset.quality);
  if (action === 'toggle-downgrade') return toggleSetting('autoDowngrade', state.settings.sources?.autoDowngrade !== false);
  if (action === 'toggle-auto-update') return toggleSetting('autoUpdateSources', state.settings.sources?.autoUpdateSources !== false);
  if (action === 'source-check') return checkSourceUpdate(target.dataset.id);
  if (action === 'source-check-all') return checkAllSourceUpdates();
  if (action === 'source-move') return moveSource(target.dataset.id, target.dataset.direction);
  if (action === 'source-export') return exportSources();
  if (action === 'source-import') return importSources();

  if (action === 'toggle-auto') return toggleAuto();
  if (action === 'sync-test') return testSync();
  if (action === 'sync-now') return syncNow();
}

function filterLibraryRows(value) {
  const query = String(value || '').trim().toLowerCase();
  for (const row of document.querySelectorAll('#view .track-row[data-action="play-local"]')) {
    const text = row.textContent.toLowerCase();
    row.style.display = !query || text.includes(query) ? '' : 'none';
  }
}

function currentLocalList() {
  let tracks = [...state.library.tracks];
  if (state.favoritesOnly) tracks = tracks.filter((track) => state.library.favorites.includes(track.id));
  if (state.playlistId) {
    const playlist = state.library.playlists.find((item) => item.id === state.playlistId);
    if (playlist) tracks = playlist.trackIds.map(trackById).filter(Boolean);
  }
  if (state.query.trim()) {
    const query = state.query.trim().toLowerCase();
    tracks = tracks.filter((track) => [track.title, track.artist, track.album].some((value) => String(value || '').toLowerCase().includes(query)));
  }
  return tracks;
}

function showAddToPlaylist(trackId) {
  if (!state.library.playlists.length) {
    toast('先创建一个歌单');
    return;
  }
  const root = document.getElementById('modal-root');
  root.innerHTML = `
    <div class="modal-mask">
      <div class="modal">
        <h3>加入歌单</h3>
        <div style="display:flex;flex-direction:column;gap:6px;max-height:300px;overflow:auto">
          ${state.library.playlists.map((playlist) => `
            <button class="btn" style="justify-content:flex-start" data-pick="${playlist.id}">${icon('list')} ${escapeHTML(playlist.name)}<span style="margin-left:auto;color:var(--text-faint);font-size:11px">${playlist.trackIds.length}</span></button>`).join('')}
        </div>
        <div class="actions"><button class="btn ghost" data-close="1">取消</button></div>
      </div>
    </div>`;
  hydrateIcons(root);
  root.onclick = async (event) => {
    if (event.target.dataset.close || event.target.classList.contains('modal-mask')) {
      root.innerHTML = '';
      return;
    }
    const pick = event.target.closest('[data-pick]');
    if (!pick) return;
    await api(`/api/playlists/${pick.dataset.pick}/tracks`, { method: 'POST', body: { trackId } });
    root.innerHTML = '';
    await reloadState();
    toast('已加入歌单');
  };
}

async function removeFromPlaylist(playlistId, trackId) {
  await api(`/api/playlists/${playlistId}/tracks/${trackId}`, { method: 'DELETE' });
  await reloadState();
}

function promptText(title, placeholder, value) {
  return new Promise((resolve) => {
    const root = document.getElementById('modal-root');
    root.innerHTML = `
      <div class="modal-mask">
        <div class="modal">
          <h3>${escapeHTML(title)}</h3>
          <div class="field"><input id="prompt-input" placeholder="${escapeHTML(placeholder)}" value="${escapeHTML(value || '')}" /></div>
          <div class="actions">
            <button class="btn ghost" data-cancel="1">取消</button>
            <button class="btn primary" data-ok="1">确定</button>
          </div>
        </div>
      </div>`;
    const input = root.querySelector('#prompt-input');
    input.focus();
    input.select();
    const finish = (result) => {
      root.innerHTML = '';
      resolve(result);
    };
    root.onclick = (event) => {
      if (event.target.dataset.cancel || event.target.classList.contains('modal-mask')) finish('');
      if (event.target.dataset.ok) finish(input.value.trim());
    };
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') finish(input.value.trim());
      if (event.key === 'Escape') finish('');
    });
  });
}

async function renamePlaylist() {
  const playlist = state.library.playlists.find((item) => item.id === state.playlistId);
  if (!playlist) return;
  const name = await promptText('重命名歌单', '歌单名称', playlist.name);
  if (!name) return;
  await api('/api/playlists/' + playlist.id, { method: 'PATCH', body: { name } });
  await reloadState();
}

async function deletePlaylist() {
  const playlist = state.library.playlists.find((item) => item.id === state.playlistId);
  if (!playlist) return;
  const ok = await confirmDialog(`删除歌单「${playlist.name}」？`, '只删除歌单，不会删除本地歌曲文件。');
  if (!ok) return;
  await api('/api/playlists/' + playlist.id, { method: 'DELETE' });
  state.playlistId = null;
  state.view = 'library';
  await reloadState();
  toast('歌单已删除');
}

function confirmDialog(title, description) {
  return new Promise((resolve) => {
    const root = document.getElementById('modal-root');
    root.innerHTML = `
      <div class="modal-mask">
        <div class="modal">
          <h3>${escapeHTML(title)}</h3>
          <p class="desc" style="margin:0">${escapeHTML(description)}</p>
          <div class="actions">
            <button class="btn ghost" data-cancel="1">取消</button>
            <button class="btn danger" data-ok="1">删除</button>
          </div>
        </div>
      </div>`;
    root.onclick = (event) => {
      if (event.target.dataset.cancel || event.target.classList.contains('modal-mask')) {
        root.innerHTML = '';
        resolve(false);
      }
      if (event.target.dataset.ok) {
        root.innerHTML = '';
        resolve(true);
      }
    };
  });
}

async function addFolder() {
  try {
    toast('请在弹窗中选择音乐文件夹…');
    const result = await api('/api/folders', { method: 'POST', body: { pick: true } });
    if (!result.ok) {
      toast(result.message || '未选择文件夹');
      return;
    }
    await reloadState();
    toast(`已入库 ${result.count} 首歌曲`);
  } catch (error) {
    toast(error.message);
  }
}

async function rescan() {
  toast('正在扫描…');
  try {
    const result = await api('/api/scan', { method: 'POST' });
    await reloadState();
    toast(`扫描完成，共 ${result.count} 首`);
  } catch (error) {
    toast(error.message);
  }
}

async function removeFolder(path) {
  await api('/api/folders', { method: 'DELETE', body: { path } });
  await reloadState();
  toast('已移除文件夹');
}

function collectSyncFields() {
  const body = {
    sync: {
      baseURL: document.getElementById('sync-url')?.value || '',
      username: document.getElementById('sync-user')?.value || '',
      directory: document.getElementById('sync-dir')?.value || '/BeansMusic'
    }
  };
  const password = document.getElementById('sync-pass')?.value;
  if (password) body.sync.password = password;
  return body;
}

/** 扫码登录：官方二维码 + 2 秒轮询，成功后自动写 Cookie */
function showKugouLogin(platform = 'kugou') {
  const isBodian = platform === 'bodian';
  const platformLabel = isBodian ? '波点' : '酷狗';
  const title = `扫码登录${platformLabel}`;
  const hint = isBodian
    ? '波点需要本机服务就绪，二维码由波点提供；扫码确认后自动保存登录态。'
    : '用酷狗 App 或微信扫一扫，在手机上点确认。登录后会员曲可直接播放。';
  const root = document.getElementById('modal-root');
  let timer = null;
  let key = '';

  const stop = () => {
    if (timer) clearInterval(timer);
    timer = null;
  };

  const close = () => {
    stop();
    void cancelPending();
    root.innerHTML = '';
  };

  /** 关闭/刷新时清掉波点里挂着的待扫码会话，避免反复刷新后达到上限 */
  async function cancelPending() {
    if (!isBodian || !key) return;
    const oldKey = key;
    key = '';
    try {
      await api(`/api/bodian/login/qr/cancel?key=${encodeURIComponent(oldKey)}`, { method: 'POST' });
    } catch {
      // 波点服务已退出时忽略
    }
  }

  const render = (image, status) => {
    root.innerHTML = `
      <div class="modal-mask">
        <div class="modal qr-modal">
          <h3>${title}</h3>
          <p class="qr-hint">${hint}</p>
          <div class="qr-box">
            ${image
              ? `<img src="${image}" alt="${platformLabel}登录二维码" />`
              : '<div class="qr-loading">二维码生成中…</div>'}
          </div>
          <div class="qr-status" id="qr-state">${escapeHTML(status || '等待扫码')}</div>
          <div class="actions">
            <button class="btn ghost" data-qr-close="1">关闭</button>
            <button class="btn" data-qr-refresh="1">刷新二维码</button>
          </div>
        </div>
      </div>`;
    root.querySelector('[data-qr-close]').onclick = close;
    root.querySelector('[data-qr-refresh]').onclick = () => start();
    root.onclick = (event) => {
      if (event.target.classList.contains('modal-mask')) close();
    };
  };

  const setStatus = (text) => {
    const node = document.getElementById('qr-state');
    if (node) node.textContent = text;
    const box = root.querySelector('.qr-box');
    if (box) box.classList.toggle('expired', /过期/.test(text));
  };

  async function start() {
    stop();
    await cancelPending();
    render('', '正在生成二维码…');
    try {
      const data = isBodian
        ? await api('/api/bodian/login/qr')
        : await api('/api/kugou/login/qr', { method: 'POST' });
      if (!data.ok) throw new Error(data.message || '生成失败');
      key = data.key;
      render(data.image, '等待扫码');
      const startedAt = Date.now();
      timer = setInterval(async () => {
        if (Date.now() - startedAt > 175000) {
          stop();
          setStatus('二维码已过期，请点刷新');
          return;
        }
        try {
          const result = await api(`/api/${isBodian ? 'bodian' : 'kugou'}/login/qr/check?key=${encodeURIComponent(key)}`);
          if (result.status === 4) {
            stop();
            setStatus('登录成功');
            await reloadState();
            await loadProviderStatus();
            toast(result.vip ? '酷狗会员已登录，会员曲可直接播放' : (isBodian ? '波点已登录' : '酷狗已登录'));
            setTimeout(close, 900);
            return;
          }
          setStatus(result.message || '等待扫码');
        } catch {
          // 轮询失败不打断，等下一次
        }
      }, 2000);
    } catch (error) {
      setStatus('生成失败：' + error.message);
      toast(`${platformLabel}二维码生成失败：${error.message}`);
    }
  }

  start();
}

/** Cookie 里 token/vip_token 只显示前 4 位，避免截图泄露 */
function maskCookie(cookie) {
  if (!cookie) return '未登录';
  return String(cookie)
    .split(';')
    .map((part) => {
      const [key, ...rest] = part.trim().split('=');
      const value = rest.join('=');
      if (/token/i.test(key) && value) return `${key}=${value.slice(0, 4)}${'•'.repeat(8)}`;
      return `${key}=${value}`;
    })
    .join('; ');
}

async function loadKugouEarn() {
  try {
    state.kgEarn = await api('/api/kugou/earn/status');
    if (state.view === 'settings') scheduleViewRefresh();
  } catch {
    state.kgEarn = { ok: false, message: '读取失败' };
  }
}

async function runKugouSign() {
  toast('正在签到酷狗…');
  try {
    const result = await api('/api/kugou/earn/sign', { method: 'POST' });
    const dayMsg = result.day?.message || (result.day?.ok ? '签到成功' : '签到失败');
    const listenMsg = result.listen?.message || '';
    toast([dayMsg, listenMsg].filter(Boolean).join('；') || '已执行');
    await loadKugouEarn();
    await loadProviderStatus();
  } catch (error) {
    toast('签到失败：' + error.message);
  }
}

async function loadEarnStatus() {
  try {
    state.earn = await api('/api/bodian/earn/status');
    if (state.view === 'settings') scheduleViewRefresh();
  } catch {
    state.earn = { ok: false, message: '读取失败' };
  }
}

async function editKugouCookie() {
  const value = await promptText('粘贴新的酷狗 Cookie', 'token=…; userid=…', '');
  if (!value) return;
  try {
    await api('/api/settings', { method: 'PUT', body: { sources: { kugouCookie: value } } });
    await reloadState();
    await loadProviderStatus();
    toast('酷狗 Cookie 已更新');
  } catch (error) {
    toast('保存失败：' + error.message);
  }
}

async function runBodianSign() {
  toast('正在签到…');
  try {
    const result = await api('/api/bodian/earn/sign', { method: 'POST' });
    toast(result.message || (result.ok ? '签到成功' : '签到失败'));
    await loadEarnStatus();
  } catch (error) {
    toast('签到失败：' + error.message);
  }
}

async function runBodianDaily() {
  toast('正在执行日常任务，约需 20 秒…');
  try {
    const result = await api('/api/bodian/earn/daily', { method: 'POST' });
    if (Array.isArray(result.steps)) {
      const ok = result.steps.filter((step) => step.ok).map((step) => `${step.name} ${step.message}`).join('；');
      toast(ok || '任务已执行');
    } else {
      toast(result.message || '任务已执行');
    }
    await loadEarnStatus();
  } catch (error) {
    toast('执行失败：' + error.message);
  }
}

async function saveSourceSettings() {
  const patch = {
    bodianBaseURL: document.getElementById('bodian-base')?.value || '',
    bodianCookie: document.getElementById('bodian-cookie')?.value || ''
  };
  try {
    await api('/api/settings', { method: 'PUT', body: { sources: patch } });
    await reloadState();
    await loadProviderStatus();
    toast('音源设置已保存');
  } catch (error) {
    toast('保存失败：' + error.message);
  }
}

async function setTheme(theme) {
  if (theme !== 'dark' && theme !== 'light') return;
  state.settings.theme = theme;
  applyTheme(theme);
  await saveSettings({ theme }).catch(() => {});
  renderView();
}

function applyTheme(theme) {
  document.body.classList.toggle('light', theme === 'light');
  try { localStorage.setItem('z-theme', theme === 'light' ? 'light' : 'dark'); } catch { /* ignore */ }
}

function applyGradient(enabled) {
  document.body.classList.toggle('gradient', Boolean(enabled));
  try { localStorage.setItem('z-gradient', enabled ? '1' : '0'); } catch { /* ignore */ }
}

async function toggleGradient() {
  const next = !state.settings.gradient;
  state.settings.gradient = next;
  applyGradient(next);
  renderView();
  await saveSettings({ gradient: next }).catch(() => {});
}

/* ---------------- 灵动岛：刘海 / 胶囊，靠近展开、移开收起 ---------------- */
const ISLAND_DEFAULTS = { shape: 'notch', dock: 'top', size: 100, lyrics: true };
let islandExpanded = false;
let islandPinned = false;
let islandTimer = null;

function islandConfig() {
  return { ...ISLAND_DEFAULTS, ...(state.settings.island || {}) };
}

function applyIslandAppearance() {
  const config = islandConfig();
  document.body.classList.toggle('island-notch', config.shape === 'notch');
  document.body.classList.toggle('island-pill', config.shape === 'pill');
  for (const dock of ['top', 'bottom', 'left', 'right']) document.body.classList.toggle(`island-dock-${dock}`, config.dock === dock);
  document.body.classList.toggle('island-lyrics', config.lyrics);
  const wide = (window.screen?.width || 1280) >= 1440;
  document.body.classList.toggle('island-wide', wide);
  document.body.classList.toggle('island-small', !wide);
  document.documentElement.style.setProperty('--island-scale', String(config.size / 100));
  requestAnimationFrame(applyIslandShape);
}

/** 参考岛仔的收起/展开几何：收起小条，展开面板；大屏更宽、小屏紧凑 */
function islandMetrics(expanded) {
  const config = islandConfig();
  const scale = config.size / 100;
  const wide = document.body.classList.contains('island-wide');
  const length = Math.round((expanded ? (wide ? 440 : 380) : (wide ? 340 : 300)) * scale);
  const depth = Math.round((expanded ? (wide ? 190 : 168) : (wide ? 74 : 66)) * scale);
  // 刘海肩部要向外翻出屏幕 17.6px，窗口左右各留一段透明画布
  const pad = config.shape === 'notch' && config.dock !== 'left' && config.dock !== 'right'
    ? Math.ceil(18 * scale) : 0;
  document.documentElement.style.setProperty('--island-pad', pad + 'px');
  return { width: length + pad * 2, height: depth, dock: config.dock, expanded };
}

/**
 * 直接照搬岛仔 src/shape.rs 的轮廓：肩部 (1-t)^2.4 外翻 + 底部大圆角采样。
 * rows 的采样点数固定，收起/展开时 clip-path 可以平滑形变。
 */
function islandPolygon(shape, along, depth, dock, pad = 0) {
  const scale = islandConfig().size / 100;
  const rows = [];
  if (shape === 'pill') {
    const r = Math.min(depth, along) / 2;
    const n = 10;
    // 顺时针：上边 → 右上角 → 右边 → 右下角 → 下边 → 左下角 → 左边 → 左上角
    rows.push([0, r]);
    for (let i = 1; i <= n; i++) {
      const a = -Math.PI / 2 + (i / n) * (Math.PI / 2);
      rows.push([along - r + r * Math.cos(a), r + r * Math.sin(a)]);
    }
    rows.push([along, depth - r]);
    for (let i = 1; i <= n; i++) {
      const a = (i / n) * (Math.PI / 2);
      rows.push([along - r + r * Math.cos(a), depth - r + r * Math.sin(a)]);
    }
    rows.push([r, depth]);
    for (let i = 1; i <= n; i++) {
      const a = Math.PI / 2 + (i / n) * (Math.PI / 2);
      rows.push([r + r * Math.cos(a), depth - r + r * Math.sin(a)]);
    }
    rows.push([0, r]);
    for (let i = 1; i <= n; i++) {
      const a = Math.PI + (i / n) * (Math.PI / 2);
      rows.push([r + r * Math.cos(a), r + r * Math.sin(a)]);
    }
    return rows;
  }
  // 刘海：先按「贴顶」坐标生成，再按停靠边映射到窗口局部坐标
  const flare = 17.6 * scale;
  const flareH = 16 * scale;
  const radius = Math.min(33 * scale, depth / 2, along / 2);
  for (let i = 0; i <= 14; i++) {
    const t = i / 14;
    const wing = flare * Math.pow(1 - t, 2.4);
    rows.push([flareH * t, -wing, along + wing]);
  }
  if (depth - radius > flareH) rows.push([depth - radius, 0, along]);
  for (let i = 1; i <= 20; i++) {
    const a = (i / 20) * (Math.PI / 2);
    rows.push([depth - radius + radius * Math.sin(a), radius - radius * Math.cos(a), along - radius + radius * Math.cos(a)]);
  }
  const points = [];
  for (const [y, , right] of rows) points.push([right, y]);
  for (let i = rows.length - 1; i >= 0; i--) points.push([rows[i][1], rows[i][0]]);
  const mapped = points.map(([x, y]) => {
    if (dock === 'bottom') return [x + pad, depth - y];
    if (dock === 'left') return [y, x + pad];
    if (dock === 'right') return [depth - y, x + pad];
    return [x + pad, y];
  });
  return mapped;
}

function applyIslandShape() {
  const bar = document.getElementById('player-bar');
  if (!bar) return;
  const config = islandConfig();
  const side = config.dock === 'left' || config.dock === 'right';
  const rect = bar.getBoundingClientRect();
  const pad = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--island-pad')) || 0;
  const along = Math.max(1, side ? rect.height : rect.width - pad * 2);
  const depth = Math.max(1, side ? rect.width - pad * 2 : rect.height);
  const points = islandPolygon(config.shape, along, depth, config.dock, side ? 0 : pad);
  bar.style.clipPath = `polygon(${points.map(([x, y]) => `${x.toFixed(1)}px ${y.toFixed(1)}px`).join(',')})`;
}

function applyIslandLayout(expanded) {
  window.desktop?.islandLayout?.(islandMetrics(expanded));
}

function setIslandExpanded(expanded) {
  if (!document.body.classList.contains('mini')) return;
  islandExpanded = expanded;
  document.body.classList.toggle('island-expanded', expanded);
  applyIslandLayout(expanded);
  requestAnimationFrame(applyIslandShape);
}

function initIsland() {
  // 预览用：?island=expanded 直接展开，?shape=pill/notch 覆盖形态，?dock=top/bottom 覆盖停靠
  const params = new URLSearchParams(location.search);
  const shape = params.get('shape');
  const dock = params.get('dock');
  if (shape === 'pill' || shape === 'notch') state.settings.island = { ...islandConfig(), shape };
  if (['top', 'bottom', 'left', 'right'].includes(dock)) state.settings.island = { ...islandConfig(), dock };
  applyIslandAppearance();
  if (params.get('wide') === '1') {
    document.body.classList.add('island-wide');
    document.body.classList.remove('island-small');
  }
  if (params.get('island') === 'expanded') setTimeout(() => setIslandExpanded(true), 80);
  const bar = document.getElementById('player-bar');
  if (!bar) return;
  bar.addEventListener('mouseenter', () => {
    clearTimeout(islandTimer);
    if (islandPinned) return;
    islandTimer = setTimeout(() => setIslandExpanded(true), 120);
  });
  bar.addEventListener('mouseleave', () => {
    clearTimeout(islandTimer);
    if (islandPinned) return;
    islandTimer = setTimeout(() => {
      const menuOpen = [...bar.querySelectorAll('.pb-menu')].some((menu) => menu.classList.contains('open'));
      if (!menuOpen && !document.getElementById('modal-root')?.innerHTML) setIslandExpanded(false);
    }, 320);
  });
  bar.addEventListener('dblclick', (event) => {
    if (event.target.closest('button')) return;
    islandPinned = !islandPinned;
    document.body.classList.toggle('island-pinned', islandPinned);
    toast(islandPinned ? '灵动岛已固定展开' : '灵动岛将自动收起');
  });

  // 形变跟随窗口尺寸；拖动到屏幕边缘时吸附到最近的边
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => applyIslandShape()).observe(bar);
  let dragStart = null;
  bar.addEventListener('pointerdown', (event) => {
    if (event.target.closest('button') || event.target.closest('.track') || event.target.closest('.volume')) return;
    dragStart = { x: event.screenX, y: event.screenY };
  });
  bar.addEventListener('pointerup', (event) => {
    if (!dragStart) return;
    const moved = Math.hypot(event.screenX - dragStart.x, event.screenY - dragStart.y);
    dragStart = null;
    if (moved > 24) window.desktop?.snapIsland?.(event.screenX, event.screenY);
  });
  bar.addEventListener('pointercancel', () => { dragStart = null; });
}

async function setIslandOption(key, value) {
  state.settings.island = { ...islandConfig(), [key]: value };
  applyIslandAppearance();
  setIslandExpanded(islandExpanded);
  renderView();
  await saveSettings({ island: { [key]: value } }).catch(() => {});
}

async function toggleAutoCheckin() {
  const current = state.settings.sources?.autoCheckin !== false;
  await api('/api/settings', { method: 'PUT', body: { sources: { autoCheckin: !current } } });
  await reloadState();
  renderView();
}

async function toggleCrossSource() {
  const current = state.settings.sources?.allowCrossSource !== false;
  await api('/api/settings', { method: 'PUT', body: { sources: { allowCrossSource: !current } } });
  await reloadState();
  renderView();
}

async function refreshProviderStatus() {
  await loadProviderStatus();
  toast('已刷新音源状态');
  renderView();
}

async function applyEffectChip(id) {
  const enabled = id !== 'off';
  const mode = enabled ? id : (state.settings.effects?.mode || 'aurora');
  const effects = { enabled, mode, intensity: state.settings.effects?.intensity ?? 0.62 };
  state.settings.effects = effects;
  player.applyEffects(effects);
  for (const chip of document.querySelectorAll('#fx-grid .fx-chip')) {
    chip.classList.toggle('active', chip.dataset.fx === (enabled ? mode : 'off'));
  }
  await saveSettings({ effects }).catch(() => {});
}

async function addSourceFromForm() {
  const name = document.getElementById('source-name')?.value.trim() || '';
  const script = document.getElementById('source-script')?.value || '';
  if (!script.trim()) {
    toast('先粘贴脚本内容');
    return;
  }
  try {
    await api('/api/sources', { method: 'POST', body: { name, script } });
    await loadSources();
    renderView();
    toast('音源已导入');
  } catch (error) {
    toast(error.message);
  }
}

async function importSourceFromURL() {
  const url = await promptText('从链接导入音源', 'https://example.com/source.js', '');
  if (!url) return;
  try {
    await api('/api/sources', { method: 'POST', body: { importURL: url } });
    await loadSources();
    renderView();
    toast('音源已导入');
  } catch (error) {
    toast('导入失败：' + error.message);
  }
}

async function toggleSource(id) {
  const source = state.sources.find((item) => item.id === id);
  if (!source) return;
  await api('/api/sources/' + id, { method: 'PATCH', body: { enabled: !source.enabled } });
  await loadSources();
  renderView();
}

async function deleteSource(id) {
  await api('/api/sources/' + id, { method: 'DELETE' });
  await loadSources();
  renderView();
  toast('音源已删除');
}

async function testSource(id) {
  toast('正在测试解析…');
  try {
    const result = await api('/api/sources/' + id + '/test', {
      method: 'POST',
      body: { quality: state.settings.quality || '128k' }
    });
    toast(result.message || (result.ok ? '解析成功' : '解析失败'));
  } catch (error) {
    toast('测试失败：' + error.message);
  }
}



async function playFavoriteSongs() {
  const local = state.library.tracks.filter((track) => (state.library.favorites || []).includes(track.id));
  const remote = state.library.remoteFavorites || [];
  const items = [...localItems(local), ...remote.map((song) => ({ kind: 'online', song }))];
  if (!items.length) return toast('还没有收藏的歌曲');
  player.playQueue(items, 0);
}

function playRemoteFavorite(index) {
  const song = (state.library.remoteFavorites || [])[index];
  if (!song) return;
  player.playQueue([{ kind: 'online', song }], 0);
}

async function unfavoriteRemote(index) {
  const song = (state.library.remoteFavorites || [])[index];
  if (!song) return;
  await api('/api/favorites', { method: 'POST', body: { song } });
  state.library.remoteFavorites = (state.library.remoteFavorites || []).filter((item, i) => i !== index);
  renderView();
  toast('已取消收藏');
}

/** 某个在线歌单是否已收藏 */
function isPlaylistFavorited(id, source) {
  if (!id) return false;
  const list = state.library.favoritePlaylists || [];
  return list.some((item) => String(item.id) === String(id) && (item.source || '') === (source || item.source || ''));
}

async function favoriteCurrentCollection() {
  const ref = state.collectionRef || {};
  if (!ref.id) return toast('当前不是在线歌单');
  await toggleFavoritePlaylist({
    id: ref.id,
    source: ref.provider,
    name: state.collection?.name || '未命名歌单',
    coverURL: state.collection?.coverURL || state.collection?.cover || '',
    kind: ref.kind,
    trackCount: (state.collection?.songs || []).length
  });
}

/** 收藏 / 取消收藏在线歌单 */
async function toggleFavoritePlaylist(playlist) {
  try {
    const data = await api('/api/favorites/playlists', { method: 'POST', body: { playlist } });
    state.library.favoritePlaylists = data.favoritePlaylists || [];
    renderView();
    const exists = state.library.favoritePlaylists.some((item) => String(item.id) === String(playlist.id));
    toast(exists ? '已收藏歌单' : '已取消收藏');
  } catch (error) {
    toast(error.message);
  }
}

async function importPlaylistFromLink() {
  const text = await promptText('导入平台歌单', '粘贴歌单链接，例如 https://music.163.com/playlist?id=...', '');
  if (!text) return;
  toast('正在导入…');
  try {
    const data = await api('/api/library/import-playlist', { method: 'POST', body: { text } });
    if (data.ok) {
      state.library = { ...state.library };
      await reloadLibrary();
      state.libTab = 'local-playlists';
      renderView();
      toast(`已导入「${data.name}」 ${data.count} 首`);
    } else toast(data.message || '导入失败');
  } catch (error) {
    toast(error.message);
  }
}

async function createLocalPlaylist() {
  const name = await promptText('新建歌单', '给歌单起个名字', '');
  if (!name) return;
  await api('/api/playlists', { method: 'POST', body: { name } });
  await reloadLibrary();
  renderView();
  toast('歌单已创建');
}

async function renameLocalPlaylist(id) {
  const playlist = (state.library.playlists || []).find((item) => item.id === id);
  if (!playlist) return;
  const name = await promptText('重命名歌单', '新的名字', playlist.name);
  if (!name) return;
  await api('/api/playlists/' + encodeURIComponent(id), { method: 'PATCH', body: { name } });
  await reloadLibrary();
  renderView();
}

async function deleteLocalPlaylist(id) {
  const playlist = (state.library.playlists || []).find((item) => item.id === id);
  if (!playlist) return;
  const yes = await confirmDialog('删除歌单', `删除「${playlist.name}」？歌曲本身不会被删除。`);
  if (!yes) return;
  await api('/api/playlists/' + encodeURIComponent(id), { method: 'DELETE' });
  await reloadLibrary();
  renderView();
  toast('歌单已删除');
}

function openLocalPlaylist(id) {
  const playlist = (state.library.playlists || []).find((item) => item.id === id);
  if (!playlist) return;
  state.playlistId = id;
  state.collection = null;
  state.view = 'playlist';
  renderAll();
}

async function removeFromLibrary(id) {
  const track = state.library.tracks.find((item) => item.id === id);
  if (!track) return;
  const yes = await confirmDialog('从音乐库移除', `移除「${track.title}」？只删除索引，磁盘文件保留。`);
  if (!yes) return;
  await api('/api/library/remove-tracks', { method: 'POST', body: { ids: [id] } });
  state.library.tracks = state.library.tracks.filter((item) => item.id !== id);
  state.library.favorites = (state.library.favorites || []).filter((item) => item !== id);
  renderView();
  toast('已从音乐库移除');
}

/** 重新拉取曲库状态（歌单增删改后） */
async function reloadLibrary() {
  try {
    const data = await api('/api/state');
    state.library = data.library;
  } catch { /* 忽略 */ }
}

async function setDefaultQuality(quality) {
  if (!quality) return;
  state.settings.quality = quality;
  await saveSettings({ quality });
  renderView();
  toast('默认音质已设为 ' + ({ '128k': '标准', '320k': '高品质', flac: '无损', wav: 'WAV' }[quality] || quality));
}

async function toggleSetting(key, current) {
  const next = !current;
  await saveSettings({ [key]: next });
  if (key === 'autoDowngrade') state.settings.sources.autoDowngrade = next;
  if (key === 'autoUpdateSources') state.settings.sources.autoUpdateSources = next;
  renderView();
}

async function checkSourceUpdate(id) {
  toast('正在检查更新…');
  try {
    const data = await api('/api/sources/check-update', { method: 'POST', body: { id } });
    const result = data.results?.[0];
    state.sources = data.sources || state.sources;
    renderView();
    toast(result?.message || (result?.changed ? '已更新' : '已是最新'));
  } catch (error) {
    toast('检查失败：' + error.message);
  }
}

async function checkAllSourceUpdates() {
  toast('正在检查全部音源…');
  try {
    const data = await api('/api/sources/check-update', { method: 'POST', body: {} });
    state.sources = data.sources || state.sources;
    renderView();
    const changed = (data.results || []).filter((item) => item.changed);
    toast(changed.length ? `已更新 ${changed.length} 个音源` : '全部都是最新');
  } catch (error) {
    toast('检查失败：' + error.message);
  }
}

async function moveSource(id, direction) {
  try {
    const data = await api('/api/sources/move', { method: 'POST', body: { id, direction } });
    state.sources = data.sources || [];
    renderView();
  } catch (error) {
    toast(error.message);
  }
}

async function exportSources() {
  try {
    const data = await api('/api/sources/export');
    const json = JSON.stringify(data.sources || [], null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'z-music-sources.json';
    a.click();
    URL.revokeObjectURL(a.href);
    toast('音源已导出');
  } catch (error) {
    toast(error.message);
  }
}

async function importSources() {
  const text = await promptText('批量导入音源', '粘贴音源 JSON 数组', '');
  if (!text) return;
  try {
    const result = await api('/api/sources/import', { method: 'POST', body: { text } });
    if (result.ok) {
      await loadSources();
      renderView();
      toast(`成功导入 ${result.added} 个音源`);
    } else toast(result.message || '导入失败');
  } catch (error) {
    toast(error.message);
  }
}

async function saveSyncFields() {
  const body = collectSyncFields();
  await api('/api/settings', { method: 'PUT', body });
  state.settings.sync.baseURL = body.sync.baseURL;
  state.settings.sync.username = body.sync.username;
  state.settings.sync.directory = body.sync.directory;
  if (body.sync.password) state.settings.sync.hasPassword = true;
}

async function toggleAuto() {
  const next = !state.settings.sync.auto;
  await api('/api/settings', { method: 'PUT', body: { sync: { auto: next } } });
  state.settings.sync.auto = next;
  renderView();
}

async function testSync() {
  await saveSyncFields();
  toast('正在测试连接…');
  const result = await api('/api/sync/test', { method: 'POST' });
  toast(result.message);
}

async function syncNow() {
  await saveSyncFields();
  toast('正在同步…');
  const result = await api('/api/sync/now', { method: 'POST' });
  toast(result.message);
  await reloadState();
}

function showQueue(queue, currentIndex) {
  const root = document.getElementById('modal-root');
  // 胶囊模式：队列做成小尺寸浮层，并把窗口临时加高（可以溢出胶囊本体）
  if (document.body.classList.contains('mini')) {
    const capsuleH = window.desktop?.isElectron ? window.innerHeight : 92;
    document.body.style.setProperty('--mini-h', capsuleH + 'px');
    const targetH = Math.min(560, Math.max(capsuleH + 300, capsuleH + Math.min(360, queue.length * 34 + 78)));
    const queueWidth = Math.max(islandMetrics(false).width, Math.round(380 * (islandConfig().size / 100)));
    window.desktop?.islandLayout?.({ width: queueWidth, height: targetH, dock: islandConfig().dock, expanded: true });
    root.innerHTML = `
      <div class="queue-mini">
        <div class="queue-mini-head">
          <span>播放队列 · ${queue.length} 首</span>
          <button data-mini-close="1" title="收起">${icon('winClose')}</button>
        </div>
        <div class="queue-mini-list">
          ${queue.length ? queue.map((item, index) => `
            <button class="queue-mini-row ${index === currentIndex ? 'current' : ''}" data-mini-queue="${index}">
              <span class="idx">${index + 1}</span>
              <span class="name">${escapeHTML(player.itemTitle(item))}</span>
              <span class="who">${escapeHTML(player.itemArtist(item) || '')}</span>
            </button>`).join('') : '<div class="queue-mini-empty">队列是空的</div>'}
        </div>
      </div>`;
    const closeMini = () => {
      root.innerHTML = '';
      applyIslandLayout(islandExpanded);
    };
    root.onclick = (event) => {
      if (event.target.closest('[data-mini-close]') || event.target === root) {
        closeMini();
        return;
      }
      const pick = event.target.closest('[data-mini-queue]');
      if (pick) {
        player.playAt(Number(pick.dataset.miniQueue));
        closeMini();
      }
    };
    return;
  }
  root.innerHTML = `
    <div class="modal-mask">
      <div class="modal">
        <h3>播放队列 · ${queue.length} 首</h3>
        <div style="display:flex;flex-direction:column;gap:4px;max-height:360px;overflow:auto">
          ${queue.map((item, index) => `
            <button class="btn" style="justify-content:flex-start;${index === currentIndex ? 'border-color:rgba(232,163,61,.5);color:var(--amber)' : ''}" data-queue="${index}">
              <span style="width:18px;text-align:right;color:var(--text-faint);font-size:11px">${index + 1}</span>
              <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHTML(player.itemTitle(item))}</span>
            </button>`).join('')}
        </div>
        <div class="actions"><button class="btn ghost" data-close="1">关闭</button></div>
      </div>
    </div>`;
  root.onclick = (event) => {
    if (event.target.dataset.close || event.target.classList.contains('modal-mask')) {
      root.innerHTML = '';
      return;
    }
    const pick = event.target.closest('[data-queue]');
    if (pick) {
      player.playAt(Number(pick.dataset.queue));
      root.innerHTML = '';
    }
  };
}

async function saveSettings(patch) {
  try {
    await api('/api/settings', { method: 'PUT', body: patch });
  } catch { /* 忽略持久化失败 */ }
}

document.addEventListener('keydown', (event) => {
  if (event.target instanceof HTMLInputElement) return;
  if (event.code === 'Space') {
    event.preventDefault();
    player?.toggle();
  } else if (event.code === 'ArrowRight') {
    if (player) player.seekRatio((player.el.fill.style.width ? parseFloat(player.el.fill.style.width) / 100 : 0) + 0.02);
  } else if (event.code === 'ArrowLeft') {
    if (player) player.seekRatio(Math.max(0, (parseFloat(player.el.fill.style.width) || 0) / 100 - 0.02));
  } else if (event.code === 'Escape') {
    document.getElementById('now-playing').classList.remove('open');
    const hadModal = document.getElementById('modal-root').innerHTML.trim().length > 0;
    document.getElementById('modal-root').innerHTML = '';
    // 灵动岛里收起队列时，把窗口还原到当前收起/展开尺寸
    if (hadModal && document.body.classList.contains('mini')) applyIslandLayout(islandExpanded);
  }
});

boot().catch((error) => {
  document.getElementById('view').innerHTML = `<div class="empty"><b>启动失败</b>${escapeHTML(error.message)}</div>`;
});
