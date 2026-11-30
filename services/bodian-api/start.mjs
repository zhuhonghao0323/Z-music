// 波点音乐本地服务（本地回环，Node ≥ 22 可跑）
//
// 用 bodian-music-api 做协议层（字节 guard 签名在包里），这层只做三件事：
//   1. 把库的返回压成主服务认识的扁平结构
//   2. 设备 ID / 登录态落盘（删了等于换设备）
//   3. 提供扫码登录的 key / 图片 / 轮询
//
// 路由：
//   GET  /health                 { ok: true }
//   GET  /status                 { loggedIn, uid }
//   POST /login/qr               { key, image }
//   GET  /login/qr/check?key=    { status: 1|2|4|0, state, message }
//   POST /login/qr/cancel?key=   { ok: true }
//   GET  /search?q=&limit=       { songs: [...] }
//   GET  /audio?id=&quality=     { url, preview }
//   GET  /lyrics?id=             { lines: [...] }
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import url from 'node:url';
import { createRequire } from 'node:module';
import { createEarnClient } from './earn.mjs';

const require = createRequire(import.meta.url);
const { createBodianApi } = require('bodian-music-api');

const HERE = path.dirname(url.fileURLToPath(import.meta.url));
const DEVICE_FILE = path.join(HERE, '.auth-device.json');
const SESSION_FILE = path.join(HERE, '.auth-session.json');
const PORT = Number(process.env.BODIAN_API_PORT || 3213);

