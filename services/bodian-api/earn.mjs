// 波点「赚钱/金币」页接口（H5）
//
// 来源：本地青龙面板里的 bodian_daily.py（用户提供），协议要点：
//   1. 请求头 payload = base64( UTF8( XOR(JSON, "bd2025@") ) )，
//      JSON = {devid, plat:"h5", ver, qimei36, svrVer, platform}
//   2. payload 里的 devid 必须与拿 token 时的 devid 一致，否则返回 -101
// 接口：https://bd-api.kuwo.cn/api/advert/earning
import crypto from 'node:crypto';

const API = 'https://bd-api.kuwo.cn/api/advert/earning';
const UA = 'CFNetwork/1.0 Darwin/27.2.0 (iPhone iOS/27.2.1) BoDianMusic';
const XOR_KEY = 'bd2025@';
const VER = process.env.BD_VER || '1.1.7';
const SVR_VER = process.env.BD_SVRVER || '13';

function buildPayload(devid) {
  const raw = JSON.stringify({
    devid,
    plat: 'h5',
    ver: VER,
    qimei36: devid,
    svrVer: SVR_VER,
    platform: 'ip'
  });
  let mixed = '';
  for (let i = 0; i < raw.length; i += 1) {
    mixed += String.fromCharCode(raw.charCodeAt(i) ^ XOR_KEY.charCodeAt(i % XOR_KEY.length));
  }
  return Buffer.from(mixed, 'utf8').toString('base64');
}

