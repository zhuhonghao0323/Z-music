// 封面补全：酷狗搜索/榜单不返回封面，用网易云/酷我按「歌名 + 歌手」匹配一张真图。
// 结果落盘缓存，避免每次都打外网。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { appDir } from './store.js';
import { netease } from './providers/netease.js';
import { kuwo } from './providers/kuwo.js';

const CACHE_FILE = path.join(appDir(), 'cover-cache.json');

const md5 = (text) => crypto.createHash('md5').update(text).digest('hex');

function norm(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[\s\-_()（）[\]【】·•,，.。]/g, '');
}

function similarity(a, b) {
  const left = norm(a);
  const right = norm(b);
  if (!left || !right) return 0;
  if (left === right) return 1;
  if (left.includes(right) || right.includes(left)) return 0.85;
  return 0;
}

let cache = null;
let cacheDirty = false;

function load() {
  if (cache) return cache;
  try {
    cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
  } catch {
    cache = {};
  }
  return cache;
}

function save() {
  if (!cacheDirty) return;
  try {
    fs.writeFileSync(CACHE_FILE, JSON.stringify(cache));
    cacheDirty = false;
  } catch {
    // 写失败下次再试
  }
}

export async function resolveCover(name, artist) {
  const store = load();
  const key = md5(`${name}|${artist}`);
  if (store[key] !== undefined) return store[key] || '';

  let cover = '';
  const queries = [`${name || ''} ${artist || ''}`.trim(), (name || '').trim()].filter(Boolean);
  const pick = (list) => list
    .map((item) => ({ item, score: similarity(item.name, name) * 2 + similarity(item.artists, artist) }))
    .sort((a, b) => b.score - a.score)[0];
  // 网易云优先（picUrl 稳定）；歌手不匹配就退而只用歌名
  for (const keyword of queries) {
    if (cover) break;
    try {
      const best = pick(await netease.search(keyword, 5));
      if (best && best.score >= 1.5 && best.item.coverURL) cover = best.item.coverURL;
    } catch {
      // 换酷我
    }
  }
  if (!cover) {
    for (const keyword of queries) {
      if (cover) break;
      try {
        const best = pick(await kuwo.search(keyword, 5));
        if (best && best.score >= 1.5 && best.item.coverURL) cover = best.item.coverURL;
      } catch {
        // 都拿不到就空
      }
    }
  }

  store[key] = cover;
  cacheDirty = true;
  save();
  return cover;
}

/** 给一组歌曲补封面（只补缺的，限并发） */
export async function enrichCovers(songs, limit = 14) {
  const targets = songs
    .filter((song) => song && !song.coverURL && song.name)
    .slice(0, limit);
  if (!targets.length) return songs;

  const queue = [...targets];
  const workers = Array.from({ length: 6 }, async () => {
    while (queue.length) {
      const song = queue.shift();
      const cover = await resolveCover(song.name, song.artists).catch(() => '');
      if (cover) song.coverURL = cover;
    }
  });
  await Promise.all(workers);
  return songs;
}

/**
 * 给榜单补封面：先取该榜第一首歌的封面，取不到再用「榜名」跨源匹配一张。
 * 酷狗 rank/list 的 imgurl 是占位图，所以这里不信任它，直接重取。
 */
export async function enrichToplistCovers(provider, toplists, limit = 10) {
  const targets = toplists.filter((item) => item && item.id).slice(0, limit);
  const queue = [...targets];
  const workers = Array.from({ length: 4 }, async () => {
    while (queue.length) {
      const item = queue.shift();
      try {
        const first = await provider.toplistCover?.(item.id).catch(() => null);
        if (first?.coverURL) { item.coverURL = first.coverURL; continue; }
        if (first?.name) {
          const cover = await resolveCover(first.name, first.artists || '').catch(() => '');
          if (cover) item.coverURL = cover;
        }
      } catch {
        // 单榜失败不阻塞其它
      }
    }
  });
  await Promise.all(workers);
  return toplists;
}
