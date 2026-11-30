// 酷狗音乐 / 酷狗概念版
//
// 匿名可用（2026-11 实测）：
//   - 搜索：mobilecdn v3 search，带封面/时长/专辑/hash
//   - 播放：m.kugou.com getSongInfo，免费曲直接给 sharefs 直链；付费/VIP 返回空 url
//   - 歌词：krcs 检索 + lyrics.kugou.com 下载（lrc 明文，失败时解 KRC）
//   - 榜单：mobilecdn rank list / rank song
// 登录（可选）：把网页版 Cookie 里的 token/userid 填进设置，付费曲才有机会拿到地址。
import zlib from 'node:zlib';
import crypto from 'node:crypto';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';

const KRC_KEY = [0x40, 0x47, 0x61, 0x77, 0x5e, 0x32, 0x74, 0x47];

// 网关接口（/v5/url）的签名常量，与酷狗 Android 客户端一致
// 概念版（lite）专用：盐值、appid、page_id 与标准版都不同
const ANDROID_SALT = 'LnT6xpN3khm36zse0QzvmgTZ3waWdRSA';
const KEY_SALT = '185672dd44712f60bb1736df5a377e82';
const APPID = 3116;
const CLIENTVER = 11440;
const PAGE_ID = 967177915;
const PPAGE_ID = '356753938,823673182,967485191';
const PID = 411;

const md5 = (text) => crypto.createHash('md5').update(text).digest('hex');

function androidSign(params) {
  const body = Object.keys(params)
    .sort()
    .map((key) => `${key}=${typeof params[key] === 'object' ? JSON.stringify(params[key]) : params[key]}`)
    .join('');
  return md5(`${ANDROID_SALT}${body}${ANDROID_SALT}`);
}

/** 解析 Cookie 串成键值对，供网关接口拼参数 */
function cookieMap(cookie) {
  const map = {};
  for (const part of String(cookie || '').split(';')) {
    const index = part.indexOf('=');
    if (index > 0) map[part.slice(0, index).trim()] = part.slice(index + 1).trim();
  }
  return map;
}

function headers(extra = {}) {
  return { 'User-Agent': UA, Referer: 'http://www.kugou.com/', ...extra };
}

async function getJSON(url, extra) {
  const response = await fetch(url, { headers: headers(extra), signal: AbortSignal.timeout(12000) });
  const text = await response.text();
  if (!text.trim().startsWith('{')) throw new Error('酷狗返回非 JSON');
  return JSON.parse(text);
}

