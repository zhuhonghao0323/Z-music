// 酷狗扫码登录（服务端）
//
// 与 scripts/kugou-qr.mjs 同一套协议，做成常驻能力供设置页调用：
//   POST /api/kugou/login/qr        生成二维码（返回 dataURL + key）
//   GET  /api/kugou/login/qr/check  轮询状态，status=4 时把 Cookie 落进设置
//
// 参数与签名对齐上游 KuGouMusicApi v1.6.0 的 login_qr_key / login_qr_check：
//   signature = md5(salt + 排序后的 "k=v" 拼接 + salt)，salt 为 Web 版固定盐值
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { appDir, getSettings, saveSettings } from './store.js';

const SALT = 'NVPh5oo715z5DIWAeQlhMDsWXXQV4hwt';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
const SRCAPPID = 2919;
// 酷狗概念版（lite）：签到会员的权益挂在这个 appid 下
const APPID = 3116;
const CLIENTVER = 11440;

const md5 = (text) => crypto.createHash('md5').update(text).digest('hex');

function sign(params) {
  const body = Object.keys(params)
    .map((key) => `${key}=${params[key]}`)
    .sort()
    .join('');
  return md5(`${SALT}${body}${SALT}`);
}

/** 设备身份落盘，删了等于换设备（酷狗有设备数限制） */
function identity() {
  const file = path.join(appDir(), 'kugou-device.json');
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved?.mid) return saved;
  } catch {
    // 首次运行
  }
  const created = { mid: crypto.randomBytes(16).toString('hex'), dfid: '-' };
  try {
    fs.writeFileSync(file, JSON.stringify(created, null, 2), 'utf8');
  } catch {
    // 写不了也不影响本次登录
  }
  return created;
}

function baseParams(device) {
  return {
    dfid: device.dfid,
    mid: device.mid,
    uuid: '-',
    appid: APPID,
    clientver: CLIENTVER,
    clienttime: Math.floor(Date.now() / 1000)
  };
}

function headersFor(device, clienttime) {
  return {
    'User-Agent': UA,
    Referer: 'https://www.kugou.com/',
    dfid: device.dfid,
    mid: device.mid,
    clienttime: String(clienttime),
    'kg-rc': '1',
    'kg-thash': '5d816a0',
    'kg-rec': '1',
    'kg-rf': 'B9EDA08A64250DEFFBCADDEE00F8F25F'
  };
}

export async function createLoginQR() {
  const device = identity();
  const params = {
    ...baseParams(device),
    type: 1,
    plat: 4,
    qrcode_txt: `https://h5.kugou.com/apps/loginQRCode/html/index.html?appid=${APPID}&`,
    srcappid: SRCAPPID
  };
  const signed = { ...params, signature: sign(params) };
  const query = Object.entries(signed).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  const response = await fetch(`https://login-user.kugou.com/v2/qrcode?${query}`, {
    headers: headersFor(device, params.clienttime),
    signal: AbortSignal.timeout(15000)
  });
  const payload = await response.json();
  const data = payload?.data;
  if (!data?.qrcode) throw new Error(`酷狗没有返回二维码（${payload?.error_code || payload?.status || '未知'}）`);
  return { key: data.qrcode, image: data.qrcode_img, expiresIn: 180 };
}

/** 0 过期 / 1 等待 / 2 已扫码待确认 / 4 成功 */
export async function checkLoginQR(key) {
  if (!key) throw new Error('缺少二维码 key');
  const device = identity();
  const params = {
    ...baseParams(device),
    plat: 4,
    appid: APPID,
    srcappid: SRCAPPID,
    qrcode: key
  };
  const signed = { ...params, signature: sign(params) };
  const query = Object.entries(signed).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  const response = await fetch(`https://login-user.kugou.com/v2/get_userinfo_qrcode?${query}`, {
    headers: headersFor(device, params.clienttime),
    signal: AbortSignal.timeout(15000)
  });
  const payload = await response.json();
  const data = payload?.data || {};
  const status = Number(data.status);
  if (status !== 4) {
    return { status, message: status === 2 ? '已扫码，请在手机上点确认' : status === 0 ? '二维码已过期' : '等待扫码' };
  }

  const pairs = [`mid=${device.mid}`, `dfid=${device.dfid}`];
  if (data.token) pairs.push(`token=${data.token}`);
  if (data.userid) pairs.push(`userid=${data.userid}`);
  if (data.vip_type != null) pairs.push(`vip_type=${data.vip_type}`);
  if (data.vip_token) pairs.push(`vip_token=${data.vip_token}`);
  const settings = getSettings();
  if (!settings.sources) settings.sources = {};
  settings.sources.kugouCookie = pairs.join('; ');
  saveSettings();

  return {
    status: 4,
    message: '登录成功',
    userid: data.userid || '',
    vip: Number(data.vip_type || 0) > 0,
    nickname: data.nickname || ''
  };
}
