import { netease } from './netease.js';
import { kuwo } from './kuwo.js';
import { kugou } from './kugou.js';
import { bodian } from './bodian.js';

// 顺序即优先级：酷狗 / 波点是主源，网易云与酷我用来补齐
export const providers = { kugou, bodian, netease, kuwo };

export function getProvider(id) {
  return providers[id] || null;
}

export function providerList() {
  return Object.values(providers).map((provider) => ({
    id: provider.id,
    name: provider.name,
    needsSidecar: provider.id === 'bodian'
  }));
}

/** 全部平台：并行请求后按平台轮转交错，避免一路平台刷屏 */
export async function searchAll(keyword, limit = 24) {
  const entries = Object.values(providers).filter((provider) => provider.id !== 'bodian' || bodian.baseURL);
  const settled = await Promise.allSettled(entries.map((provider) => provider.search(keyword, limit)));
  const groups = settled.map((result, index) => ({
    provider: entries[index].id,
    name: entries[index].name,
    songs: result.status === 'fulfilled' ? result.value : [],
    error: result.status === 'rejected' ? String(result.reason?.message || result.reason) : ''
  }));

  const merged = [];
  const seen = new Set();
  const longest = Math.max(0, ...groups.map((group) => group.songs.length));
  for (let index = 0; index < longest; index += 1) {
    for (const group of groups) {
      const song = group.songs[index];
      if (!song) continue;
      const key = `${song.name}|${song.artists}`.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(song);
    }
  }
  return { groups, merged };
}

/** 跨源兜底顺序：主源之后依次尝试其余平台 */
const FALLBACK_ORDER = ['kugou', 'kuwo', 'netease', 'bodian'];

function similarity(a, b) {
  const left = String(a || '').toLowerCase().replace(/[\s\-_()（）[\]【】]/g, '');
  const right = String(b || '').toLowerCase().replace(/[\s\-_()（）[\]【】]/g, '');
  if (!left || !right) return 0;
  if (left === right) return 1;
  if (left.includes(right) || right.includes(left)) return 0.85;
  return 0;
}

/**
 * 在其它平台按「歌名 + 歌手」找同一首歌，拿到可播地址。
 * 用于酷狗 VIP、波点未登录、网易云外链 404 这类情况。
 * 返回 { url, referer, via, matched } 或 null。
 */
export async function resolveFromOtherProviders(song, options = {}) {
  const exclude = new Set([song.source, ...(options.exclude || [])]);
  let order = FALLBACK_ORDER.filter((id) => !exclude.has(id));
  // 指定优先兜底平台：把它提到最前
  if (options.prefer && order.includes(options.prefer)) {
    order = [options.prefer, ...order.filter((id) => id !== options.prefer)];
  }
  for (const id of order) {
    const provider = providers[id];
    if (!provider?.search || !provider?.stream) continue;
    if (id === 'bodian' && !(await bodian.available().catch(() => false))) continue;
    try {
      const keyword = `${song.name || ''} ${song.artists || ''}`.trim();
      if (!keyword) continue;
      const candidates = await provider.search(keyword, 8);
      const best = candidates
        .map((item) => ({ item, score: similarity(item.name, song.name) * 2 + similarity(item.artists, song.artists) }))
        .sort((a, b) => b.score - a.score)[0];
      if (!best || best.score < 1.6) continue;
      const resolved = await provider.stream(best.item);
      if (resolved?.url) {
        return { ...resolved, via: provider.name, matched: best.item };
      }
    } catch {
      // 这个源也不行，继续下一个
    }
  }
  return null;
}
