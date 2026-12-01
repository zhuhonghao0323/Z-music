import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { getProvider, providerList, searchAll, resolveFromOtherProviders, providers } from './src/providers/index.js';
import * as scriptSources from './src/scriptSources.js';
import { createLoginQR, checkLoginQR } from './src/kugouLogin.js';
import { createKugouEarn, todayKey } from './src/kugouEarn.js';
import { enrichCovers, enrichToplistCovers } from './src/coverResolve.js';
import { getLibrary, saveLibrary, saveLibraryNow, getSettings, saveSettings, appDir } from './src/store.js';
import { scanFolders, isAudioPath, findSidecarLyrics } from './src/scanner.js';
import { parseLRC } from './src/lyrics.js';
import { COVER_DIR } from './src/paths.js';
import * as sync from './src/syncService.js';

const ROOT = path.dirname(url.fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = Number(process.env.BEANS_PORT || 17866);
const HOST = '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2'
};

const AUDIO_MIME = {
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg'
};

function sendJSON(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function readBody(req, limit = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('JSON 解析失败'));
      }
    });
    req.on('error', reject);
  });
}

function insideMusicFolders(target) {
  const library = getLibrary();
  const resolved = path.resolve(target);
  return library.folders.some((folder) => {
    const root = path.resolve(folder);
    return resolved === root || resolved.startsWith(root + path.sep);
  });
}

function serveFile(req, res, filePath, mime) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    res.writeHead(404);
    res.end('not found');
    return;
  }
  const range = req.headers.range;
  const type = mime || 'application/octet-stream';
  if (range) {
    const match = /bytes=(\d*)-(\d*)/.exec(range);
    if (match) {
      const start = match[1] ? Number(match[1]) : 0;
      const end = match[2] ? Number(match[2]) : stat.size - 1;
      if (start >= stat.size || end >= stat.size || start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
        res.end();
        return;
      }
      res.writeHead(206, {
        'Content-Type': type,
        'Content-Length': end - start + 1,
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Accept-Ranges': 'bytes'
      });
      fs.createReadStream(filePath, { start, end }).pipe(res);
      return;
    }
  }
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': stat.size,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache'
  });
  fs.createReadStream(filePath).pipe(res);
}

function pickFolder() {
  return new Promise((resolve) => {
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms;',
      '$d = New-Object System.Windows.Forms.FolderBrowserDialog;',
      "$d.Description = '选择音乐文件夹';",
      "if ($d.ShowDialog() -eq 'OK') { Write-Output $d.SelectedPath }"
    ].join(' ');
    const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', script], {
      windowsHide: true
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk.toString('utf8'); });
    child.on('close', () => resolve(output.trim()));
    child.on('error', () => resolve(''));
  });
}

function statePayload() {
  const library = getLibrary();
  const settings = getSettings();
  return {
    library: {
      folders: library.folders,
      tracks: library.tracks,
      playlists: library.playlists,
      favorites: library.favorites,
      remoteFavorites: library.remoteFavorites || [],
      favoritePlaylists: library.favoritePlaylists || [],
      remotePlaylists: library.remotePlaylists || [],
      remotePlayback: library.remotePlayback || null,
      lastSyncAt: library.lastSyncAt || 0
    },
    settings: {
      sync: {
        baseURL: settings.sync.baseURL || '',
        username: settings.sync.username || '',
        directory: settings.sync.directory || '/BeansMusic',
        auto: Boolean(settings.sync.auto),
        hasPassword: Boolean(settings.sync.password)
      },
      sources: {
        kugouCookie: settings.sources?.kugouCookie || '',
        bodianBaseURL: settings.sources?.bodianBaseURL || 'http://127.0.0.1:3213',
        bodianCookie: settings.sources?.bodianCookie || '',
        prefer: settings.sources?.prefer || 'kugou',
        allowCrossSource: settings.sources?.allowCrossSource !== false,
        autoCheckin: settings.sources?.autoCheckin !== false,
        autoDowngrade: settings.sources?.autoDowngrade !== false,
        autoUpdateSources: settings.sources?.autoUpdateSources !== false
      },
      effects: {
        enabled: settings.effects?.enabled !== false,
        mode: settings.effects?.mode || 'aurora',
        intensity: settings.effects?.intensity ?? 0.62
      },
      theme: settings.theme || 'dark',
      gradient: settings.gradient === true,
      island: {
        shape: settings.island?.shape === 'pill' ? 'pill' : 'notch',
        dock: ['top', 'bottom', 'left', 'right'].includes(settings.island?.dock) ? settings.island.dock : 'top',
        size: Math.min(140, Math.max(80, Number(settings.island?.size) || 100)),
        lyrics: settings.island?.lyrics !== false
      },
      playMode: settings.playMode || 'sequential',
      lastVolume: settings.lastVolume ?? 0.8,
      quality: settings.quality || '128k',
      streamLayer: settings.streamLayer || 'auto'
    },
    sync: sync.status()
  };
}


const STREAM_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

/**
 * 音质由高到低的降级顺序（对齐 iOS 端「优先所选音质，不可用自动降级」）。
 * 目标音质不在表里时，只在它自身尝试。
 */
