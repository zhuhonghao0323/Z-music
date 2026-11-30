import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { APP_DIR, ensureAppDir } from './paths.js';

// 自定义音源（LX Music / BakaMusic 风格 JS 脚本）
// 对齐 lx-music-desktop 的 userApi 契约：
//   - 脚本可用 lx.on('request', handler) 或导出 { getMusicUrl }
//   - action: musicUrl，入参 { source, action, info }
//   - info 需要带齐全平台 ID 字段，否则脚本会报「音乐 ID 不存在」

const FILE = path.join(APP_DIR, 'sources.json');

function load() {
  try {
    const data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (!Array.isArray(data.sources)) return { version: 2, sources: [] };
    // 迁移旧版本：补 order / quality
    data.sources = data.sources.map((s, i) => ({
      order: typeof s.order === 'number' ? s.order : i,
      quality: s.quality || '128k',
      ...s
    }));
    data.version = 2;
    return data;
  } catch {
    return { version: 2, sources: [] };
  }
}

let store = null;

function persist() {
  ensureAppDir();
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tmp, FILE);
}

function all() {
  if (!store) store = load();
  return store;
}

function sortedSources() {
  return [...all().sources].sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
}

export function listSources() {
  return sortedSources().map((source) => ({
    id: source.id,
    name: source.name,
    platform: source.platform || 'all',
    enabled: source.enabled !== false,
    updateURL: source.updateURL || '',
    version: source.version || '',
    addedAt: source.addedAt || 0,
    updatedAt: source.updatedAt || 0,
    lastCheckAt: source.lastCheckAt || 0,
    order: source.order ?? 0,
    quality: source.quality || '128k',
    scriptLength: (source.script || '').length
  }));
}

export function addSource({ name, platform = 'all', script, updateURL = '', quality = '128k' }) {
  if (!script || !String(script).trim()) throw new Error('脚本内容为空');
  const source = {
    id: 'src_' + crypto.randomBytes(5).toString('hex'),
    name: String(name || '').trim() || '未命名音源',
    platform: String(platform || 'all'),
    script: String(script),
    updateURL: String(updateURL || ''),
    version: '',
    quality: quality || '128k',
    enabled: true,
    order: all().sources.length,
    addedAt: Date.now(),
    updatedAt: Date.now()
  };
  source.version = sniffVersion(source.script);
  all().sources.push(source);
  persist();
  return source;
}

export function updateSource(id, patch) {
  const source = all().sources.find((item) => item.id === id);
  if (!source) throw new Error('音源不存在');
  if (typeof patch.name === 'string' && patch.name.trim()) source.name = patch.name.trim();
  if (typeof patch.platform === 'string') source.platform = patch.platform;
  if (typeof patch.enabled === 'boolean') source.enabled = patch.enabled;
  if (typeof patch.script === 'string' && patch.script.trim()) source.script = patch.script;
  if (typeof patch.quality === 'string') source.quality = patch.quality;
  if (typeof patch.order === 'number') source.order = patch.order;
  persist();
  return source;
}

export function removeSource(id) {
  all().sources = all().sources.filter((item) => item.id !== id);
  persist();
}

/** 上移/下移：调整解析优先级（越靠前越优先） */
export function moveSource(id, direction) {
  const list = sortedSources();
  const index = list.findIndex((item) => item.id === id);
  if (index < 0) return;
  const target = direction === 'up' ? index - 1 : index + 1;
  if (target < 0 || target >= list.length) return;
  const a = list[index];
  const b = list[target];
  const tmp = a.order;
  a.order = b.order;
  b.order = tmp;
  persist();
  return listSources();
}

/** 批量导入（数组或 JSON 文本），用于从 LX 音源集合一次性导入 */
export function importSources(payload) {
  let items = payload;
  if (typeof payload === 'string') {
    try { items = JSON.parse(payload); } catch { throw new Error('JSON 解析失败'); }
  }
  if (!Array.isArray(items)) throw new Error('音源列表不是数组');
  let added = 0;
  for (const item of items) {
    const script = item.script || item.code || '';
    if (!String(script).trim()) continue;
    addSource({
      name: item.name || item.scriptName || '导入音源',
      platform: item.platform || 'all',
      script,
      updateURL: item.updateURL || '',
      quality: item.quality || '128k'
    });
    added += 1;
  }
  return added;
}

export function exportSources() {
  return sortedSources().map((s) => ({
    name: s.name, platform: s.platform, script: s.script,
    updateURL: s.updateURL, quality: s.quality, enabled: s.enabled
  }));
}

// ---------- 远程更新（对齐 iOS 端的音源自动更新） ----------

