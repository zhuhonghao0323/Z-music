// 酷狗扫码登录：生成官方二维码 → 轮询 → 成功后把 Cookie 写进桌面端配置
//
// 用法：node scripts/kugou-qr.mjs [--out qr-kugou.png] [--timeout 300]
//
// 说明：接口需要 Web 签名（md5(salt + 排序后的 k=v 拼接 + salt)），
// salt 与参数集合同上游 KuGouMusicApi 的 login_qr_key / login_qr_check。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import url from 'node:url';

const SALT = 'NVPh5oo715z5DIWAeQlhMDsWXXQV4hwt';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
const SRCAPPID = 2919;
const APPID = 1005;
const CLIENTVER = 20489;

const md5 = (text) => crypto.createHash('md5').update(text).digest('hex');

function sign(params) {
  const body = Object.keys(params)
    .map((key) => `${key}=${params[key]}`)
    .sort()
    .join('');
  return md5(`${SALT}${body}${SALT}`);
}

function deviceIdentity() {
  const dir = path.join(path.dirname(url.fileURLToPath(import.meta.url)), '.auth');
  const file = path.join(dir, 'kugou-device.json');
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved?.mid && saved?.dfid) return saved;
  } catch {
    // 首次运行，生成后落盘（删掉等于换一台设备）
  }
  const identity = { mid: crypto.randomBytes(16).toString('hex'), dfid: '-' };
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(identity, null, 2));
  } catch {
    // 落盘失败也不影响本次登录
  }
  return identity;
}

function baseParams(identity) {
  return {
    dfid: identity.dfid,
    mid: identity.mid,
    uuid: '-',
    appid: APPID,
    clientver: CLIENTVER,
    clienttime: Math.floor(Date.now() / 1000)
  };
}

function headers(identity, clienttime) {
  return {
    'User-Agent': UA,
    Referer: 'https://www.kugou.com/',
    dfid: identity.dfid,
    mid: identity.mid,
    clienttime: String(clienttime),
    'kg-rc': '1',
    'kg-thash': '5d816a0',
    'kg-rec': '1',
    'kg-rf': 'B9EDA08A64250DEFFBCADDEE00F8F25F'
  };
}

async function createQR(identity) {
  const params = {
    ...baseParams(identity),
    type: 1,
    plat: 4,
    qrcode_txt: `https://h5.kugou.com/apps/loginQRCode/html/index.html?appid=${APPID}&`,
    srcappid: SRCAPPID
  };
  params.signature = sign(params);
  const query = Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  const response = await fetch(`https://login-user.kugou.com/v2/qrcode?${query}`, {
    headers: headers(identity, params.clienttime),
    signal: AbortSignal.timeout(15000)
  });
  const data = await response.json();
  if (!data?.data?.qrcode) throw new Error(`获取二维码失败：${JSON.stringify(data).slice(0, 120)}`);
  return { key: data.data.qrcode, image: data.data.qrcode_img };
}

async function checkQR(identity, key) {
  const params = {
    ...baseParams(identity),
    plat: 4,
    appid: APPID,
    srcappid: SRCAPPID,
    qrcode: key
  };
  params.signature = sign(params);
  const query = Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  const response = await fetch(`https://login-user.kugou.com/v2/get_userinfo_qrcode?${query}`, {
    headers: headers(identity, params.clienttime),
    signal: AbortSignal.timeout(15000)
  });
  return response.json();
}

function readJSON(file, fallback) {
  try {
    return { ...fallback, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch {
    return fallback;
  }
}

/** 把 token/userid 写进桌面端设置；App 下次请求会自动带上 */
function saveCookie(identity, data) {
  const appData = process.env.APPDATA || path.join(process.env.USERPROFILE || '.', 'AppData', 'Roaming');
  const settingsFile = path.join(appData, 'BeansMusic', 'settings.json');
  const settings = readJSON(settingsFile, {});
  if (!settings.sources) settings.sources = {};
  const pairs = [`mid=${identity.mid}`, `dfid=${identity.dfid}`];
  if (data.token) pairs.push(`token=${data.token}`);
  if (data.userid) pairs.push(`userid=${data.userid}`);
  if (data.vip_type != null) pairs.push(`vip_type=${data.vip_type}`);
  if (data.vip_token) pairs.push(`vip_token=${data.vip_token}`);
  settings.sources.kugouCookie = pairs.join('; ');
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2), 'utf8');
  return settingsFile;
}

const args = process.argv.slice(2);
const getArg = (name, fallback) => {
  const index = args.indexOf('--' + name);
  return index >= 0 ? args[index + 1] : fallback;
};

async function main() {
  const out = path.resolve(getArg('out', 'qr-kugou.png'));
  const timeout = Number(getArg('timeout', '300')) * 1000;
  const statusFile = out.replace(/\.png$/i, '-status.txt');
  const identity = deviceIdentity();

  const { key, image } = await createQR(identity);
  const base64 = String(image).split(',')[1] || '';
  fs.writeFileSync(out, Buffer.from(base64, 'base64'));
  fs.writeFileSync(statusFile, 'waiting');
  console.log(`二维码已生成：${out}`);
  console.log(`key=${key}`);
  console.log('请用酷狗 App 扫码并在手机上确认，脚本会每 2 秒轮询一次。');

  const started = Date.now();
  let lastStatus = null;
  while (Date.now() - started < timeout) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    let payload;
    try {
      payload = await checkQR(identity, key);
    } catch (error) {
      continue;
    }
    const data = payload?.data || {};
    const status = Number(data.status);
    if (status !== lastStatus) {
      lastStatus = status;
      // 0 过期 / 1 等待 / 2 待确认 / 4 成功
      console.log(`状态 ${status}${status === 2 ? '（已扫码，请在手机上点确认）' : ''}`);
      fs.writeFileSync(statusFile, status === 2 ? 'scanned' : status === 4 ? 'success' : status === 0 ? 'expired' : 'waiting');
    }
    if (status === 4) {
      const file = saveCookie(identity, data);
      console.log(`登录成功：userid=${data.userid || '?'} vip=${data.vip_type ?? '?'}`);
      console.log(`Cookie 已写入 ${file}`);
      return;
    }
    if (status === 0) {
      console.log('二维码已过期，请重新运行脚本。');
      return;
    }
  }
  console.log('等待超时，请重新运行脚本。');
}

main().catch((error) => {
  console.error('失败：', error.message);
  process.exitCode = 1;
});
