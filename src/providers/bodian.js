// 波点音乐
//
// 波点的接口是字节 guard 签名（和汽水同一族），签名算法在官方 SDK 里，
// 不重写。这里做成**本地波点适配器**：只要本机跑着一个遵循下列路由的
// 波点服务，就能直接用；没跑就如实标记「未连接」，播放自动落到酷狗 / 自定义音源。
//
// 约定路由（与开源实现 liziair 的 services/bodian-api 一致）：
//   GET  /health                          → { ok: true }
//   GET  /search?q=&limit=                → { songs: [...] } 或 [...]
//   GET  /audio?id=&quality=              → { url } / { data: { url } }
//   GET  /lyrics?id=                      → { lines: [{time,text}] } 或 { lrc }
//   GET  /playlist/tracks?id=             → { songs: [...] }
// 也兼容直接给出 bodian-music-api 的 /api 前缀。
const DEFAULT_BASE = 'http://127.0.0.1:3213';

function normalizeBase(base) {
  return String(base || DEFAULT_BASE).replace(/\/+$/, '');
}

function pickList(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.songs)) return payload.songs;
  if (Array.isArray(payload?.data)) return payload.data;
  if (Array.isArray(payload?.data?.songs)) return payload.data.songs;
  if (Array.isArray(payload?.data?.list)) return payload.data.list;
  return [];
}

function mapSong(item) {
  if (!item) return null;
  const id = item.id ?? item.songId ?? item.song_id ?? item.trackId;
  if (id === undefined || id === null) return null;
  const artists = item.artist || item.artists || item.singer || item.singers
    || (Array.isArray(item.artists) ? '' : '');
  const artistText = Array.isArray(artists)
    ? artists.map((one) => (typeof one === 'string' ? one : one?.name)).filter(Boolean).join(' / ')
    : String(artists || '未知歌手');
  const duration = Number(item.duration ?? item.dt ?? 0);
  return {
    id: String(id),
    name: String(item.name || item.title || item.songName || ''),
    artists: artistText || '未知歌手',
    album: String(item.album || item.albumName || ''),
    coverURL: item.albumPic || item.cover || item.coverURL || item.pic || '',
    duration: duration > 1000 ? Math.round(duration / 1000) : Math.round(duration),
    source: 'bodian',
    fee: 0
  };
}

function parseLRC(text) {
  const lines = [];
  const pattern = /\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
  for (const raw of String(text || '').split('\n')) {
    const stamps = [...raw.matchAll(pattern)];
    if (!stamps.length) continue;
    const content = raw.replace(pattern, '').trim();
    if (!content) continue;
    for (const stamp of stamps) {
      const minutes = Number(stamp[1]);
      const seconds = Number(stamp[2]);
      const fraction = stamp[3] ? Number(stamp[3].padEnd(3, '0')) / 1000 : 0;
      lines.push({ time: Number((minutes * 60 + seconds + fraction).toFixed(2)), text: content });
    }
  }
  return lines.sort((a, b) => a.time - b.time);
}

export const bodian = {
  id: 'bodian',
  name: '波点',
  baseURL: DEFAULT_BASE,
  cookie: '',

  setConfig(config = {}) {
    if (config.baseURL) this.baseURL = normalizeBase(config.baseURL);
    if (typeof config.cookie === 'string') this.cookie = config.cookie;
  },

  async request(path, options = {}) {
    const url = normalizeBase(this.baseURL) + path;
    const headers = { 'User-Agent': 'BeansDesktop/1.0' };
    if (this.cookie) headers.Cookie = this.cookie;
    const response = await fetch(url, {
      method: options.method || 'GET',
      headers,
      body: options.method === 'POST' ? '' : undefined,
      signal: AbortSignal.timeout(options.timeout || 8000)
    });
    if (!response.ok) throw new Error('波点返回 ' + response.status);
    return response.json();
  },

  async available() {
    try {
      await this.request('/health');
      return true;
    } catch {
      return false;
    }
  },

  async search(keyword, limit = 30) {
    const data = await this.request(`/search?q=${encodeURIComponent(keyword)}&limit=${limit}`);
    return pickList(data).map(mapSong).filter(Boolean);
  },

  async stream(song, options = {}) {
    const quality = options?.quality || '320k';
    const data = await this.request(`/audio?id=${encodeURIComponent(song.id)}&quality=${encodeURIComponent(quality)}`);
    const url = data?.url || data?.data?.url || data?.data?.playUrl || data?.playUrl;
    if (!url) throw new Error('波点没有返回播放地址（可能需要登录）');
    return { url, referer: 'https://www.bodian.com/' };
  },

  async lyric(song) {
    const data = await this.request(`/lyrics?id=${encodeURIComponent(song.id)}`);
    if (Array.isArray(data?.lines) && data.lines.length) {
      return data.lines
        .map((line) => ({ time: Number(line.time ?? line.t ?? 0), text: String(line.text ?? line.content ?? '') }))
        .filter((line) => line.text);
    }
    if (data?.lrc) return parseLRC(data.lrc);
    if (data?.data?.lrc) return parseLRC(data.data.lrc);
    return [];
  },

  async toplists() {
    return [];
  },

  async daily() {
    // 两条候选路径并发，谁先返回有效列表就用谁；单路 6s 超时，避免波点慢时卡住整页
    const attempts = ['/personal/fm', '/recommend'].map(async (path) => {
      const data = await this.request(path, { timeout: 6000 });
      const list = pickList(data).map(mapSong).filter(Boolean);
      if (!list.length) throw new Error('空推荐');
      return list.slice(0, 20);
    });
    try {
      return await Promise.any(attempts);
    } catch {
      return [];
    }
  }
};