/** 从脚本文本里抠出 @version 之类的版本号，便于展示 */
function sniffVersion(script) {
  const match = /@version\s*v?([\w.\-]+)/i.exec(String(script || ''));
  return match ? match[1] : '';
}

const md5 = (text) => crypto.createHash('md5').update(String(text)).digest('hex');

/**
 * 检查单个音源是否有更新：拉 updateURL，和本地脚本比对。
 * changed=true 时自动替换脚本并记录版本/时间。
 */
export async function checkUpdate(id, { apply = true } = {}) {
  const source = all().sources.find((item) => item.id === id);
  if (!source) throw new Error('音源不存在');
  if (!source.updateURL) return { ok: false, changed: false, message: '没有更新地址' };
  let text;
  try {
    const response = await fetch(source.updateURL, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/134.0.0.0 Safari/537.36' },
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    text = await response.text();
  } catch (error) {
    source.lastCheckAt = Date.now();
    persist();
    return { ok: false, changed: false, message: '拉取失败：' + error.message };
  }
  if (!String(text || '').trim()) {
    source.lastCheckAt = Date.now();
    persist();
    return { ok: false, changed: false, message: '远程内容为空' };
  }
  const remoteMd5 = md5(text);
  const localMd5 = md5(source.script || '');
  const changed = remoteMd5 !== localMd5;
  source.lastCheckAt = Date.now();
  if (changed && apply) {
    source.script = text;
    source.version = sniffVersion(text);
    source.updatedAt = Date.now();
  } else {
    // 老配置没有记录版本号时，从本地脚本里补一个，UI 上能看到 vX.Y.Z
    if (!source.version) source.version = sniffVersion(source.script);
    if (!source.updatedAt) source.updatedAt = source.addedAt || Date.now();
  }
  persist();
  return {
    ok: true,
    changed,
    version: source.version || '',
    message: changed ? '已更新到最新脚本' : '已是最新'
  };
}

/** 批量检查（启动时 / 定时 / 手动），单个失败不影响其它 */
export async function checkAllUpdates({ apply = true, minIntervalMs = 0 } = {}) {
  const targets = all().sources.filter((source) => source.updateURL && source.enabled !== false);
  const now = Date.now();
  const results = [];
  for (const source of targets) {
    if (minIntervalMs && source.lastCheckAt && now - source.lastCheckAt < minIntervalMs) continue;
    try {
      const result = await checkUpdate(source.id, { apply });
      results.push({ id: source.id, name: source.name, ...result });
    } catch (error) {
      results.push({ id: source.id, name: source.name, ok: false, changed: false, message: error.message });
    }
  }
  return results;
}

// ---------- 运行时 ----------

function providerCode(source) {
  switch (source) {
    case 'netease': return 'wy';
    case 'qq': return 'tx';
    case 'kugou': return 'kg';
    case 'migu': return 'mg';
    case 'kuwo':
    case 'bodian': return 'kw';
    default: return '';
  }
}

/** 音质档位映射：LX 脚本用 128k/320k/flac/wav */
export const QUALITY_LEVELS = ['128k', '320k', 'flac', 'wav'];

/**
 * 构造 LX 脚本要求的 musicInfo。各平台脚本读取的字段不同，
 * 必须把所有可能的 ID 字段都填成平台真实 ID，否则「音乐 ID 不存在」。
 */
function musicInfo(song, quality = '128k') {
  const id = String(song.id ?? song.hash ?? song.songId ?? '');
  const qqMid = song.mid || song.qqMid || '';
  const qqMediaMid = song.mediaMid || song.qqMediaMid || '';
  const kugouHash = song.hash || (song.source === 'kugou' ? id : '');
  const miguCopyright = song.copyrightId || song.miguCopyrightId || '';
  const artists = Array.isArray(song.artists)
    ? song.artists
    : String(song.artists || '')
      .split(/[/&,、]/)
      .map((item) => item.trim())
      .filter(Boolean);
  const artistText = artists.join(' / ');
  const info = {
    // 通用 ID（所有脚本都会读其中一个）
    id,
    songId: id,
    musicId: id,
    musicrid: id,
    rid: id,
    // QQ 专用：mid / mediaMid
    mid: qqMid || id,
    songmid: qqMid || id,
    mediaId: qqMediaMid || id,
    media_mid: qqMediaMid || id,
    mediaMid: qqMediaMid || id,
    strMediaMid: qqMediaMid || id,
    // 咪咕专用
    copyrightId: miguCopyright || id,
    contentId: miguCopyright || id,
    // 酷狗专用：只有酷狗才给 hash；其它平台必须是 undefined（不是空串），
    // 因为脚本用 `hash ?? songmid ?? id`，空串不会被 ?? 跳过会导致「音乐 ID 不存在」
    hash: song.source === 'kugou' ? (kugouHash || id) : undefined,
    // 文本信息
    name: song.name || '',
    songName: song.name || '',
    singer: artistText,
    artist: artistText,
    artists,
    album: song.album || '',
    albumName: song.album || '',
    albumId: String(song.albumId || ''),
    albumAudioId: String(song.albumAudioId || ''),
    interval: String(song.duration || ''),
    // 平台标识（lx 内部代码：wy/tx/kg/kw/mg）
    source: providerCode(song.source),
    // 扩展字段，部分脚本会读
    _types: {},
    meta: { quality },
    quality
  };
  return info;
}

function createSandbox() {
  const handlers = new Map();
  const exportsObj = {};
  const sandbox = {
    console: {
      log: (...args) => console.log('[source]', ...args),
      warn: (...args) => console.warn('[source]', ...args),
      error: (...args) => console.error('[source]', ...args)
    },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    setImmediate,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    Buffer,
    Promise,
    Math,
    JSON,
    Date,
    String,
    Number,
    Boolean,
    Array,
    Object,
    RegExp,
    Error,
    encodeURIComponent,
    decodeURIComponent,
    module: { exports: exportsObj },
    exports: exportsObj,
    require: (name) => {
      // 只放行 Node 内置的安全模块，脚本不能读写文件/进程
      if (['crypto', 'url', 'querystring', 'zlib'].includes(name)) {
        try { return requireModule(name); } catch { return {}; }
      }
      return {};
    }
  };
  sandbox.globalThis = sandbox;
  sandbox.lx = {
    EVENT_NAMES: { request: 'request', inited: 'inited', updateAlert: 'updateAlert' },
    env: 'desktop',
    version: '2.0.0',
    isElectron: true,
    on: (event, handler) => { handlers.set(event, handler); },
    send: () => {},
    request: (url, options, callback) => { lxRequest(url, options, callback); },
    utils: {
      buffer: {
        from: (data, encoding = 'utf8') => Buffer.from(data, encoding),
        bufToString: (buffer, encoding = 'utf8') => Buffer.isBuffer(buffer)
          ? buffer.toString(encoding === 'base64' ? 'base64' : encoding)
          : String(buffer || ''),
        concat: (buffers) => Buffer.concat((buffers || []).map((b) => Buffer.isBuffer(b) ? b : Buffer.from(String(b))))
      },
      crypto: {
        md5: (value) => crypto.createHash('md5').update(String(value)).digest('hex'),
        sha1: (value) => crypto.createHash('sha1').update(String(value)).digest('hex'),
        sha256: (value) => crypto.createHash('sha256').update(String(value)).digest('hex'),
        randomBytes: (size) => crypto.randomBytes(Number(size) || 8).toString('hex'),
        aesEncrypt: (content, key, iv, algorithm = 'aes-128-cbc') => {
          try {
            const cipher = crypto.createCipheriv(algorithm, Buffer.from(String(key)), Buffer.from(String(iv || '')));
            return Buffer.concat([cipher.update(String(content), 'utf8'), cipher.final()]).toString('base64');
          } catch { return ''; }
        },
        aesDecrypt: (content, key, iv, algorithm = 'aes-128-cbc') => {
          try {
            const decipher = crypto.createDecipheriv(algorithm, Buffer.from(String(key)), Buffer.from(String(iv || '')));
            return Buffer.concat([decipher.update(String(content), 'base64'), decipher.final()]).toString('utf8');
          } catch { return ''; }
        }
      }
    }
  };
  return { sandbox, handlers, exportsObj };
}

// createRequire 让沙箱能引用安全的内置模块
import { createRequire } from 'node:module';
const requireModule = createRequire(import.meta.url);

async function lxRequest(url, options = {}, callback) {
  const done = typeof callback === 'function' ? callback : () => {};
  try {
    const method = String(options.method || 'get').toUpperCase();
    const headers = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/134.0.0.0 Safari/537.36', ...(options.headers || {}) };
    let body;
    if (options.body) {
      body = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
      if (!headers['Content-Type'] && !headers['content-type']) headers['Content-Type'] = 'application/json';
    } else if (options.form) {
      body = new URLSearchParams(options.form).toString();
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
    }
    const response = await fetch(url, {
      method,
      headers,
      body,
      signal: AbortSignal.timeout(Number(options.timeout) || 12000)
    });
    const arrayBuffer = await response.arrayBuffer();
    const text = Buffer.from(arrayBuffer).toString('utf8');
    const contentType = response.headers.get('content-type') || '';
    let parsed = text;
    if (contentType.includes('json')) {
      try { parsed = JSON.parse(text); } catch { parsed = text; }
    }
    const headersObject = {};
    response.headers.forEach((value, key) => { headersObject[key] = value; });
    done(null, {
      statusCode: response.status,
      headers: headersObject,
      body: parsed,
      bodyRaw: arrayBuffer,
      raw: text
    });
  } catch (error) {
    done(error, null);
  }
}

function extractURL(raw) {
  if (!raw) return null;
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (text.startsWith('http://') || text.startsWith('https://')) return text;
    if (text.startsWith('//')) return 'https:' + text;
    if (text.startsWith('{') || text.startsWith('[')) {
      try { return extractURL(JSON.parse(text)); } catch { return null; }
    }
    return null;
  }
  if (typeof raw === 'object') {
    for (const key of ['url', 'musicUrl', 'musicurl', 'playUrl', 'play_url', 'data', 'result']) {
      const value = raw[key];
      const found = extractURL(value);
      if (found) return found;
    }
  }
  return null;
}

