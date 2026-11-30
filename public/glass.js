// Atrium 液态玻璃（CSS 端口）
// 依据 native/core/render/shaders/glass.hlsl 的像素着色器：
//   depth = max(-d,0); t = 1 - depth/Edge; profile = 1 - sqrt(1 - t²)
//   off = -normalize(∇d) * Refract * profile
// 用 canvas 生成圆角矩形的位移贴图（R/G 编码法线×profile），
// 交给 feDisplacementMap 做真实的边缘折射；模糊与提亮由 backdrop-filter 承担。
// 参数取 docs/DESIGN.md 的 Liquid 预设：折射 30 / 边缘 24 / 高光 0.8 / 阴影 0.3。

const NS = 'http://www.w3.org/2000/svg';
const PREFIX = 'atr-glass-';
let seq = 0;
let defs = null;
const registry = new Map(); // el -> { id, w, h, r, refract, edge, pending }

function ensureDefs() {
  if (defs && defs.isConnected) return defs;
  let svg = document.getElementById('atr-glass-defs');
  if (!svg) {
    svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('id', 'atr-glass-defs');
    svg.setAttribute('aria-hidden', 'true');
    svg.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none';
    defs = document.createElementNS(NS, 'defs');
    svg.appendChild(defs);
    document.body.appendChild(svg);
  }
  defs = svg.querySelector('defs');
  return defs;
}

function sdRoundRect(x, y, w, h, r) {
  const cx = w / 2;
  const cy = h / 2;
  const bx = Math.max(0.5, w / 2 - r);
  const by = Math.max(0.5, h / 2 - r);
  const qx = Math.abs(x - cx) - bx;
  const qy = Math.abs(y - cy) - by;
  const ax = Math.max(qx, 0);
  const ay = Math.max(qy, 0);
  return Math.hypot(ax, ay) + Math.min(Math.max(qx, qy), 0) - r;
}

/**
 * 生成位移贴图：每个像素 R/G 表示该点背景的采样偏移。
 * 边缘处偏移最大（透镜弧面），向内按 profile 衰减到 0。
 */
function buildMap(w, h, radius, edge, refract) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: false });
  const image = ctx.createImageData(w, h);
  const data = image.data;
  const maxOffset = Math.max(1, refract);
  const scale = 127 / maxOffset;

  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const d = sdRoundRect(x + 0.5, y + 0.5, w, h, radius);
      const depth = Math.max(-d, 0);
      const t = Math.max(0, Math.min(1, 1 - depth / edge));
      const profile = 1 - Math.sqrt(Math.max(0, 1 - t * t));
      // 法线：d 的梯度（向外为正）
      const gx = sdRoundRect(x + 1, y, w, h, radius) - sdRoundRect(x - 1, y, w, h, radius);
      const gy = sdRoundRect(x, y + 1, w, h, radius) - sdRoundRect(x, y - 1, w, h, radius);
      const len = Math.hypot(gx, gy) || 1;
      const nx = gx / len;
      const ny = gy / len;
      const offx = -nx * refract * profile;
      const offy = -ny * refract * profile;
      const i = (y * w + x) * 4;
      data[i] = Math.max(0, Math.min(255, Math.round(128 + offx * scale)));
      data[i + 1] = Math.max(0, Math.min(255, Math.round(128 + offy * scale)));
      data[i + 2] = 128;
      data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  return canvas.toDataURL();
}

function writeFilter(id, href, w, h, refract) {
  const root = ensureDefs();
  let filter = root.querySelector(`#${id}`);
  if (!filter) {
    filter = document.createElementNS(NS, 'filter');
    filter.setAttribute('id', id);
    filter.setAttribute('color-interpolation-filters', 'sRGB');
    root.appendChild(filter);
  }
  filter.setAttribute('x', '0');
  filter.setAttribute('y', '0');
  filter.setAttribute('width', '100%');
  filter.setAttribute('height', '100%');
  filter.innerHTML = `
    <feImage href="${href}" result="map" preserveAspectRatio="none" x="0" y="0" width="${w}" height="${h}" />
    <feDisplacementMap in="SourceGraphic" in2="map" scale="${refract * 2}" xChannelSelector="R" yChannelSelector="G" />
  `;
}

function rebuild(el) {
  const entry = registry.get(el);
  if (!entry) return;
  const rect = el.getBoundingClientRect();
  const w = Math.round(rect.width);
  const h = Math.round(rect.height);
  if (w < 6 || h < 6) return;
  const style = getComputedStyle(el);
  const radius = Math.min(
    Math.max(parseFloat(style.borderTopLeftRadius) || 0, 0),
    Math.min(w, h) / 2
  );
  // Liquid 预设：边缘 24px、折射 30px；小控件按尺寸收敛，避免过冲
  const edge = Math.max(8, Math.min(24, Math.round(Math.min(w, h) * 0.32)));
  const refract = Math.max(6, Math.min(30, Math.round(Math.min(w, h) * 0.4)));
  if (entry.w === w && entry.h === h && entry.r === radius) return;
  entry.w = w;
  entry.h = h;
  entry.r = radius;
  entry.refract = refract;
  const href = buildMap(w, h, radius, edge, refract);
  writeFilter(entry.id, href, w, h, refract);
  // 折射 → 轻微模糊 → 提饱和/提亮（对应 shader 的 vibrancy 1.176 / 1.032）
  const blur = Math.max(1.5, Math.min(6, h * 0.035));
  const base = `blur(${blur.toFixed(1)}px) saturate(1.18) brightness(1.03)`;
  const value = `url("#${entry.id}") ${base}`;
  // 先写不带 url() 的版本作兜底：若旧内核拒绝 SVG 滤镜引用，
  // 非法声明会被忽略，仍保留这层普通毛玻璃，不会变成完全透明
  el.style.backdropFilter = base;
  el.style.webkitBackdropFilter = base;
  el.style.backdropFilter = value;
  el.style.webkitBackdropFilter = value;
}

function schedule(el) {
  const entry = registry.get(el);
  if (!entry || entry.pending) return;
  entry.pending = true;
  requestAnimationFrame(() => {
    entry.pending = false;
    rebuild(el);
  });
}

/** 清理已经被移出文档的节点对应的滤镜，避免反复重绘时无限增长 */
function pruneDetached() {
  const root = defs;
  if (!root) return;
  for (const [el, entry] of registry) {
    if (el.isConnected) continue;
    root.querySelector(`#${entry.id}`)?.remove();
    try { el.__glassObserver?.disconnect(); } catch { /* ignore */ }
    registry.delete(el);
  }
}

/** 给元素挂上真实折射玻璃；重复调用安全 */
export function applyGlass(el) {
  if (!el || registry.has(el)) return;
  ensureDefs();
  pruneDetached();
  const id = `${PREFIX}${++seq}`;
  registry.set(el, { id, w: 0, h: 0, r: -1, refract: 30, pending: false });
  el.classList.add('atr-glass-live');
  rebuild(el);
  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(() => schedule(el));
    observer.observe(el);
    el.__glassObserver = observer;
  }
}

/** 扫描并初始化所有 [data-glass] 元素 */
export function initGlass(root = document) {
  for (const el of root.querySelectorAll('[data-glass]')) applyGlass(el);
}

/** 尺寸变化后手动刷新（例如窗口 resize 后） */
export function refreshGlass(root = document) {
  const scope = root || document;
  if (scope.matches?.('[data-glass]')) schedule(scope);
  for (const el of scope.querySelectorAll?.('[data-glass]') || []) schedule(el);
}