function clean(text) {
  return String(text || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 酷狗列表接口不返回封面；拿 album_id 拼 imge.kugou.com 只会得到同一张默认图
 * （实测任意 id 都返回 17853 字节的占位图），所以列表留空由前端出占位，
 * 真正的封面在播放时由 getSongInfo 的 imgUrl 补上。
 */
function coverOf(albumId, imgUrl) {
  return imgUrl ? String(imgUrl).replace('{size}', '240') : '';
}

function mapSong(item) {
  const hash = String(item.hash || item.FileHash || '').toLowerCase();
  if (!hash) return null;
  const name = clean(item.songname || item.SongName || item.filename || '');
  // 榜单接口没有 singername，只有 authors[].author_name 和 "歌手 - 歌名" 的 filename
  const authorList = Array.isArray(item.authors)
    ? item.authors.map((one) => clean(one?.author_name)).filter(Boolean).join(' / ')
    : '';
  let artists = clean(item.singername || item.SingerName || authorList || '');
  if (!artists && item.filename && String(item.filename).includes(' - ')) {
    artists = clean(String(item.filename).split(' - ')[0]);
  }
  const album = clean(item.album_name || item.AlbumName || '');
  const duration = Number(item.duration || item.Duration || item.duration_high || 0);
  const privilege = Number(item.privilege ?? item.privilege_high ?? 0);
  return {
    id: hash,
    hash,
    // 网关 /v5/url 需要这两个 id，缺了会只回 error_code 20018
    albumAudioId: Number(item.album_audio_id || 0),
    albumId: Number(item.album_id || 0),
    name: name || '未知歌曲',
    artists: artists || '未知歌手',
    album,
    coverURL: coverOf(item.album_id || item.AlbumID, item.imgurl),
    duration: duration > 0 ? duration : 0,
    source: 'kugou',
    // Kugou 的付费标记：privilege 0 免费，>0 需要会员/购买
    fee: privilege > 0 || Number(item.pkg_price || 0) > 0 ? 1 : 0
  };
}

/** KRC：前 4 字节头 + 每字节与 8 字节密钥循环异或，再 zlib inflate */
function decodeKRC(buffer) {
  if (!buffer || buffer.length < 8) return '';
  const body = Buffer.alloc(buffer.length - 4);
  for (let i = 4; i < buffer.length; i += 1) {
    body[i - 4] = buffer[i] ^ KRC_KEY[(i - 4) % 8];
  }
  try {
    return zlib.inflateSync(body).toString('utf8');
  } catch {
    return '';
  }
}

/** KRC 的 [start,duration]<offset,dur,0>字 结构 → 纯文本行 */
function krcToLines(text) {
  const lines = [];
  for (const raw of text.split('\n')) {
    const match = /^\[(\d+),\d+\](.*)$/.exec(raw.trim());
    if (!match) continue;
    const seconds = Number(match[1]) / 1000;
    const content = match[2].replace(/<\d+,\d+,\d+>/g, '').trim();
    if (!content) continue;
    lines.push({ time: Number(seconds.toFixed(2)), text: content });
  }
  return lines;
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

export const kugou = {
  id: 'kugou',
  name: '酷狗',
  // 会员态由 server 在每次请求前注入（Cookie）
  cookie: '',

  async search(keyword, limit = 30) {
    const url = `http://mobilecdn.kugou.com/api/v3/search/song?format=json&keyword=${encodeURIComponent(keyword)}`
      + `&page=1&pagesize=${Math.min(limit, 50)}&showtype=1`;
    const data = await getJSON(url, { 'User-Agent': MOBILE_UA });
    const list = data?.data?.info || [];
    return list.map(mapSong).filter(Boolean);
  },

  /** 热门搜索词 */
  async hotSearch() {
    const data = await getJSON('http://mobilecdn.kugou.com/api/v3/search/hot?format=json&plat=0&count=12', { 'User-Agent': MOBILE_UA });
    return (data?.data?.info || []).map((item) => clean(item.keyword || item.search_word || '')).filter(Boolean).slice(0, 12);
  },

  /** 单曲详情：拿播放地址、封面、真实时长 */
  async detail(hash) {
    const url = `http://m.kugou.com/app/i/getSongInfo.php?cmd=playInfo&hash=${encodeURIComponent(hash)}`;
    const extra = { Referer: 'http://m.kugou.com/', 'User-Agent': MOBILE_UA };
    if (this.cookie) extra.Cookie = this.cookie;
    const data = await getJSON(url, extra);
    return {
      url: data?.url || '',
      name: clean(data?.songName || ''),
      artists: clean(data?.singerName || ''),
      album: clean(data?.album_name || ''),
      coverURL: coverOf(data?.albumid, data?.imgUrl),
      duration: Number(data?.timeLength || 0),
      privilege: Number(data?.privilege || 0),
      payType: Number(data?.pay_type || 0)
    };
  },

  async stream(song) {
    const hash = String(song.hash || song.id || '').toLowerCase();
    const info = await this.detail(hash);
    if (info.url) {
      return { url: info.url, referer: 'http://m.kugou.com/' };
    }

    // 免费通道拿不到时，用登录态打网关的 v5/url（会员才能拿到正式地址）
    if (this.cookie) {
      const signed = await this.signedURL(hash, song.albumAudioId || 0, song.albumId || 0).catch(() => null);
      if (signed) {
        // 会员直链的 CDN 会校验登录态，不带 Cookie 直接 403
        return { url: signed, referer: 'https://www.kugou.com/', cookie: this.cookie, userAgent: 'Android712-AndroidPhone-11440-2-0-wifi-0-0' };
      }
    }

    const tag = info.payType === 3 || info.privilege >= 10 ? 'VIP/付费' : '无版权';
    throw new Error(`酷狗这条是${tag}曲目${this.cookie ? '，当前账号没有会员权益' : '，需要登录或换源'}`);
  },

  /** /v5/url：Android 签名 + key，可以用登录态拿会员曲地址 */
  async signedURL(hash, albumAudioId, albumId) {
    const cookie = cookieMap(this.cookie);
    const mid = cookie.mid || '';
    const userid = cookie.userid || '0';
    const dfid = cookie.dfid || '-';
    const params = {
      dfid,
      mid,
      uuid: '-',
      appid: APPID,
      clientver: CLIENTVER,
      clienttime: Math.floor(Date.now() / 1000),
      token: cookie.token || '',
      userid,
      album_id: Number(albumId) || 0,
      area_code: 1,
      hash,
      ssa_flag: 'is_fromtrack',
      version: CLIENTVER,
      page_id: PAGE_ID,
      quality: 128,
      album_audio_id: Number(albumAudioId) || 0,
      behavior: 'play',
      pid: PID,
      cmd: 26,
      pidversion: 3001,
      IsFreePart: 0,
      ppage_id: PPAGE_ID,
      cdnBackup: 1,
      module: '',
      key: md5(`${hash}${KEY_SALT}${APPID}${mid}${userid}`)
    };
    const query = Object.entries({ ...params, signature: androidSign(params) })
      .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
      .join('&');
    const response = await fetch(`https://gateway.kugou.com/v5/url?${query}`, {
      headers: {
        'User-Agent': 'Android712-AndroidPhone-11430-2-0-wifi-0-0',
        'x-router': 'trackercdn.kugou.com',
        dfid,
        mid,
        clienttime: String(params.clienttime),
        'kg-rc': '1',
        'kg-thash': '5d816a0'
      },
      signal: AbortSignal.timeout(12000)
    });
    const data = await response.json();
    // data.url 可能是数组（多镜像），取第一个
    const url = Array.isArray(data?.url)
      ? data.url[0]
      : (data?.url || (Array.isArray(data?.urls) ? data.urls[0] : ''));
    if (url) {
      this.vipVerified = true;
      return url;
    }
    const reasons = (data?.fail_process || []).join('/');
    throw new Error(reasons ? `没有权益（${reasons}）` : '网关未返回地址');
  },

  async lyric(song) {
    const hash = song.hash || song.id || '';
    const keyword = `${song.artists || ''} - ${song.name || ''}`.replace(/^- /, '').trim();
    const duration = Number(song.duration || 0) * 1000;
    const search = `https://krcs.kugou.com/search?ver=1&man=yes&client=mobi&keyword=${encodeURIComponent(keyword)}`
      + (duration ? `&duration=${duration}` : '')
      + (hash ? `&hash=${encodeURIComponent(hash)}` : '');
    const found = await getJSON(search);
    const candidate = (found?.candidates || [])[0];
    if (!candidate) return [];

    const base = `https://lyrics.kugou.com/download?ver=1&client=pc&id=${candidate.id}&accesskey=${encodeURIComponent(candidate.accesskey)}`;

    // 先要明文 LRC，最省事
    try {
      const plain = await getJSON(`${base}&fmt=lrc&charset=utf8`);
      const text = Buffer.from(plain?.content || '', 'base64').toString('utf8');
      const lines = parseLRC(text);
      if (lines.length) return lines;
    } catch {
      // 继续试 KRC
    }

    try {
      const krc = await getJSON(`${base}&fmt=krc&charset=utf8`);
      const buffer = Buffer.from(krc?.content || '', 'base64');
      return krcToLines(decodeKRC(buffer));
    } catch {
      return [];
    }
  },

  /** 首页「今日推荐」：用 TOP500 前 20 首，酷狗没有日推接口 */
  async daily() {
    try {
      const data = await this.toplist('8888');
      return (data.songs || []).slice(0, 20);
    } catch {
      return [];
    }
  },

  async toplists() {
    const data = await getJSON('http://mobilecdn.kugou.com/api/v3/rank/list?format=json&page=1&pagesize=40&showtype=1', { 'User-Agent': MOBILE_UA });
    return (data?.data?.info || []).map((item) => ({
      id: String(item.rankid),
      name: clean(item.rankname),
      coverURL: item.imgurl || item.banner7url || '',
      updateFrequency: clean(item.update_frequency || ''),
      trackCount: Number(item.songcount || 0)
    }));
  },

  async toplist(id) {
    const meta = await this.toplists().catch(() => []);
    const name = meta.find((item) => item.id === String(id))?.name || '酷狗榜单';
    const data = await getJSON(
      `http://mobilecdn.kugou.com/api/v3/rank/song?format=json&page=1&pagesize=100&rankid=${encodeURIComponent(id)}&showtype=1`,
      { 'User-Agent': MOBILE_UA }
    );
    const songs = (data?.data?.info || []).map((item) => {
      const mapped = mapSong(item);
      if (!mapped) return null;
      // 榜单接口的 filename 是「歌手 - 歌名」，比单独字段更完整
      if (!mapped.album) mapped.album = '';
      return mapped;
    }).filter(Boolean);
    return { id: String(id), name, songs, source: 'kugou' };
  },

  /** 榜单封面：取第一首歌（rank/song 第一首 imgurl），供榜单卡片用 */
  async toplistCover(rankid) {
    const data = await getJSON(
      `http://mobilecdn.kugou.com/api/v3/rank/song?format=json&page=1&pagesize=3&rankid=${encodeURIComponent(rankid)}&showtype=1`,
      { 'User-Agent': MOBILE_UA }
    );
    const first = (data?.data?.info || []).map(mapSong).find(Boolean);
    return first || null;
  },

  async playlist() {
    return null;
  },

  /** 会员信息：有 Cookie 时问一次账号接口，拿不到就按未登录处理 */
  async profile() {
    const cookie = cookieMap(this.cookie);
    if (!cookie.token || !cookie.userid) return { loggedIn: false };
    return {
      loggedIn: true,
      userid: cookie.userid,
      nickname: '',
      // vip_type 由登录时下发；没下发就看网关是否真的给过会员直链（vipVerified）
      vip: Number(cookie.vip_type || 0) > 0 || Boolean(this.vipVerified),
      vipExpire: ''
    };
  }
};