async function validate(url) {
  try {
    const response = await fetch(url, {
      headers: { Range: 'bytes=0-2047', 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok && response.status !== 206) return false;
    const type = (response.headers.get('content-type') || '').toLowerCase();
    return /audio|octet-stream|mpegurl|mp4|flac/.test(type) || response.status === 206;
  } catch {
    return false;
  }
}

/** 执行单个脚本：兼容 lx.on('request') 与 module.exports.getMusicUrl 两种写法 */
async function runOne(source, song, quality = '128k', timeoutMs = 15000) {
  const { sandbox, handlers, exportsObj } = createSandbox();
  const context = vm.createContext(sandbox);
  vm.runInContext(source.script, context, { timeout: 4000, filename: source.name + '.js' });
  const info = musicInfo(song, quality);
  // LX 脚本契约（实测聆澜音源）：handler({ action, source, info })
  // info = { musicInfo, type }，其中 type 是音质；脚本读 info.musicInfo.hash/songmid/id
  const actionPayload = {
    source: providerCode(song.source),
    action: 'musicUrl',
    info: { musicInfo: info, type: quality, quality }
  };
  let result;

  const handler = handlers.get('request');
  if (handler) {
    result = await Promise.resolve(handler(actionPayload));
  } else {
    // module.exports = { getMusicUrl(info, quality) }
    const getMusicUrl = exportsObj.getMusicUrl || (typeof exportsObj === 'function' ? exportsObj : null);
    if (typeof getMusicUrl !== 'function') throw new Error('脚本未注册 request 处理器，也没有 getMusicUrl');
    if (typeof exportsObj.init === 'function') await Promise.resolve(exportsObj.init());
    result = await Promise.resolve(getMusicUrl(info, quality));
  }

  const url = extractURL(result);
  if (!url) throw new Error('脚本没有返回播放地址');
  return url;
}

/** 依次尝试启用的音源（按优先级），返回第一个校验可用的地址
 *  qualityChain 由调用方给出「所选音质 → 逐级降级」的顺序（对齐 iOS 端）
 */
export async function resolveWithScripts(song, quality = '128k', qualityChain = null) {
  const code = providerCode(song.source);
  if (!code) return null;
  const candidates = sortedSources().filter((source) =>
    source.enabled !== false && (source.platform === 'all' || source.platform === code));
  const chain = Array.isArray(qualityChain) && qualityChain.length ? qualityChain : [quality];
  for (const source of candidates) {
    // 音源自己固定了音质就只用它自己那一档
    const tries = QUALITY_LEVELS.includes(source.quality) && source.quality !== '128k'
      ? [source.quality]
      : chain;
    for (const q of tries) {
      if (!QUALITY_LEVELS.includes(q)) continue;
      try {
        const url = await runOne(source, song, q);
        if (await validate(url)) return { url, sourceName: source.name, sourceId: source.id, quality: q };
      } catch (error) {
        console.warn(`[source] ${source.name} ${q} 解析失败：${error.message}`);
      }
    }
  }
  return null;
}

export async function testSource(id, song, quality) {
  const source = all().sources.find((item) => item.id === id);
  if (!source) throw new Error('音源不存在');
  const sample = song || {
    id: '186016', name: '晴天', artists: '周杰伦', album: '叶惠美', duration: 269, source: 'netease'
  };
  const q = quality || source.quality || '128k';
  const url = await runOne(source, sample, q);
  const ok = await validate(url);
  return { ok, url: ok ? url : '', message: ok ? `解析成功（${q}）` : '返回的地址不可播放' };
}