/** 从歌单链接/ID 里解析出平台与歌单 ID（支持粘贴整段分享文案） */
function parsePlaylistRef(text, fallbackProvider = '') {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const url = (raw.match(/https?:\/\/[^\s，,）)"']+/) || [])[0] || raw;
  const pick = (provider, id) => (id ? { provider, id: String(id) } : null);

  let m = /music\.163\.com\/(?:#\/)?playlist[?/](\d+)/.exec(url) || /[?&]id=(\d+)/.exec(url);
  if (/music\.163\.com/.test(url) && m) return pick('netease', m[1]);

  m = /y\.qq\.com\/[^\s]*?(?:playlist|taoge)\/(\d+)/.exec(url) || /[?&]disstid=(\d+)/.exec(url);
  if (/y\.qq\.com|qq\.com\/n\/ryqq/.test(url) && m) return pick('qq', m[1]);

  m = /kugou\.com\/[^\s]*?(?:special|single)\/(\d+)/.exec(url) || /[?&]specialid=(\d+)/i.exec(url);
  if (/kugou\.com/.test(url) && m) return pick('kugou', m[1]);

  m = /kuwo\.cn\/playlist_detail\/(\d+)/.exec(url) || /[?&]pid=(\d+)/.exec(url);
  if (/kuwo\.cn/.test(url) && m) return pick('kuwo', m[1]);

  m = /music\.migu\.cn\/[^\s]*?playlist\/(\d+)/.exec(url);
  if (/migu\.cn/.test(url) && m) return pick('migu', m[1]);

  // 纯数字：用调用方指定的平台，默认网易云
  m = /^(\d{3,})$/.exec(raw);
  if (m) return pick(fallbackProvider || 'netease', m[1]);
  return null;
}

const QUALITY_ORDER = ['wav', 'flac', '320k', '128k'];
function qualityChainFor(target) {
  const index = QUALITY_ORDER.indexOf(target);
  if (index < 0) return [target];
  return QUALITY_ORDER.slice(index);
}

function decodeSong(raw) {
  if (!raw) return null;
  try {
    return JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

let bodianChild = null;

/** 波点服务没起就拉起来（只在本机回环，退出时跟随主进程） */
async function ensureBodianSidecar() {
  applySourceConfig();
  const probe = async () => {
    try {
      const response = await fetch(providers.bodian.baseURL + '/health', { signal: AbortSignal.timeout(1500) });
      return response.ok;
    } catch {
      return false;
    }
  };
  if (await probe()) return true;
  if (!bodianChild || bodianChild.exitCode !== null) {
    const entry = path.join(appDir_services(), 'bodian-api', 'start.mjs');
    if (!fs.existsSync(entry)) return false;
    const port = (() => {
      try {
        return String(new URL(providers.bodian.baseURL).port || 3213);
      } catch {
        return '3213';
      }
    })();
    bodianChild = spawn(process.execPath, [entry], {
      cwd: path.dirname(entry),
      // 打包后 execPath 是 Electron 主程序，跑 .mjs 波点服务同样需要这个开关
      env: { ...process.env, BODIAN_API_PORT: port, BEANS_PARENT_PID: String(process.pid), ELECTRON_RUN_AS_NODE: '1' },
      stdio: 'ignore',
      windowsHide: true
    });
    bodianChild.on('exit', () => {
      bodianChild = null;
    });
  }
  for (let i = 0; i < 20; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    if (await probe()) return true;
  }
  return false;
}

function appDir_services() {
  return path.join(path.dirname(url.fileURLToPath(import.meta.url)), 'services');
}

let kugouVipProbe = { at: 0, value: false };

/** 每日自动补签：酷狗 + 波点各签一次（听歌奖励一并），当天只跑一次 */
let autoCheckinRunning = false;
async function maybeAutoCheckin() {
  if (autoCheckinRunning) return;
  autoCheckinRunning = true;
  try {
    const settings = getSettings();
    const sources = settings.sources || {};
    if (sources.autoCheckin === false) return;
    const today = todayKey();
    if (sources.lastCheckinDate === today) return;

    const results = { kugou: null, bodian: null };
    applySourceConfig();

    if (sources.kugouCookie) {
      try {
        const earn = createKugouEarn({ cookie: sources.kugouCookie });
        const day = await earn.receiveDayVip();
        const listen = await earn.listenSongVip();
        results.kugou = `${day.message}；${listen.message}`;
      } catch (error) {
        results.kugou = `失败：${error.message}`;
      }
    }

    try {
      const bodianOk = await providers.bodian.available().catch(() => false);
      if (bodianOk) {
        const sign = await providers.bodian.request('/earn/sign', { method: 'POST', timeout: 40000 }).catch(() => null);
        if (sign) results.bodian = sign.message || (sign.ok ? '已签到' : '未签到');
      }
    } catch (error) {
      results.bodian = `失败：${error.message}`;
    }

    sources.lastCheckinDate = today;
    saveSettings();
    console.log('[auto-checkin]', today, JSON.stringify(results));
  } finally {
    autoCheckinRunning = false;
  }
}

/**
 * 每天 00:00–01:00 之间的一个随机时间点签到（当天固定，重启不会漂移）。
 * 错过了窗口就立刻补签，然后排到明天。
 */
let checkinTimer = null;
function checkinOffsetMs(dayKey) {
  let hash = 0;
  for (let i = 0; i < dayKey.length; i += 1) hash = (hash * 31 + dayKey.charCodeAt(i)) % 100000007;
  // 00:01:00 ~ 00:59:59，避开正点高峰
  return 60 * 1000 + (hash % (59 * 60 * 1000));
}

function scheduleAutoCheckin() {
  if (checkinTimer) clearTimeout(checkinTimer);
  const settings = getSettings();
  const sources = settings.sources || {};
  if (sources.autoCheckin === false) return;

  const now = new Date();
  const today = todayKey(now);
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const target = new Date(midnight.getTime() + checkinOffsetMs(today));

  let next = target;
  if (now >= target) {
    // 已过今天的随机点：今天还没签就补一次
    if (sources.lastCheckinDate !== today) {
      maybeAutoCheckin().catch(() => {});
    }
    next = new Date(target.getTime() + 24 * 60 * 60 * 1000);
  }

  const delay = Math.max(1000, next.getTime() - Date.now());
  const label = new Date(next).toLocaleString('zh-CN', { hour12: false });
  console.log(`[auto-checkin] 下次签到：${label}`);
  checkinTimer = setTimeout(() => {
    maybeAutoCheckin()
      .catch(() => {})
      .finally(() => scheduleAutoCheckin());
  }, delay);
  checkinTimer.unref?.();
}



/** 每次请求前把设置里的账号 / 波点地址注入平台实例 */
function applySourceConfig() {
  const config = getSettings().sources || {};
  if (providers.kugou) providers.kugou.cookie = config.kugouCookie || '';
  if (providers.bodian) {
    providers.bodian.setConfig({
      baseURL: config.bodianBaseURL || undefined,
      cookie: config.bodianCookie || ''
    });
  }
}

/**
 * 解析顺序（可关闭）：
 *   1. 该平台官方接口
 *   2. 其它平台同名曲（酷狗 VIP → 酷我 → 网易云 → 波点）
 *   3. 自定义音源脚本
 * 每一层失败都继续往下，只有全挂才返回 null。
 */
async function resolveStream(song, options = {}) {
  if (!song || !song.source) return null;
  applySourceConfig();
  const config = getSettings().sources || {};
  const tried = [];
  const requested = options.quality || config.quality || '128k';
  // 音质降级链：无损不可用自动退到 320k / 128k（可在设置里关闭）
  const allowDowngrade = config.autoDowngrade !== false;
  const qualityChain = allowDowngrade ? qualityChainFor(requested) : [requested];
  const forcedLayer = options.layer || ''; // native | cross | script
  const forcedProvider = options.provider || ''; // 指定跨平台兜底的目标平台

  const tryNative = async () => {
    const provider = getProvider(song.source);
    if (!provider?.stream) return;
    for (const quality of qualityChain) {
      try {
        const native = await provider.stream(song, { quality });
        if (native) return { ...native, via: provider.name, layer: 'native', quality };
      } catch (error) {
        tried.push(`${provider.name}(${quality}): ${error.message}`);
        console.warn('官方解析失败', song.source, quality, error.message);
      }
    }
  };

  const tryCross = async () => {
    if (config.allowCrossSource === false && !forcedProvider) return;
    const cross = await resolveFromOtherProviders(song, {
      exclude: [song.source],
      prefer: forcedProvider || undefined
    }).catch(() => null);
    if (cross) return { ...cross, layer: 'cross', quality };
    tried.push('跨平台同名：未命中');
  };

  const tryScript = async () => {
    const scripted = await scriptSources.resolveWithScripts(song, requested, qualityChain);
    if (scripted) return {
      url: scripted.url, referer: '', via: scripted.sourceName,
      layer: 'script', quality: scripted.quality
    };
    tried.push('自定义音源：未命中');
  };

  const steps = forcedLayer
    ? { native: [tryNative], cross: [tryCross], script: [tryScript] }[forcedLayer] || [tryNative, tryCross, tryScript]
    : [tryNative, tryCross, tryScript];
  for (const step of steps) {
    const result = await step();
    if (result) return result;
  }

  return { error: tried.join('；') };
}

async function proxyAudio(req, res, resolved) {
  const headers = { 'User-Agent': resolved.userAgent || STREAM_UA };
  if (req.headers.range) headers.Range = req.headers.range;
  if (resolved.referer) headers.Referer = resolved.referer;
  // 酷狗会员直链的 CDN 会校验登录态，必须把 Cookie 透传过去
  if (resolved.cookie) headers.Cookie = resolved.cookie;
  const upstream = await fetch(resolved.url, { headers, redirect: 'follow' });
  if (!upstream.ok && upstream.status !== 206) {
    res.writeHead(upstream.status);
    res.end('upstream error');
    return;
  }
  // 有些 CDN 返回 application/octet-stream，按扩展名兜一层，浏览器才肯直接播
  let contentType = upstream.headers.get('content-type') || '';
  if (!contentType || contentType.includes('octet-stream') || contentType.includes('text/plain')) {
    const lower = String(resolved.url).toLowerCase();
    if (lower.includes('.flac')) contentType = 'audio/flac';
    else if (lower.includes('.m4a')) contentType = 'audio/mp4';
    else if (lower.includes('.ogg')) contentType = 'audio/ogg';
    else contentType = 'audio/mpeg';
  }
  const out = {
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    // 让前端知道这条地址是哪一层拿到的（native / cross / script）
    'X-Beans-Via': encodeURIComponent(resolved.via || ''),
    'X-Beans-Layer': resolved.layer || 'native',
    'X-Beans-Quality': resolved.quality || ''
  };
  const length = upstream.headers.get('content-length');
  const range = upstream.headers.get('content-range');
  if (length) out['Content-Length'] = length;
  if (range) out['Content-Range'] = range;
  res.writeHead(upstream.status, out);
  if (req.method === 'HEAD' || !upstream.body) {
    res.end();
    return;
  }
  Readable.fromWeb(upstream.body).pipe(res);
}

/**
 * 轻量 TTL 缓存 + 请求去重：切换平台/歌单时命中缓存可瞬间返回，
 * 同一 key 的并发请求合并成一个，避免重复打外网（波点服务尤其慢）。
 */
const apiCache = new Map(); // key -> { at, value }
const apiInflight = new Map(); // key -> Promise
const CACHE_TTL = {
  home: 5 * 60 * 1000,
  playlists: 5 * 60 * 1000,
  categories: 30 * 60 * 1000,
  providers: 60 * 1000
};

async function cached(group, key, producer) {
  const cacheKey = `${group}:${key}`;
  const hit = apiCache.get(cacheKey);
  const ttl = CACHE_TTL[group] ?? 60000;
  if (hit && Date.now() - hit.at < ttl) return hit.value;
  if (apiInflight.has(cacheKey)) return apiInflight.get(cacheKey);
  const task = (async () => {
    try {
      const value = await producer();
      apiCache.set(cacheKey, { at: Date.now(), value });
      return value;
    } finally {
      apiInflight.delete(cacheKey);
    }
  })();
  apiInflight.set(cacheKey, task);
  return task;
}

function invalidateCache(group) {
  if (!group) { apiCache.clear(); return; }
  for (const key of apiCache.keys()) {
    if (key.startsWith(group + ':')) apiCache.delete(key);
  }
}

/** 汇总单个平台的首页三件套：每日推荐 / 排行榜 / 歌单，酷狗顺手补封面 */
async function collectProviderHome(provider) {
  const [daily, toplists, playlists] = await Promise.allSettled([
    provider.daily ? provider.daily() : Promise.resolve([]),
    provider.toplists ? provider.toplists() : Promise.resolve([]),
    provider.playlists ? provider.playlists() : Promise.resolve([])
  ]);
  const dailyList = daily.status === 'fulfilled' ? daily.value : [];
  const toplistList = toplists.status === 'fulfilled' ? toplists.value : [];
  const playlistList = playlists.status === 'fulfilled' ? playlists.value : [];
  if (provider.id === 'kugou') {
    await enrichCovers(dailyList, 12).catch(() => {});
    // 酷狗榜单封面是占位图，取第一首歌封面补齐
    await enrichToplistCovers(provider, toplistList, 10).catch(() => {});
  }
  return { daily: dailyList, toplists: toplistList, playlists: playlistList };
}

async function handleAPI(req, res, pathname, query) {

  if (pathname === '/api/providers') {
    applySourceConfig();
    return sendJSON(res, 200, {
      providers: providerList(),
      bodianConnected: await providers.bodian.available().catch(() => false)
    });
  }

  if (pathname === '/api/home') {
    const providerId = query.get('provider') || 'aggregate';
    const force = query.get('refresh') === '1';
    if (force) invalidateCache('home');

    const build = async () => {
      // 聚合：并行取所有在线平台，按平台轮转交错合并，每条数据带 source 供前端打徽标
      if (providerId === 'aggregate') {
        const ids = ['kugou', 'netease', 'kuwo'];
        const bodianUp = await Promise.race([
          providers.bodian.available().catch(() => false),
          new Promise((resolve) => setTimeout(() => resolve(false), 1200))
        ]);
        if (bodianUp) ids.push('bodian');
        const settled = await Promise.allSettled(ids.map(async (id) => {
          const p = getProvider(id);
          if (!p) return null;
          const data = await collectProviderHome(p);
          for (const item of data.daily) item.source = item.source || id;
          for (const item of data.toplists) item.source = item.source || id;
          for (const item of data.playlists) item.source = item.source || id;
          return data;
        }));
        const groups = settled.filter((r) => r.status === 'fulfilled' && r.value).map((r) => r.value);
        const interleave = (key, limit) => {
          const arrays = groups.map((g) => g[key] || []);
          const out = [];
          const max = Math.max(0, ...arrays.map((a) => a.length));
          for (let i = 0; i < max && out.length < limit; i += 1) {
            for (const arr of arrays) {
              if (arr[i] && out.length < limit) out.push(arr[i]);
            }
          }
          return out;
        };
        const daily = interleave('daily', 24);
        // 部分平台的推荐项没有封面（波点 / 酷狗的部分榜单），按「歌名+歌手」补一次，
        // 结果会进 coverResolve 的持久缓存，后续请求不再联网。
        await enrichCovers(daily, 10).catch(() => {});
        return {
          provider: 'aggregate',
          name: '聚合',
          daily,
          toplists: interleave('toplists', 12),
          playlists: interleave('playlists', 12)
        };
      }

      const provider = getProvider(providerId) || getProvider('netease');
      const data = await collectProviderHome(provider);
      await enrichCovers(data.daily, 10).catch(() => {});
      // 单平台也要给每条数据打上 source，否则前端播放时无法判断走哪个解析器
      for (const item of data.daily) item.source = item.source || provider.id;
      for (const item of data.toplists) item.source = item.source || provider.id;
      for (const item of data.playlists) item.source = item.source || provider.id;
      return { provider: provider.id, name: provider.name, ...data };
    };

    const payload = force
      ? await build()
      : await cached('home', providerId, build);
    return sendJSON(res, 200, payload);
  }

  if (pathname === '/api/search') {
    const keyword = (query.get('q') || '').trim();
    const providerId = query.get('provider') || 'all';
    if (!keyword) return sendJSON(res, 200, { groups: [], merged: [] });
    if (providerId === 'all') {
      const all = await searchAll(keyword);
      for (const group of all.groups) {
        if (group.provider === 'kugou') await enrichCovers(group.songs, 12).catch(() => {});
      }
      return sendJSON(res, 200, all);
    }
    const provider = getProvider(providerId);
    if (!provider) return sendJSON(res, 404, { message: '未知平台' });
    try {
      const songs = await provider.search(keyword);
      if (provider.id === 'kugou') await enrichCovers(songs, 12).catch(() => {});
      return sendJSON(res, 200, { groups: [{ provider: provider.id, name: provider.name, songs }], merged: songs });
    } catch (error) {
      return sendJSON(res, 200, { groups: [], merged: [], error: error.message });
    }
  }

  if (pathname === '/api/toplist') {
    const provider = getProvider(query.get('provider') || '');
    if (!provider?.toplist) return sendJSON(res, 404, { message: '平台不支持榜单' });
    const result = await provider.toplist(query.get('id') || '');
    if (Array.isArray(result?.songs)) {
      for (const song of result.songs) song.source = song.source || provider.id;
    }
    if (provider.id === 'kugou' && Array.isArray(result?.songs)) {
      await enrichCovers(result.songs, 20).catch(() => {});
    }
    return sendJSON(res, 200, result);
  }

  if (pathname === '/api/playlist') {
    const provider = getProvider(query.get('provider') || '');
    if (!provider?.playlist) return sendJSON(res, 404, { message: '平台不支持歌单' });
    const data = await provider.playlist(query.get('id') || '');
    if (Array.isArray(data?.songs)) {
      for (const song of data.songs) song.source = song.source || provider.id;
    }
    return sendJSON(res, 200, data);
  }

  if (pathname === '/api/playlist-categories') {
    const id = query.get('provider') || 'netease';
    const build = async () => {
      // 聚合与无分类能力的平台沿用网易云分类（歌单广场实际由网易云提供）
      const provider = getProvider(id === 'aggregate' ? 'netease' : id) || getProvider('netease');
      if (!provider?.playlistCategories) return { categories: [] };
      try {
        return { categories: await provider.playlistCategories() };
      } catch (error) {
        return { categories: [], error: error.message };
      }
    };
    return sendJSON(res, 200, await cached('categories', id, build));
  }

  if (pathname === '/api/online-playlists') {
    const id = query.get('provider') || 'netease';
    const cat = query.get('cat') || '';
    const offset = Number(query.get('offset') || 0);
    const build = async () => {
      // 聚合 = 网易云精品歌单广场；有分类能力的平台走自身；其余平台用榜单当歌单展示
      const effectiveId = id === 'aggregate' ? 'netease' : id;
      const provider = getProvider(effectiveId);
      if (!provider) return { playlists: [], total: 0 };
      try {
        let playlists = [];
        let kind = 'playlist';
        if (provider.playlistsByCategory) {
          playlists = await provider.playlistsByCategory(cat, 40, offset);
        } else if (provider.toplists) {
          playlists = await provider.toplists();
          kind = 'toplist';
        }
        playlists = playlists.map((item) => ({ ...item, source: item.source || effectiveId, kind }));
        if (effectiveId === 'kugou' && kind === 'toplist') {
          await enrichToplistCovers(provider, playlists, 12).catch(() => {});
        }
        return { playlists, cat, kind };
      } catch (error) {
        return { playlists: [], cat, error: error.message };
      }
    };
    return sendJSON(res, 200, await cached('playlists', `${id}:${cat}:${offset}`, build));
  }

  if (pathname === '/api/hot-search') {
    const provider = getProvider(query.get('provider') || 'netease');
    if (!provider?.hotSearch) return sendJSON(res, 200, { hots: [] });
    try {
      const hots = await provider.hotSearch();
      return sendJSON(res, 200, { hots });
    } catch {
      return sendJSON(res, 200, { hots: [] });
    }
  }

  if (pathname === '/api/online-detail') {
    applySourceConfig();
    const provider = getProvider(query.get('source') || '');
    if (!provider?.detail) return sendJSON(res, 200, { ok: false });
    try {
      const detail = await provider.detail(query.get('id') || '');
      return sendJSON(res, 200, {
        ok: true,
        coverURL: detail.coverURL || '',
        duration: detail.duration || 0,
        album: detail.album || ''
      });
    } catch (error) {
      return sendJSON(res, 200, { ok: false, message: error.message });
    }
  }

  if (pathname === '/api/online-lyric') {
    const provider = getProvider(query.get('source') || '');
    if (!provider?.lyric) return sendJSON(res, 200, { lines: [] });
    try {
      return sendJSON(res, 200, {
        lines: await provider.lyric({
          id: query.get('id') || '',
          name: query.get('name') || '',
          artists: query.get('artists') || '',
          duration: Number(query.get('duration') || 0)
        })
      });
    } catch {
      return sendJSON(res, 200, { lines: [] });
    }
  }

  if (pathname === '/api/stream') {
    const song = decodeSong(query.get('song'));
    const resolved = await resolveStream(song, {
      quality: query.get('quality') || '',
      layer: query.get('layer') || '',
      provider: query.get('provider') || ''
    });
    if (!resolved || resolved.error) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, message: resolved?.error || '没有可用的播放地址' }));
      return;
    }
    return proxyAudio(req, res, resolved);
  }

  if (pathname === '/api/providers/status') {
    applySourceConfig();
    const kugouInfo = await providers.kugou.profile().catch(() => ({ loggedIn: false }));
    // 会员权益没有稳定字段，拿一首已知 VIP 曲探一次，结果缓存 10 分钟
    if (kugouInfo.loggedIn && !kugouInfo.vip) {
      const now = Date.now();
      if (!kugouVipProbe.at || now - kugouVipProbe.at > 600000) {
        const probed = await providers.kugou.signedURL('1f7e7659b9fff4fb6f71562a61bbc25f', 32029513, 958909)
          .then(() => true)
          .catch(() => false);
        kugouVipProbe = { at: now, value: probed };
      }
      kugouInfo.vip = kugouVipProbe.value;
    }
    const bodianOk = await providers.bodian.available().catch(() => false);
    const bodianInfo = bodianOk
      ? await providers.bodian.request('/status').catch(() => ({}))
      : {};
    return sendJSON(res, 200, {
      kugou: { loggedIn: Boolean(kugouInfo.loggedIn), nickname: kugouInfo.nickname || '', vip: Boolean(kugouInfo.vip) },
      bodian: {
        connected: bodianOk,
        loggedIn: Boolean(bodianInfo.loggedIn),
        nickname: bodianInfo.nickname || '',
        baseURL: providers.bodian.baseURL
      },
      prefer: (getSettings().sources || {}).prefer || 'kugou'
    });
  }

  if (pathname === '/api/bodian/earn/status') {
    applySourceConfig();
    if (!(await ensureBodianSidecar())) return sendJSON(res, 200, { ok: false, message: '波点未启动' });
    try {
      return sendJSON(res, 200, await providers.bodian.request('/earn/status'));
    } catch (error) {
      return sendJSON(res, 200, { ok: false, message: error.message });
    }
  }

  if (pathname === '/api/bodian/earn/sign' && req.method === 'POST') {
    applySourceConfig();
    if (!(await ensureBodianSidecar())) return sendJSON(res, 200, { ok: false, message: '波点未启动' });
    try {
      return sendJSON(res, 200, await providers.bodian.request('/earn/sign', { method: 'POST', timeout: 40000 }));
    } catch (error) {
      return sendJSON(res, 200, { ok: false, message: error.message });
    }
  }

  if (pathname === '/api/bodian/earn/daily' && req.method === 'POST') {
    applySourceConfig();
    if (!(await ensureBodianSidecar())) return sendJSON(res, 200, { ok: false, message: '波点未启动' });
    try {
      return sendJSON(res, 200, await providers.bodian.request('/earn/daily', { method: 'POST', timeout: 90000 }));
    } catch (error) {
      return sendJSON(res, 200, { ok: false, message: error.message });
    }
  }

  if (pathname === '/api/bodian/login/qr') {
    applySourceConfig();
    const alive = await ensureBodianSidecar();
    if (!alive) {
      return sendJSON(res, 200, { ok: false, message: '波点启动失败，请检查 node 与 services/bodian-api 依赖' });
    }
    try {
      const qr = await providers.bodian.request('/login/qr', { method: 'POST' });
      return sendJSON(res, 200, {
        ok: Boolean(qr?.ok),
        key: qr?.key || '',
        image: qr?.image || '',
        expiresIn: qr?.expiresIn || 180,
        message: qr?.message || ''
      });
    } catch (error) {
      return sendJSON(res, 200, { ok: false, message: '波点返回异常：' + error.message });
    }
  }

  if (pathname === '/api/bodian/login/qr/check') {
    applySourceConfig();
    try {
      const result = await providers.bodian.request(`/login/qr/check?key=${encodeURIComponent(query.get('key') || '')}`);
      if (Number(result?.status) === 4) {
        // 登录态由波点自己落盘，主服务只需要刷新一下配置
        applySourceConfig();
      }
      return sendJSON(res, 200, {
        ok: result?.ok !== false,
        status: Number(result?.status ?? -1),
        message: result?.message || '等待扫码'
      });
    } catch (error) {
      return sendJSON(res, 200, { ok: false, status: -1, message: error.message });
    }
  }

  if (pathname === '/api/bodian/login/qr/cancel' && req.method === 'POST') {
    applySourceConfig();
    try {
      await providers.bodian.request(`/login/qr/cancel?key=${encodeURIComponent(query.get('key') || '')}`, { method: 'POST', timeout: 3000 });
    } catch {
      // 取消是尽力而为：波点服务可能已经退出
    }
    return sendJSON(res, 200, { ok: true });
  }

  if (pathname === '/api/kugou/login/qr' && req.method === 'POST') {
    try {
      const qr = await createLoginQR();
      return sendJSON(res, 200, { ok: true, ...qr });
    } catch (error) {
      return sendJSON(res, 200, { ok: false, message: error.message });
    }
  }

  if (pathname === '/api/kugou/login/qr/check') {
    try {
      const result = await checkLoginQR(query.get('key') || '');
      if (result.status === 4) applySourceConfig();
      return sendJSON(res, 200, { ok: true, ...result });
    } catch (error) {
      return sendJSON(res, 200, { ok: false, status: -1, message: error.message });
    }
  }

  if (pathname === '/api/kugou/diag') {
    applySourceConfig();
    const hash = query.get('hash') || '';
    const provider = providers.kugou;
    const out = { hash, cookieKeys: [], detail: null, signed: null };
    const cookie = provider.cookie || '';
    out.cookieKeys = cookie.split(';').map((part) => part.split('=')[0].trim()).filter(Boolean);
    try {
      out.detail = await provider.detail(hash);
    } catch (error) {
      out.detail = { error: error.message };
    }
    if (provider.cookie) {
      try {
        out.signed = { url: (await provider.signedURL(hash, 0, 0)) ? 'ok' : 'empty' };
      } catch (error) {
        out.signed = { error: error.message };
      }
    }
    return sendJSON(res, 200, out);
  }

  if (pathname === '/api/kugou/earn/status') {
    applySourceConfig();
    const cookie = (getSettings().sources || {}).kugouCookie || '';
    if (!cookie) return sendJSON(res, 200, { ok: false, message: '酷狗未登录' });
    const earn = createKugouEarn({ cookie });
    return sendJSON(res, 200, await earn.vipDetail());
  }

  if (pathname === '/api/kugou/earn/sign' && req.method === 'POST') {
    applySourceConfig();
    const cookie = (getSettings().sources || {}).kugouCookie || '';
    if (!cookie) return sendJSON(res, 200, { ok: false, message: '酷狗未登录' });
    const earn = createKugouEarn({ cookie });
    const day = await earn.receiveDayVip();
    const listen = await earn.listenSongVip();
    const detail = await earn.vipDetail();
    return sendJSON(res, 200, {
      ok: day.ok,
      day,
      listen,
      vipEndTime: detail.vipEndTime || ''
    });
  }

  if (pathname === '/api/kugou/profile') {
    applySourceConfig();
    return sendJSON(res, 200, await providers.kugou.profile().catch(() => ({ loggedIn: false })));
  }

  if (pathname === '/api/sources' && req.method === 'GET') {
    return sendJSON(res, 200, { sources: scriptSources.listSources() });
  }

  if (pathname === '/api/sources' && req.method === 'POST') {
    const body = await readBody(req);
    let script = body.script || '';
    let name = body.name || '';
    if (!script && body.importURL) {
      const response = await fetch(body.importURL, { headers: { 'User-Agent': STREAM_UA }, signal: AbortSignal.timeout(15000) });
      script = await response.text();
      if (!name) {
        try {
          const pathnameOfUrl = new URL(body.importURL).pathname.split('/').pop() || '远程音源';
          name = decodeURIComponent(pathnameOfUrl).replace(/\.js$/i, '');
        } catch { name = '远程音源'; }
      }
    }
    if (!script.trim()) return sendJSON(res, 400, { ok: false, message: '缺少脚本内容' });
    const source = scriptSources.addSource({
      name: name || '未命名音源',
      platform: body.platform || 'all',
      script,
      updateURL: body.importURL || body.updateURL || '',
      quality: body.quality || '128k'
    });
    return sendJSON(res, 200, { ok: true, source: { id: source.id, name: source.name } });
  }

  // 多音源管理：批量导入 / 导出 / 优先级排序
  if (pathname === '/api/sources/import' && req.method === 'POST') {
    const body = await readBody(req);
    try {
      const added = scriptSources.importSources(body.sources ?? body.text ?? '');
      return sendJSON(res, 200, { ok: true, added });
    } catch (error) {
      return sendJSON(res, 200, { ok: false, message: error.message });
    }
  }
  if (pathname === '/api/sources/export' && req.method === 'GET') {
    return sendJSON(res, 200, { ok: true, sources: scriptSources.exportSources() });
  }
  if (pathname === '/api/sources/move' && req.method === 'POST') {
    const body = await readBody(req);
    scriptSources.moveSource(body.id, body.direction);
    return sendJSON(res, 200, { ok: true, sources: scriptSources.listSources() });
  }
  if (pathname === '/api/sources/check-update' && req.method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    try {
      if (body.id) {
        const result = await scriptSources.checkUpdate(body.id);
        return sendJSON(res, 200, { ok: true, results: [result], sources: scriptSources.listSources() });
      }
      const results = await scriptSources.checkAllUpdates();
      return sendJSON(res, 200, { ok: true, results, sources: scriptSources.listSources() });
    } catch (error) {
      return sendJSON(res, 200, { ok: false, message: error.message });
    }
  }

  const sourceMatch = /^\/api\/sources\/([^/]+)(\/test)?$/.exec(pathname);
  if (sourceMatch) {
    const id = decodeURIComponent(sourceMatch[1]);
    if (sourceMatch[2] && req.method === 'POST') {
      const body = await readBody(req);
      try {
        return sendJSON(res, 200, await scriptSources.testSource(id, body.song, body.quality));
      } catch (error) {
        return sendJSON(res, 200, { ok: false, message: error.message });
      }
    }
    if (req.method === 'PATCH') {
      const body = await readBody(req);
      const source = scriptSources.updateSource(id, body);
      return sendJSON(res, 200, { ok: true, source: { id: source.id, name: source.name } });
    }
    if (req.method === 'DELETE') {
      scriptSources.removeSource(id);
      return sendJSON(res, 200, { ok: true });
    }
  }

  if (pathname === '/api/health') return sendJSON(res, 200, { ok: true, app: 'beans-desktop' });
  if (pathname === '/api/state') return sendJSON(res, 200, statePayload());

  if (pathname === '/api/scan' && req.method === 'POST') {
    const library = getLibrary();
    library.tracks = scanFolders(library.folders, library.tracks);
    saveLibraryNow();
    return sendJSON(res, 200, { ok: true, count: library.tracks.length });
  }

  if (pathname === '/api/folders' && req.method === 'POST') {
    const body = await readBody(req);
    let folder = String(body.path || '').trim();
    if (!folder && body.pick) folder = await pickFolder();
    if (!folder) return sendJSON(res, 200, { ok: false, message: '未选择文件夹' });
    if (!fs.existsSync(folder)) return sendJSON(res, 200, { ok: false, message: '文件夹不存在' });
    const library = getLibrary();
    if (!library.folders.includes(folder)) {
      library.folders.push(folder);
      library.tracks = scanFolders(library.folders, library.tracks);
      saveLibraryNow();
    }
    return sendJSON(res, 200, { ok: true, folders: library.folders, count: library.tracks.length });
  }

  if (pathname === '/api/folders' && req.method === 'DELETE') {
    const body = await readBody(req);
    const library = getLibrary();
    library.folders = library.folders.filter((f) => f !== body.path);
    library.tracks = scanFolders(library.folders, library.tracks);
    saveLibraryNow();
    return sendJSON(res, 200, { ok: true, folders: library.folders, count: library.tracks.length });
  }

  if (pathname === '/api/playlists' && req.method === 'POST') {
    const body = await readBody(req);
    const library = getLibrary();
    const name = String(body.name || '新建歌单').trim() || '新建歌单';
    const playlist = {
      id: 'pl_' + crypto.randomBytes(5).toString('hex'),
      name,
      trackIds: [],
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    library.playlists.unshift(playlist);
    saveLibrary();
    return sendJSON(res, 200, { ok: true, playlist });
  }

  const playlistMatch = /^\/api\/playlists\/([^/]+)(?:\/(tracks)(?:\/([^/]+))?)?$/.exec(pathname);
  if (playlistMatch) {
    const library = getLibrary();
    const playlist = library.playlists.find((item) => item.id === decodeURIComponent(playlistMatch[1]));
    if (!playlist) return sendJSON(res, 404, { ok: false, message: '歌单不存在' });

    if (!playlistMatch[2]) {
      if (req.method === 'PATCH') {
        const body = await readBody(req);
        if (body.name) playlist.name = String(body.name).trim() || playlist.name;
        if (Array.isArray(body.trackIds)) playlist.trackIds = body.trackIds;
        playlist.updatedAt = Date.now();
        saveLibrary();
        return sendJSON(res, 200, { ok: true, playlist });
      }
      if (req.method === 'DELETE') {
        library.playlists = library.playlists.filter((item) => item.id !== playlist.id);
        saveLibrary();
        return sendJSON(res, 200, { ok: true });
      }
    }

    if (playlistMatch[2] === 'tracks') {
      const trackId = playlistMatch[3] ? decodeURIComponent(playlistMatch[3]) : '';
      if (req.method === 'POST') {
        const body = await readBody(req);
        const ids = Array.isArray(body.trackIds) ? body.trackIds : [body.trackId || trackId];
        for (const id of ids.filter(Boolean)) {
          if (!playlist.trackIds.includes(id)) playlist.trackIds.push(id);
        }
        playlist.updatedAt = Date.now();
        saveLibrary();
        return sendJSON(res, 200, { ok: true, playlist });
      }
      if (req.method === 'DELETE' && trackId) {
        playlist.trackIds = playlist.trackIds.filter((id) => id !== trackId);
        playlist.updatedAt = Date.now();
        saveLibrary();
        return sendJSON(res, 200, { ok: true, playlist });
      }
    }
  }

  if (pathname === '/api/favorites' && req.method === 'POST') {
    const body = await readBody(req);
    const library = getLibrary();
    const id = body.trackId;
    if (id) {
      if (library.favorites.includes(id)) library.favorites = library.favorites.filter((x) => x !== id);
      else library.favorites.push(id);
      saveLibrary();
    }
    // 在线歌曲收藏：按 source + id 去重，存整条歌曲信息，离线也能看到
    if (body.song && body.song.source && body.song.id) {
      const key = `${body.song.source}-${body.song.id}`;
      const exists = library.remoteFavorites.some((item) => `${item.source}-${item.id}` === key);
      if (exists) library.remoteFavorites = library.remoteFavorites.filter((item) => `${item.source}-${item.id}` !== key);
      else library.remoteFavorites.unshift({ ...body.song, savedAt: Date.now() });
      saveLibrary();
    }
    return sendJSON(res, 200, {
      ok: true,
      favorites: library.favorites,
      remoteFavorites: library.remoteFavorites
    });
  }

  // 收藏 / 取消收藏歌单（在线歌单）
  if (pathname === '/api/favorites/playlists' && req.method === 'POST') {
    const body = await readBody(req);
    const library = getLibrary();
    const playlist = body.playlist || {};
    if (!playlist.id) return sendJSON(res, 400, { ok: false, message: '缺少歌单信息' });
    const key = `${playlist.source || 'netease'}-${playlist.id}`;
    const exists = library.favoritePlaylists.some((item) => `${item.source || 'netease'}-${item.id}` === key);
    if (exists) {
      library.favoritePlaylists = library.favoritePlaylists.filter((item) => `${item.source || 'netease'}-${item.id}` !== key);
    } else {
      library.favoritePlaylists.unshift({
        id: String(playlist.id),
        name: playlist.name || '未命名歌单',
        cover: playlist.coverURL || playlist.cover || '',
        source: playlist.source || 'netease',
        kind: playlist.kind || 'playlist',
        trackCount: playlist.trackCount || 0,
        playCount: playlist.playCount || 0,
        savedAt: Date.now()
      });
    }
    saveLibrary();
    return sendJSON(res, 200, { ok: true, favoritePlaylists: library.favoritePlaylists });
  }

  // 从音乐库移除歌曲（只删索引，不动磁盘文件）
  if (pathname === '/api/library/remove-tracks' && req.method === 'POST') {
    const body = await readBody(req);
    const ids = Array.isArray(body.ids) ? body.ids : [];
    if (!ids.length) return sendJSON(res, 400, { ok: false, message: '没有选中歌曲' });
    const library = getLibrary();
    const drop = new Set(ids);
    library.tracks = library.tracks.filter((track) => !drop.has(track.id));
    library.favorites = library.favorites.filter((id) => !drop.has(id));
    for (const playlist of library.playlists) {
      playlist.trackIds = (playlist.trackIds || []).filter((id) => !drop.has(id));
    }
    saveLibrary();
    return sendJSON(res, 200, { ok: true, removed: ids.length, count: library.tracks.length });
  }

  // 从平台导入歌单到本地（粘贴链接或 ID）
  if (pathname === '/api/library/import-playlist' && req.method === 'POST') {
    const body = await readBody(req);
    const parsed = parsePlaylistRef(body.text || '', body.provider || '');
    if (!parsed) return sendJSON(res, 200, { ok: false, message: '没识别出歌单，请粘贴歌单链接或 ID' });
    const provider = getProvider(parsed.provider);
    if (!provider?.playlist) return sendJSON(res, 200, { ok: false, message: '该平台暂不支持导入歌单' });
    try {
      const data = await provider.playlist(parsed.id);
      const songs = (data?.songs || []).map((song) => ({ ...song, source: song.source || parsed.provider }));
      const library = getLibrary();
      const id = 'pl_' + Date.now().toString(36);
      library.playlists.push({
        id,
        name: data?.name || body.name || '导入的歌单',
        trackIds: [],
        remoteSongs: songs,
        source: parsed.provider,
        importedAt: Date.now()
      });
      saveLibrary();
      return sendJSON(res, 200, { ok: true, id, name: data?.name || '导入的歌单', count: songs.length });
    } catch (error) {
      return sendJSON(res, 200, { ok: false, message: '导入失败：' + error.message });
    }
  }

  const durationMatch = /^\/api\/tracks\/([^/]+)\/duration$/.exec(pathname);
  if (durationMatch && req.method === 'POST') {
    const body = await readBody(req);
    const library = getLibrary();
    const track = library.tracks.find((item) => item.id === decodeURIComponent(durationMatch[1]));
    if (track && Number(body.duration) > 0) {
      track.duration = Number(body.duration);
      saveLibrary();
    }
    return sendJSON(res, 200, { ok: true });
  }

  if (pathname === '/api/settings' && req.method === 'PUT') {
    const body = await readBody(req);
    const settings = getSettings();
    if (body.sync) {
      const incoming = body.sync;
      if (typeof incoming.baseURL === 'string') settings.sync.baseURL = incoming.baseURL.trim();
      if (typeof incoming.username === 'string') settings.sync.username = incoming.username.trim();
      if (typeof incoming.directory === 'string') settings.sync.directory = incoming.directory.trim() || '/BeansMusic';
      if (typeof incoming.auto === 'boolean') settings.sync.auto = incoming.auto;
      if (typeof incoming.password === 'string' && incoming.password.length > 0) settings.sync.password = incoming.password;
      if (incoming.clearPassword) settings.sync.password = '';
    }
    if (body.sources) {
      const incoming = body.sources;
      const target = getSettings().sources;
      if (typeof incoming.kugouCookie === 'string') target.kugouCookie = incoming.kugouCookie.trim();
      if (typeof incoming.bodianBaseURL === 'string') target.bodianBaseURL = incoming.bodianBaseURL.trim() || 'http://127.0.0.1:3213';
      if (typeof incoming.bodianCookie === 'string') target.bodianCookie = incoming.bodianCookie.trim();
      if (typeof incoming.prefer === 'string') target.prefer = incoming.prefer;
      if (typeof incoming.allowCrossSource === 'boolean') target.allowCrossSource = incoming.allowCrossSource;
      if (typeof incoming.autoCheckin === 'boolean') target.autoCheckin = incoming.autoCheckin;
    }
    if (body.effects) {
      const incoming = body.effects;
      const target = getSettings().effects;
      if (typeof incoming.enabled === 'boolean') target.enabled = incoming.enabled;
      if (typeof incoming.mode === 'string') target.mode = incoming.mode;
      if (typeof incoming.intensity === 'number') target.intensity = Math.min(1, Math.max(0.1, incoming.intensity));
    }
    if (typeof body.theme === 'string') settings.theme = body.theme;
    if (typeof body.gradient === 'boolean') settings.gradient = body.gradient;
    if (body.island && typeof body.island === 'object') {
      const island = { ...(settings.island || {}) };
      if (body.island.shape === 'notch' || body.island.shape === 'pill') island.shape = body.island.shape;
      if (['top', 'bottom', 'left', 'right'].includes(body.island.dock)) island.dock = body.island.dock;
      if (typeof body.island.size === 'number') island.size = Math.min(140, Math.max(80, Math.round(body.island.size)));
      if (typeof body.island.lyrics === 'boolean') island.lyrics = body.island.lyrics;
      settings.island = island;
    }
    if (typeof body.playMode === 'string') settings.playMode = body.playMode;
    if (typeof body.lastVolume === 'number') settings.lastVolume = body.lastVolume;
    if (typeof body.quality === 'string' && ['128k', '320k', 'flac', 'wav'].includes(body.quality)) settings.quality = body.quality;
    if (typeof body.streamLayer === 'string' && ['auto', 'native', 'cross', 'script'].includes(body.streamLayer)) settings.streamLayer = body.streamLayer;
    if (typeof body.autoDowngrade === 'boolean') {
      settings.sources = settings.sources || {};
      settings.sources.autoDowngrade = body.autoDowngrade;
    }
    if (typeof body.autoUpdateSources === 'boolean') {
      settings.sources = settings.sources || {};
      settings.sources.autoUpdateSources = body.autoUpdateSources;
    }
    saveSettings();
    sync.startAutoSync();
    if (body.sources && typeof body.sources.autoCheckin === 'boolean') scheduleAutoCheckin();
    return sendJSON(res, 200, { ok: true });
  }

  if (pathname === '/api/sync/test' && req.method === 'POST') {
    return sendJSON(res, 200, await sync.testConnection());
  }
  if (pathname === '/api/sync/now' && req.method === 'POST') {
    return sendJSON(res, 200, await sync.syncNow());
  }
  if (pathname === '/api/sync/status') {
    return sendJSON(res, 200, sync.status());
  }
  if (pathname === '/api/playback' && req.method === 'POST') {
    const body = await readBody(req);
    sync.setPlayback(body);
    return sendJSON(res, 200, { ok: true });
  }

  if (pathname === '/api/lyrics') {
    const library = getLibrary();
    const trackId = query.get('trackId');
    const track = library.tracks.find((item) => item.id === trackId);
    if (!track) return sendJSON(res, 404, { ok: false, lines: [] });
    const lrcPath = findSidecarLyrics(track.path);
    if (!lrcPath) return sendJSON(res, 200, { ok: true, lines: [], hasLyrics: false });
    try {
      const text = fs.readFileSync(lrcPath, 'utf8');
      return sendJSON(res, 200, { ok: true, lines: parseLRC(text), hasLyrics: true });
    } catch {
      return sendJSON(res, 200, { ok: true, lines: [], hasLyrics: false });
    }
  }

  if (pathname === '/api/remote-lyrics') {
    const source = query.get('source') || '';
    const id = query.get('id') || '';
    if (source !== 'netease' || !id) return sendJSON(res, 200, { ok: true, lines: [] });
    try {
      const response = await fetch(
        'https://music.163.com/api/song/lyric?id=' + encodeURIComponent(id) + '&lv=1&kv=1&tv=-1',
        {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/134.0.0.0 Safari/537.36',
            Referer: 'https://music.163.com/'
          },
          signal: AbortSignal.timeout(8000)
        }
      );
      const json = await response.json();
      const lrc = json?.lrc?.lyric || '';
      const translation = json?.tlyric?.lyric || '';
      const lines = parseLRC(lrc);
      if (translation) {
        const map = new Map(parseLRC(translation).map((line) => [Math.round(line.time * 100), line.text]));
        for (const line of lines) {
          const key = Math.round(line.time * 100);
          if (map.has(key)) line.translation = map.get(key);
        }
      }
      return sendJSON(res, 200, { ok: true, lines });
    } catch {
      return sendJSON(res, 200, { ok: true, lines: [] });
    }
  }

  if (pathname === '/api/pick-folder' && req.method === 'POST') {
    const folder = await pickFolder();
    return sendJSON(res, 200, { ok: Boolean(folder), path: folder });
  }

  if (pathname === '/api/test/report' && req.method === 'POST') {
    const body = await readBody(req);
    const file = path.join(appDir(), 'test-report.json');
    fs.writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...body }, null, 2));
    return sendJSON(res, 200, { ok: true, file });
  }

  return sendJSON(res, 404, { ok: false, message: 'not found' });
}

