// 酷狗概念版每日签到（「天天签到领 VIP」）
//
// 协议来自用户自建插件 kugou-daily-checkin（EchoMusic 派生），要点：
//   - 概念版 lite 参数必须参与签名：appid=3116 / clientver=11440
//   - signature = MD5(salt + 排序后的 k=v 串 + body + salt)，salt 为 lite 安卓盐
//   - 请求头要带 dfid / mid / clienttime / kg-* 四个标识
//   - Cookie 里必须带 KUGOU_API_PLATFORM=lite，才会路由到概念版集群
//   - 真正的签到接口是 POST /youth/v1/recharge/receive_vip_listen_song
//     （kgcheckin 那个 GET /youth/vip 在 lite 网关上直接 400）
//   - 返回码 131001 / 130012 表示「今天已领」，属成功而非失败
//
// 说明：插件里还有一个 /youth/v1/ad/play_report（伪造看广告上报换 VIP），
// 那是广告欺诈，这里**故意不实现**。
import crypto from 'node:crypto';

const GATEWAY = 'https://gateway.kugou.com';
const VIP_HOST = 'https://kugouvip.kugou.com';
const APPID = '3116';
const CLIENTVER = '11440';
const SALT = 'LnT6xpN3khm36zse0QzvmgTZ3waWdRSA';
const UA = 'Android15-1070-11083-46-0-DiscoveryDRADProtocol-wifi';

const md5 = (text) => crypto.createHash('md5').update(text).digest('hex');

function signAndroid(params, data = '') {
  const body = Object.keys(params)
    .sort()
    .map((key) => `${key}=${typeof params[key] === 'object' ? JSON.stringify(params[key]) : params[key]}`)
    .join('');
  return md5(`${SALT}${body}${data}${SALT}`);
}

export function parseCookie(cookie) {
  const map = {};
  for (const part of String(cookie || '').split(';')) {
    const index = part.indexOf('=');
    if (index > 0) map[part.slice(0, index).trim()] = part.slice(index + 1).trim();
  }
  return map;
}

