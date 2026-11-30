// 酷我音乐：公开搜索 + antiserver 直链 + 逐行歌词（失败时用网易云同名匹配兜底）
import { netease } from './netease.js';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
const HEADERS = { 'User-Agent': UA, Referer: 'http://www.kuwo.cn/' };

function parseLooseJSON(text) {
  try {
    return JSON.parse(text);
  } catch {
    // 酷我搜索返回单引号伪 JSON；歌名里极少出现单引号，转换后可解析
    return JSON.parse(text.replace(/'/g, '"'));
  }
}

/** 酷我返回的是相对路径（如 120/s4s57/...），要补全域名 */
function absoluteCover(value) {
  const raw = clean(value);
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) return raw;
  // 相对路径形如 120/s4s57/57/xxx.jpg，用 700 档换高清图
  const higher = raw.replace(/^\d+\//, '700/');
  return `https://img1.kuwo.cn/star/albumcover/${higher.replace(/^\//, '')}`;
}

function clean(text) {
  return String(text || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function ridOf(item) {
  const raw = String(item.MUSICRID || item.DC_TARGETID || '');
  return raw.replace(/^MUSIC_/, '');
}

function mapSong(item) {
  const rid = ridOf(item);
  if (!rid) return null;
  return {
    id: rid,
    name: clean(item.SONGNAME || item.NAME || ''),
    artists: clean(item.ARTIST || '未知歌手'),
    album: clean(item.ALBUM || ''),
    coverURL: item.web_albumpic_short ? absoluteCover(item.web_albumpic_short) : '',
    duration: Number(item.DURATION) || 0,
    source: 'kuwo',
    fee: 0
  };
}

export const kuwo = {
  id: 'kuwo',
  name: '酷我',

  async search(keyword, limit = 30) {
    const url = `http://search.kuwo.cn/r.s?all=${encodeURIComponent(keyword)}&ft=music&itemset=web_2013&client=kt&pn=0&rn=${limit}&rformat=json&encoding=utf8`;
    const response = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(12000) });
    const data = parseLooseJSON(await response.text());
    return (data.abslist || []).map(mapSong).filter(Boolean);
  },

  async stream(song) {
    for (const br of ['320kmp3', '192kmp3', '128kmp3']) {
      const url = `http://antiserver.kuwo.cn/anti.s?type=convert_url&br=${br}&format=mp3&response=url&rid=MUSIC_${encodeURIComponent(song.id)}`;
      try {
        const response = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(10000) });
        const text = (await response.text()).trim();
        if (text.startsWith('http')) return { url: text, referer: 'http://www.kuwo.cn/' };
      } catch {
        // 换下一个码率
      }
    }
    return null;
  },

  async lyric(song) {
    const own = await this.ownLyric(song).catch(() => []);
    if (own.length) return own;
    // 酷我歌词接口会限流/返回 301，用网易云同名歌曲兜底
    const keyword = `${song.name || ''} ${song.artists || ''}`.trim();
    if (!keyword) return [];
    try {
      const matches = await netease.search(keyword, 5);
      for (const match of matches) {
        const lines = await netease.lyric(match);
        if (lines.length) return lines;
      }
    } catch {
      // 兜底也失败就返回空
    }
    return [];
  },

  async ownLyric(song) {
    const url = `https://m.kuwo.cn/newh5/singles/songinfoandlrc?musicId=${encodeURIComponent(song.id)}&httpsStatus=1`;
    const response = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(10000) });
    const data = JSON.parse(await response.text());
    const list = data?.data?.lrclist || [];
    return list
      .map((item) => ({
        time: Number(item.time) || 0,
        text: clean(item.lineLyric)
      }))
      .filter((line) => line.text);
  }
};