const server = http.createServer(async (req, res) => {
  const parsed = new URL(req.url, `http://${HOST}:${PORT}`);
  const pathname = decodeURIComponent(parsed.pathname);

  try {
    if (pathname.startsWith('/api/')) {
      return await handleAPI(req, res, pathname, parsed.searchParams);
    }

    if (pathname.startsWith('/media')) {
      const target = parsed.searchParams.get('path') || '';
      if (!target || !isAudioPath(target) || !insideMusicFolders(target)) {
        res.writeHead(403);
        res.end('forbidden');
        return;
      }
      return serveFile(req, res, target, AUDIO_MIME[path.extname(target).toLowerCase()]);
    }

    if (pathname.startsWith('/cover/')) {
      const key = pathname.slice('/cover/'.length);
      if (!/^[a-f0-9]{8,40}$/.test(key)) {
        res.writeHead(400);
        res.end('bad cover key');
        return;
      }
      const file = path.join(COVER_DIR, key + '.img');
      return serveFile(req, res, file, 'image/jpeg');
    }

    const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const file = path.join(PUBLIC_DIR, relative);
    if (!file.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      res.end('forbidden');
      return;
    }
    return serveFile(req, res, file, MIME[path.extname(file).toLowerCase()] || 'application/octet-stream');
  } catch (error) {
    console.error(error);
    if (!res.headersSent) sendJSON(res, 500, { ok: false, message: error.message || 'server error' });
    else res.end();
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Beans 桌面端已启动：http://${HOST}:${PORT}`);
  console.log(`数据目录：${appDir()}`);
  sync.startAutoSync();
  // 波点服务：启动时探一次，没起就拉起来；失败也不影响其它音源
  ensureBodianSidecar()
    .then((ok) => console.log(ok ? '波点已就绪' : '波点未就绪（不影响其它音源）'))
    .catch(() => {});
  // 每日自动补签：每天 00:00–01:00 之间的随机时间点（酷狗概念版 + 波点）
  scheduleAutoCheckin();
  // 自定义音源自动更新：启动后 15 秒检查一次，之后每 6 小时一次（1 小时内查过就跳过）
  const runSourceUpdate = () => {
    const config = getSettings().sources || {};
    if (config.autoUpdateSources === false) return;
    scriptSources.checkAllUpdates({ minIntervalMs: 60 * 60 * 1000 })
      .then((results) => {
        const changed = results.filter((item) => item.changed);
        if (changed.length) console.log('音源已自动更新：' + changed.map((i) => i.name).join('、'));
      })
      .catch(() => {});
  };
  setTimeout(runSourceUpdate, 15000);
  setInterval(runSourceUpdate, 6 * 60 * 60 * 1000).unref();
  if (process.argv.includes('--open')) {
    openAppWindow(`http://${HOST}:${PORT}`);
  }
});

function openAppWindow(target) {
  const candidates = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ];
  const edge = candidates.find((candidate) => fs.existsSync(candidate));
  if (!edge) return;
  spawn(edge, [
    `--app=${target}`,
    '--window-size=1280,820',
    '--user-data-dir=' + path.join(appDir(), 'edge-profile'),
    '--no-first-run',
    '--no-default-browser-check'
  ], { detached: true, stdio: 'ignore' }).unref();
}