/** 今天（本地时区）的 YYYY-MM-DD */
export function todayKey(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function errCode(payload) {
  if (!payload || typeof payload !== 'object') return undefined;
  if (payload.error_code !== undefined) return payload.error_code;
  if (payload.errcode !== undefined) return payload.errcode;
  return payload.code;
}

export function createKugouEarn({ cookie }) {
  const jar = parseCookie(cookie);
  const creds = {
    token: jar.token || '',
    userid: jar.userid || '',
    mid: jar.mid || '',
    dfid: jar.dfid || '-'
  };

  const buildParams = (extra = {}) => {
    const params = {
      dfid: creds.dfid,
      mid: creds.mid,
      uuid: '-',
      appid: APPID,
      clientver: CLIENTVER,
      clienttime: Math.floor(Date.now() / 1000),
      ...extra
    };
    if (creds.token) params.token = creds.token;
    if (creds.userid) params.userid = creds.userid;
    return params;
  };

  const headersFor = (params, contentType) => {
    const headers = {
      dfid: params.dfid,
      clienttime: String(params.clienttime),
      mid: params.mid,
      'kg-rc': '1',
      'kg-thash': '5d816a0',
      'kg-rec': '1',
      'kg-rf': 'B9EDA08A64250DEFFBCADDEE00F8F25F',
      'User-Agent': UA
    };
    if (contentType) headers['content-type'] = contentType;
    const cookieParts = ['KUGOU_API_PLATFORM=lite'];
    if (creds.token) cookieParts.push(`token=${creds.token}`);
    if (creds.userid) cookieParts.push(`userid=${creds.userid}`);
    cookieParts.push(`appid=${APPID}`, `clientver=${CLIENTVER}`);
    if (creds.dfid && creds.dfid !== '-') cookieParts.push(`dfid=${creds.dfid}`);
    if (creds.mid) cookieParts.push(`mid=${creds.mid}`);
    headers.cookie = cookieParts.join('; ');
    return headers;
  };

  const call = async (path, options = {}) => {
    const method = (options.method || 'GET').toUpperCase();
    const base = options.baseURL || GATEWAY;
    const params = buildParams(options.params || {});
    const dataStr = options.data ? JSON.stringify(options.data) : '';
    params.signature = signAndroid(params, dataStr);
    const query = Object.keys(params)
      .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(params[key])}`)
      .join('&');
    const contentType = options.contentType
      || (options.data ? 'application/json; charset=utf-8' : undefined);
    const response = await fetch(`${base}${path}?${query}`, {
      method,
      headers: headersFor(params, contentType),
      body: options.data ? dataStr : undefined,
      signal: AbortSignal.timeout(options.timeout || 15000)
    });
    const text = await response.text();
    let json = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { __raw: text.slice(0, 200) };
    }
    return { httpStatus: response.status, ...json };
  };

  return {
    creds,
    call,

    /** VIP 详情：到期时间与剩余天数 */
    async vipDetail() {
      try {
        // 概念版的到期时间在 data.busi_vip[].vip_end_time，需要 busi_type=concept
        const res = await call('/v1/get_union_vip', { baseURL: VIP_HOST, params: { busi_type: 'concept' } });
        const data = res?.data || {};
        // 注意：顶层 vip_end_time 是历史记录（可能是几年前），概念版的到期在 busi_vip 里
        let expire = '';
        let days = null;
        let product = '';
        if (Array.isArray(data.busi_vip) && data.busi_vip.length) {
          const concept = data.busi_vip.find((one) => one.busi_type === 'concept' && one.is_vip);
          const anyVip = data.busi_vip.find((one) => one.is_vip);
          const chosen = concept || anyVip;
          if (chosen) {
            expire = chosen.vip_end_time || '';
            days = chosen.remain_day ?? null;
            product = chosen.product_type || '';
          }
        }
        if (!expire) expire = data.vip_end_time || '';
        const isVip = Boolean(expire) && new Date(expire.replace(/-/g, '/')) > new Date();
        return { ok: true, isVip, vipEndTime: expire, remainDay: days, product };
      } catch (error) {
        return { ok: false, message: error.message };
      }
    },

    /** 领取「一天 VIP」；131001 视为今天已领 */
    async receiveDayVip() {
      const res = await call('/youth/v1/recharge/receive_vip_listen_song', {
        method: 'POST',
        params: { source_id: 90139, receive_day: todayKey() },
        contentType: 'application/x-www-form-urlencoded'
      });
      const code = String(errCode(res) ?? '');
      const message = res.error_msg || res.msg || '';
      if (res.status === 1 || code === '0' || code === '1') {
        return { ok: true, claimed: true, code, message: message || '领取一天 VIP 成功' };
      }
      if (code === '131001') {
        return { ok: true, claimed: false, already: true, code, message: '今天的一天 VIP 已领取' };
      }
      if (['51002', '20018', '20017', '20006'].includes(code)) {
        return {
          ok: false,
          code,
          message: code === '20006'
            ? '签名校验失败（dfid 与登录时不一致）'
            : `登录已过期（${code}），请重新扫码登录酷狗`
        };
      }
      return { ok: false, code, message: message || `领取失败（${code || res.httpStatus}）` };
    },

    /** 听歌领 VIP；130012 视为今天已领 */
    async listenSongVip() {
      const res = await call('/youth/v2/report/listen_song', {
        method: 'POST',
        params: { clientver: 10566 },
        data: { mixsongid: 666075191 }
      });
      const code = String(errCode(res) ?? '');
      if (res.status === 1 || code === '0') {
        return { ok: true, claimed: true, code, message: res.msg || '听歌 VIP 已领取' };
      }
      if (code === '130012') {
        return { ok: true, claimed: false, already: true, code, message: '听歌奖励今日已领取' };
      }
      if (['51002', '20018', '20017'].includes(code)) {
        return { ok: false, code, message: `登录已过期（${code}）` };
      }
      return { ok: false, code, message: res.error_msg || res.msg || `听歌奖励未领取（${code || res.httpStatus}）` };
    }
  };
}
