// 网易云音乐：公开接口（无需登录）
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
const HEADERS = {
  'User-Agent': UA,
  Referer: 'https://music.163.com/',
  Cookie: 'appver=2.0.2; os=pc'
};

async function getJSON(url) {
  const response = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(12000) });
  const text = await response.text();
  return JSON.parse(text);
}

function pickArtists(song) {
  const list = song.ar || song.artists || [];
  return list.map((item) => item.name).filter(Boolean).join(' / ');
}

function pickAlbum(song) {
  const album = song.al || song.album || {};
  return { name: album.name || '', cover: album.picUrl || '' };
}

function mapSong(song) {
  if (!song || !song.id) return null;
  const album = pickAlbum(song);
  const duration = song.dt || song.duration || 0;
  return {
    id: song.id,
    name: song.name || '',
    artists: pickArtists(song) || '未知歌手',
    album: album.name,
    coverURL: album.cover,
    duration: Math.round(duration / 1000),
    source: 'netease',
    fee: song.fee || 0
  };
}

export const netease = {
  id: 'netease',
  name: '网易云',

  async search(keyword, limit = 30) {
    const url = `https://music.163.com/api/search/get/web?s=${encodeURIComponent(keyword)}&type=1&offset=0&total=true&limit=${limit}`;
    const data = await getJSON(url);
    return (data.result?.songs || []).map(mapSong).filter(Boolean);
  },

  async daily() {
    const data = await getJSON('https://music.163.com/api/personalized/newsong?limit=12');
    return (data.result || []).map((item) => mapSong(item.song || item)).filter(Boolean);
  },

  async toplists() {
    const data = await getJSON('https://music.163.com/api/toplist/detail');
    return (data.list || []).map((item) => ({
      id: String(item.id),
      name: item.name,
      coverURL: item.coverImgUrl || '',
      updateFrequency: item.updateFrequency || '',
      trackCount: item.trackCount || 0,
      source: 'netease'
    }));
  },

  async toplist(id) {
    const data = await getJSON(`https://music.163.com/api/playlist/detail?id=${encodeURIComponent(id)}`);
    const playlist = data.result || {};
    return {
      id: String(id),
      name: playlist.name || '榜单',
      coverURL: playlist.coverImgUrl || '',
      songs: (playlist.tracks || []).map(mapSong).filter(Boolean)
    };
  },

  async playlists() {
    const data = await getJSON('https://music.163.com/api/personalized/playlist?limit=12');
    return (data.result || []).map((item) => ({
      id: String(item.id),
      name: item.name || '',
      coverURL: item.picUrl || '',
      playCount: item.playCount || 0,
      source: 'netease'
    }));
  },

  /** 歌单分类（分类名 + 是否热门） */
  async playlistCategories() {
    const data = await getJSON('https://music.163.com/api/playlist/highquality/tags');
    const tags = data?.tags || [];
    const list = tags.map((item) => ({ id: item.name, name: item.name, hot: Boolean(item.hot) }));
    return [{ id: '全部', name: '全部', hot: true }, ...list];
  },

  /** 按分类取歌单（精品歌单，按分类） */
  async playlistsByCategory(cat = '', limit = 40, offset = 0) {
    const data = await getJSON(
      `https://music.163.com/api/playlist/highquality/list?limit=${limit}&offset=${offset}&cat=${encodeURIComponent(cat || '全部')}`
    );
    return (data?.playlists || []).map((item) => ({
      id: String(item.id),
      name: item.name || '',
      coverURL: item.coverImgUrl || '',
      playCount: item.subscribedCount || item.playCount || 0,
      source: 'netease'
    }));
  },

  /** 热门搜索词（网易云热搜接口已下线，交由调用方回退到酷狗） */
  async hotSearch() {
    return [];
  },

  async playlist(id) {
    const data = await getJSON(`https://music.163.com/api/playlist/detail?id=${encodeURIComponent(id)}`);
    const playlist = data.result || {};
    return {
      id: String(id),
      name: playlist.name || '歌单',
      coverURL: playlist.coverImgUrl || '',
      songs: (playlist.tracks || []).map(mapSong).filter(Boolean)
    };
  },

  /** 返回可直接交给 <audio> 的地址；VIP 歌曲外链会 404，由调用方回退到自定义音源 */
  async stream(song) {
    const url = `https://music.163.com/song/media/outer/url?id=${encodeURIComponent(song.id)}.mp3`;
    const response = await fetch(url, { headers: HEADERS, redirect: 'manual', signal: AbortSignal.timeout(10000) });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (location && !location.includes('/404')) return { url: location, referer: 'https://music.163.com/' };
      return null;
    }
    if (response.ok) {
      const type = response.headers.get('content-type') || '';
      if (type.includes('audio') || type.includes('octet-stream')) return { url, referer: 'https://music.163.com/' };
    }
    return null;
  },

  async lyric(song) {
    const data = await getJSON(`https://music.163.com/api/song/lyric?id=${encodeURIComponent(song.id)}&lv=1&kv=1&tv=-1`);
    const lrc = data?.lrc?.lyric || '';
    const translation = data?.tlyric?.lyric || '';
    const { parseLRC } = await import('../lyrics.js');
    const lines = parseLRC(lrc);
    if (translation) {
      const map = new Map(parseLRC(translation).map((line) => [Math.round(line.time * 100), line.text]));
      for (const line of lines) {
        const key = Math.round(line.time * 100);
        if (map.has(key)) line.translation = map.get(key);
      }
    }
    return lines;
  }
};