function readJSON(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function writeJSON(file, value) {
  try {
    fs.writeFileSync(file, JSON.stringify(value, null, 2), { mode: 0o600 });
  } catch (error) {
    console.error('[bodian] 写盘失败', file, error.message);
  }
}

function deviceId() {
  const saved = readJSON(DEVICE_FILE);
  if (saved?.deviceId && /^[a-f0-9]{32}$/.test(saved.deviceId)) return saved.deviceId;
  const created = crypto.randomBytes(16).toString('hex');
  writeJSON(DEVICE_FILE, { deviceId: created, createdAt: new Date().toISOString() });
  console.log('[bodian] 生成新的设备 ID（删了等于换设备）');
  return created;
}

/** 文件版会话：库里只需要 get/set/clear/revision */
function fileSessions() {
  let value = readJSON(SESSION_FILE);
  let revision = 0;
  return {
    get revision() {
      return revision;
    },
    get() {
      return value;
    },
    set(session) {
      value = session;
      revision += 1;
      writeJSON(SESSION_FILE, session);
    },
    clear() {
      value = null;
      revision += 1;
      try {
        fs.unlinkSync(SESSION_FILE);
      } catch {
        // 本来就没有
      }
    }
  };
}

const api = createBodianApi({ deviceId: deviceId(), sessions: fileSessions() });

function artistsOf(item) {
  const list = Array.isArray(item.artists) ? item.artists : [];
  const names = list.map((one) => (typeof one === 'string' ? one : one?.name)).filter(Boolean);
  if (names.length) return names.join(' / ');
  return String(item.artist || '未知歌手');
}

function mapSong(item) {
  if (!item) return null;
  const id = item.id ?? item.songId;
  if (id === undefined || id === null) return null;
  return {
    id: String(id),
    name: String(item.name || item.songName || item.title || ''),
    artists: artistsOf(item),
    album: String(item.album || ''),
    coverURL: item.albumPic || item.albumPic120 || '',
    duration: Number(item.duration || 0),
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

function send(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  const parsed = new URL(req.url, 'http://127.0.0.1');
  const pathname = parsed.pathname;
  const query = parsed.searchParams;

  try {
    if (pathname === '/health') return send(res, 200, { ok: true, service: 'bodian', node: process.versions.node });

    if (pathname === '/status') {
      let loggedIn = false;
      let uid = '';
      let nickname = '';
      let avatar = '';
      try {
        // 登录后返回 { data: { id, nickname, avatarUrl } }
        const status = await api.request('login_status');
        const data = status?.data || {};
        uid = String(data.id || '');
        loggedIn = Boolean(uid);
        nickname = data.nickname || '';
        avatar = data.avatarUrl || '';
      } catch {
        // 未登录时库里会抛 auth-required，当作未登录
      }
      return send(res, 200, { ok: true, loggedIn, uid, nickname, avatar });
    }

    if (pathname === '/login/qr' && req.method === 'POST') {
      const keyPayload = await api.request('login_qr_key');
      const key = keyPayload?.data?.key || keyPayload?.key;
      if (!key) throw new Error('没有拿到二维码 key');
      const created = await api.request('login_qr_create', { key });
      const image = created?.data?.imageUrl || created?.data?.base64 || '';
      return send(res, 200, { ok: true, key, image, expiresIn: 180 });
    }

    if (pathname === '/login/qr/check') {
      const key = query.get('key') || '';
      const result = await api.request('login_qr_check', { key });
      const state = result?.data?.state || result?.state || 'waiting';
      const status = state === 'confirmed' ? 4 : state === 'scanned' ? 2 : state === 'expired' ? 0 : 1;
      const message = { waiting: '等待扫码', scanned: '已扫码，请在手机上确认', confirmed: '登录成功', expired: '二维码已过期' }[state] || '等待扫码';
      return send(res, 200, { ok: true, status, state, message });
    }

    if (pathname === '/login/qr/cancel' && req.method === 'POST') {
      await api.request('login_qr_cancel', { key: query.get('key') || '' });
      return send(res, 200, { ok: true });
    }

    if (pathname === '/search') {
      const keyword = query.get('q') || '';
      const limit = Math.min(Number(query.get('limit') || 30), 50);
      const result = await api.request('search', { query: keyword, limit });
      const list = result?.data?.resultList || result?.data?.songs || [];
      return send(res, 200, { ok: true, songs: list.map(mapSong).filter(Boolean) });
    }

    if (pathname === '/audio') {
      const id = query.get('id');
      const quality = query.get('quality') || 'high';
      const result = await api.request('audio', { id: Number(id) || id, quality });
      const data = result?.data || {};
      return send(res, 200, {
        ok: Boolean(data.url),
        url: data.url || '',
        preview: data.preview || null,
        quality: data.quality || quality,
        message: data.url ? '' : '波点没有返回地址'
      });
    }

    // ---- 波点签到 / 金币任务 ----
    const earnClient = () => {
      const session = readJSON(SESSION_FILE);
      const device = readJSON(DEVICE_FILE)?.deviceId || '';
      if (!session?.uid || !session?.token) throw new Error('波点未登录');
      return createEarnClient({ uid: session.uid, token: session.token, devid: device });
    };

    if (pathname === '/earn/status') {
      try {
        const client = earnClient();
        const [home, sign] = await Promise.all([client.home(), client.signInfo()]);
        return send(res, 200, {
          ok: true,
          nickname: home.nickname,
          balance: home.balance,
          amount: home.amount,
          todaySign: sign.todaySign,
          conDay: sign.conDay,
          claimable: sign.claimable
        });
      } catch (error) {
        return send(res, 200, { ok: false, message: error.message, needLogin: true });
      }
    }

    if (pathname === '/earn/sign' && req.method === 'POST') {
      try {
        return send(res, 200, { ok: true, ...(await earnClient().sign()) });
      } catch (error) {
        return send(res, 200, { ok: false, message: error.message });
      }
    }

    if (pathname === '/earn/daily' && req.method === 'POST') {
      try {
        return send(res, 200, { ok: true, ...(await earnClient().daily()) });
      } catch (error) {
        return send(res, 200, { ok: false, message: error.message });
      }
    }

    if (pathname === '/personal/fm') {
      const result = await api.request('personal_fm');
      const list = result?.data?.musicList || result?.data?.songs || [];
      return send(res, 200, { ok: true, songs: list.map((one) => mapSong(one?.musicItem || one)).filter(Boolean) });
    }

    if (pathname === '/recommend') {
      const result = await api.request('recommendations');
      const lists = result?.data?.lists || [];
      const songs = [];
      for (const item of lists.slice(0, 4)) {
        const inner = item?.musicList || item?.songs || item?.songList || [];
        for (const one of inner) {
          const mapped = mapSong(one?.musicItem || one);
          if (mapped) songs.push(mapped);
        }
      }
      return send(res, 200, { ok: true, songs: songs.slice(0, 20) });
    }

    if (pathname === '/lyrics') {
      const id = query.get('id');
      const result = await api.request('lyrics', { id: Number(id) || id });
      const text = result?.data?.mainText || result?.data?.lrc || '';
      return send(res, 200, { ok: true, lines: parseLRC(text) });
    }

    send(res, 404, { ok: false, message: '未知路由 ' + pathname });
  } catch (error) {
    send(res, 200, { ok: false, message: String(error?.message || error) });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[bodian] 波点已启动 http://127.0.0.1:${PORT}`);
});

// 主服务退出后自己收工
const parentPid = Number(process.env.BEANS_PARENT_PID || 0);
if (parentPid) {
  setInterval(() => {
    try {
      process.kill(parentPid, 0);
    } catch {
      process.exit(0);
    }
  }, 5000).unref();
}