export function createEarnClient({ uid, token, devid }) {
  const payload = buildPayload(devid);

  const headers = (hasBody) => {
    const base = {
      'user-agent': UA,
      payload,
      devid,
      plat: 'h5',
      ver: VER
    };
    if (hasBody) base['content-type'] = 'application/json';
    return base;
  };

  const buildURL = (path, extra) => {
    const ms = Date.now();
    let qs = `uid=${encodeURIComponent(uid)}&token=${encodeURIComponent(token)}&platform=ip&_t=${ms}&timestamp=${ms}`;
    if (extra) qs += '&' + extra;
    return `${API}/${path}?${qs}`;
  };

  const request = async (path, { extra = '', method = 'GET', body } = {}) => {
    const response = await fetch(buildURL(path, extra), {
      method,
      headers: headers(Boolean(body)),
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000)
    });
    const text = await response.text();
    try {
      return JSON.parse(text);
    } catch {
      return { code: response.status, msg: text.slice(0, 120) };
    }
  };

  const doTask = (fields) => {
    const body = { isTest: false, isExt: false, kwflag: '', ...fields };
    body.uid = Number(uid);
    body.platform = 'ip';
    body._t = Date.now();
    return request('h5/doTask', {
      method: 'POST',
      body,
      extra: 'taskType=' + encodeURIComponent(String(fields.taskType || ''))
    });
  };

  const authFailed = (res) => res && res.code === -101;

  return {
    request,
    doTask,
    authFailed,

    async home() {
      const res = await request('h5/home', { extra: 'refresh=0' });
      const info = res?.data?.userInfo || {};
      return {
        code: res?.code,
        nickname: info.nickname || '',
        balance: info.balance ?? null,
        amount: info.amount ?? null,
        avatar: info.headImg || ''
      };
    },

    async signInfo() {
      const res = await request('h5/task/info', { extra: 'taskType=sign' });
      if (authFailed(res)) return { code: -101, message: '登录态与 devid 不匹配或已过期' };
      const data = res?.data || {};
      const list = data.list || [];
      return {
        code: res?.code,
        todaySign: Boolean(data.todaySign),
        conDay: data.conDay ?? 0,
        todayOfCycle: data.todayOfCycle ?? 0,
        claimable: list.filter((item) => item.status === 2).length,
        cards: list.map((item) => ({ id: item.id, stage: item.stage, status: item.status, gold: item.gold, vipDays: item.vipDays || 0 }))
      };
    },

    /** 签到：今天的卡片优先，没有就领任意可领的 */
    async sign() {
      const res = await request('h5/task/info', { extra: 'taskType=sign' });
      if (authFailed(res)) return { ok: false, message: '登录失效（devid 与登录时不一致）' };
      if (res?.code !== 200) return { ok: false, message: res?.msg || '获取签到信息失败' };
      const data = res.data || {};
      if (data.todaySign) {
        return { ok: true, already: true, conDay: data.conDay ?? 0, message: `今日已签到，连续 ${data.conDay ?? '?'} 天` };
      }
      const cards = data.list || [];
      const target = cards.find((c) => c.stage === data.todayOfCycle && c.status === 2)
        || cards.find((c) => c.status === 2);
      if (!target) return { ok: false, message: '今日签到卡片不可领（本轮已领完）' };

      const result = await doTask({ ...target, taskType: 'sign' });
      if (result?.code !== 200) return { ok: false, message: result?.msg || '签到失败' };
      const hit = (result.data?.list || []).find((x) => x.id === target.id) || {};
      const gold = hit.gold || 0;
      const vipDays = hit.vipDays || target.vipDays || 0;
      const parts = [];
      if (gold) parts.push(`+${gold} 金币`);
      if (vipDays) parts.push(`+${vipDays} 天 VIP`);
      return {
        ok: true,
        conDay: result.data?.conDay ?? data.conDay,
        gold,
        vipDays,
        message: `签到成功 ${parts.join('，') || '已领取'}`
      };
    },

    async listen() {
      const res = await request('h5/task/info', { extra: 'taskType=listen' });
      if (authFailed(res) || res?.code !== 200) return { ok: false, message: res?.msg || '听歌任务不可用' };
      const data = res.data || {};
      const claim = (data.list || []).filter((x) => x.status === 3);
      if (!claim.length) return { ok: true, message: `听歌奖励暂无可领（今日已听 ${data.listenTime ?? '?'} 分钟）` };
      let gold = 0;
      for (const item of claim) {
        const r = await doTask({ ...item, taskType: 'listen' });
        if (r?.code === 200) gold += Number(r.data?.gold || 0);
      }
      return { ok: true, gold, message: `听歌奖励 +${gold} 金币` };
    },

    async box(times = 3) {
      let gold = 0;
      let opened = 0;
      for (let i = 0; i < Math.max(1, Math.min(5, times)); i += 1) {
        if (i) await new Promise((resolve) => setTimeout(resolve, 2500));
        const r = await doTask({ taskType: 'floatBox', id: 'getAward' });
        if (!r || r.code !== 200) break;
        opened += 1;
        gold += Number(r.data?.gold || 0);
        if (!r.data?.hasMoreExtTaskPopup) break;
      }
      return { ok: opened > 0, gold, message: opened ? `开宝箱 ${opened} 次 +${gold} 金币` : '宝箱冷却中' };
    },

    async lottery() {
      const res = await request('h5/task/info', { extra: 'taskType=dailyLottery' });
      if (authFailed(res) || res?.code !== 200) return { ok: false, message: res?.msg || '抽奖不可用' };
      let remain = Number(res.data?.ulotterynums || 0);
      if (!remain) return { ok: false, message: '今日免费抽奖次数已用完' };
      const prizes = [];
      for (let i = 0; i < Math.min(remain, 10); i += 1) {
        const r = await doTask({ taskType: 'dailyLottery', type: 'free' });
        if (!r || r.code !== 200) break;
        if (!r.data?.name) break;
        prizes.push(r.data.name);
        if (Number(r.data?.ulotterynums || 0) <= 0) break;
        await new Promise((resolve) => setTimeout(resolve, 1200));
      }
      return { ok: prizes.length > 0, prizes, message: prizes.length ? `抽奖获得：${prizes.join('、')}` : '抽奖无结果' };
    },

    async dine() {
      const res = await request('h5/task/info', { extra: 'taskType=dineEarnMoney' });
      if (authFailed(res) || res?.code !== 200) return { ok: false, message: res?.msg || '吃饭任务不可用' };
      const data = res.data || {};
      const meals = (data.list || []).filter((m) => m.subTaskType === 'dineCheckIn' && m.status === 3);
      if (!meals.length) return { ok: false, message: `当前无可用饭点（${data.currentMealName || '非饭点'}）` };
      let gold = 0;
      for (const meal of meals) {
        const r = await doTask({ taskType: 'dineEarnMoney', subTaskType: 'dineCheckIn', id: meal.id });
        if (r?.code === 200) gold += Number(r.data?.gold || 0);
      }
      return { ok: gold > 0, gold, message: `吃饭打卡 +${gold} 金币` };
    },

    /** 一次跑完：签到 → 听歌 → 宝箱 → 抽奖 → 吃饭 */
    async daily() {
      const steps = [];
      steps.push({ name: '签到', ...(await this.sign()) });
      await new Promise((resolve) => setTimeout(resolve, 1200));
      steps.push({ name: '听歌', ...(await this.listen()) });
      steps.push({ name: '宝箱', ...(await this.box(3)) });
      steps.push({ name: '抽奖', ...(await this.lottery()) });
      steps.push({ name: '吃饭', ...(await this.dine()) });
      const info = await this.home().catch(() => ({}));
      return { steps, balance: info.balance ?? null };
    }
  };
}
