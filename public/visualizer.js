// 播放特效（参考 lizi 的舞台可视化）
//
// 用 WebAudio 的 AnalyserNode 取频谱，Canvas 2D 绘制四种模式：
//   aurora 极光 —— 三层流动色带，低频推动起伏，最接近 lizi 的默认舞台
//   bars   频谱 —— 32 根柱 + 倒影，峰值回落有拖尾
//   wave   波形 —— 叠加三条平滑曲线，相位随中频偏移
//   stars  星海 —— 粒子随节拍向外扩散，透明度跟高频走
// 全部按 DPR 缩放，暂停时降速而不是硬停，切歌不会闪。

const MODES = ['aurora', 'bars', 'wave', 'stars', 'ember', 'snow'];

function level2(value) {
  return Math.min(1, Math.max(0, value));
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export class Visualizer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas?.getContext('2d') || null;
    this.mode = 'aurora';
    this.intensity = 0.62;
    this.enabled = true;
    this.analyser = null;
    this.audioContext = null;
    this.source = null;
    this.data = null;
    this.timeData = null;
    this.raf = 0;
    this.phase = 0;
    this.stars = [];
    this.levels = { bass: 0, mid: 0, treble: 0, energy: 0 };
    this.paused = true;
    this.resizeObserver = null;
    if (this.canvas) {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(this.canvas);
      this.resize();
      this.seedStars();
    }
  }

  setMode(mode) {
    if (!MODES.includes(mode)) return;
    this.mode = mode;
    if (mode === 'stars' && !this.stars.length) this.seedStars();
  }

  setIntensity(value) {
    this.intensity = clamp(Number(value) || 0.6, 0.1, 1);
  }

  setEnabled(value) {
    this.enabled = Boolean(value);
    if (!this.enabled) this.clear();
    else {
      this.start();
      this.draw();
    }
  }

  /** 只连接一次：同一个 <audio> 重复 createMediaElementSource 会静音 */
  connect(audioElement) {
    if (!audioElement || this.source) return;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    try {
      this.audioContext = new Ctx();
      this.source = this.audioContext.createMediaElementSource(audioElement);
      this.analyser = this.audioContext.createAnalyser();
      this.analyser.fftSize = 2048;
      this.analyser.smoothingTimeConstant = 0.82;
      this.source.connect(this.analyser);
      this.analyser.connect(this.audioContext.destination);
      this.data = new Uint8Array(this.analyser.frequencyBinCount);
      this.timeData = new Uint8Array(this.analyser.fftSize);
      this.start();
    } catch {
      // 已经连接过或浏览器拒绝，特效降级为静态背景
      this.source = null;
    }
  }

  resumeContext() {
    if (this.audioContext?.state === 'suspended') this.audioContext.resume().catch(() => {});
  }

  setPlaying(playing) {
    this.paused = !playing;
    if (playing) {
      this.resumeContext();
      this.start();
    }
  }

  resize() {
    if (!this.canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = this.canvas.getBoundingClientRect();
    const width = rect.width || window.innerWidth;
    const height = rect.height || window.innerHeight;
    this.canvas.width = Math.max(1, Math.floor(width * dpr));
    this.canvas.height = Math.max(1, Math.floor(height * dpr));
    this.dpr = dpr;
    this.width = width;
    this.height = height;
    this.seedStars();
    // 改尺寸会清空位图，立刻补一帧，避免只能等下一次 rAF 才恢复
    if (this.enabled) this.draw();
  }

  seedStars() {
    const count = 90;
    this.stars = Array.from({ length: count }, () => ({
      angle: Math.random() * Math.PI * 2,
      radius: 20 + Math.random() * 240,
      speed: 0.4 + Math.random() * 1.6,
      size: 0.6 + Math.random() * 1.8,
      life: Math.random()
    }));
    this.embers = Array.from({ length: 40 }, () => ({
      x: Math.random(), y: Math.random(), vy: 0.3 + Math.random() * 0.8,
      drift: (Math.random() - 0.5) * 0.4, size: 0.5 + Math.random() * 1.6, life: Math.random()
    }));
    this.flakes = Array.from({ length: 70 }, () => ({
      x: Math.random(), y: Math.random(), vy: 0.3 + Math.random() * 0.7,
      drift: (Math.random() - 0.5) * 0.5, size: 0.4 + Math.random() * 1.4, life: Math.random()
    }));
  }

  clear() {
    if (!this.ctx || !this.canvas) return;
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  readLevels() {
    if (this.demo) {
      // 演示模式：合成一段有起伏的电平，用于无音频设备时预览特效
      this.phase += 0.02;
      const bass = 0.55 + Math.sin(this.phase * 1.6) * 0.22;
      const mid = 0.42 + Math.sin(this.phase * 2.3 + 1) * 0.18;
      const treble = 0.3 + Math.sin(this.phase * 3.1 + 2) * 0.14;
      this.levels = { bass, mid, treble, energy: (bass + mid + treble) / 3 };
      return this.levels;
    }
    if (!this.analyser) {
      // 没接上音频时用缓慢的正弦噪声，让背景仍然有呼吸感
      this.phase += 0.008;
      const fake = 0.28 + Math.sin(this.phase) * 0.1;
      this.levels = { bass: fake, mid: fake * 0.8, treble: fake * 0.5, energy: fake };
      return this.levels;
    }
    this.analyser.getByteFrequencyData(this.data);
    this.analyser.getByteTimeDomainData(this.timeData);
    const bin = this.data.length;
    const avg = (from, to) => {
      let sum = 0;
      const start = Math.floor(bin * from);
      const end = Math.floor(bin * to);
      for (let i = start; i < end; i += 1) sum += this.data[i];
      return sum / Math.max(1, end - start) / 255;
    };
    const bass = avg(0, 0.08);
    const mid = avg(0.08, 0.35);
    const treble = avg(0.35, 0.8);
    this.levels = {
      bass: this.levels.bass * 0.65 + bass * 0.35,
      mid: this.levels.mid * 0.65 + mid * 0.35,
      treble: this.levels.treble * 0.65 + treble * 0.35,
      energy: this.levels.energy * 0.7 + (bass * 0.6 + mid * 0.3 + treble * 0.1) * 0.3
    };
    return this.levels;
  }

  start() {
    if (this.raf) return;
    const loop = () => {
      this.raf = requestAnimationFrame(loop);
      this.draw();
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.clear();
  }

  draw() {
    const ctx = this.ctx;
    if (!ctx || !this.canvas) return;
    const levels = this.readLevels();
    const { width: w, height: h } = this;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!this.enabled) return;

    if (this.debugFill) {
      ctx.fillStyle = 'rgba(255,0,0,0.55)';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#0f0';
      ctx.font = '28px sans-serif';
      ctx.fillText(`canvas ${Math.round(w)}x${Math.round(h)} mode=${this.mode}`, 40, 60);
      return;
    }
    const strength = this.intensity;
    const speed = this.paused ? 0.25 : 1;
    this.phase += (0.004 + levels.energy * 0.02) * speed;

    ctx.globalCompositeOperation = 'lighter';
    if (this.mode === 'aurora') this.drawAurora(ctx, w, h, levels, strength);
    else if (this.mode === 'bars') this.drawBars(ctx, w, h, levels, strength);
    else if (this.mode === 'wave') this.drawWave(ctx, w, h, levels, strength);
    else if (this.mode === 'ember') this.drawEmber(ctx, w, h, levels, strength);
    else if (this.mode === 'snow') this.drawSnow(ctx, w, h, levels, strength);
    else this.drawStars(ctx, w, h, levels, strength);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
  }

  // 三条流动光带：粗描边 + 高斯模糊，低频推亮度、中高频改振幅
  drawAurora(ctx, w, h, levels, strength) {
    const layers = [
      { color: '255,168,64', y: 0.74, amp: 0.085, freq: 0.0050, speed: 0.7, level: levels.bass, width: 58 },
      { color: '64,196,255', y: 0.56, amp: 0.105, freq: 0.0066, speed: 0.95, level: levels.mid, width: 46 },
      { color: '198,108,255', y: 0.40, amp: 0.125, freq: 0.0088, speed: 1.2, level: levels.treble, width: 38 }
    ];
    for (const layer of layers) {
      const alpha = Math.min(0.72, (0.20 + layer.level * 0.62) * strength);
      const baseY = h * layer.y;
      const points = [];
      for (let x = -40; x <= w + 40; x += 16) {
        const wave = Math.sin(x * layer.freq + this.phase * layer.speed) * h * layer.amp * (0.5 + layer.level * 1.6);
        const fine = Math.sin(x * layer.freq * 2.7 - this.phase * layer.speed * 1.5) * h * 0.02;
        points.push([x, baseY + wave + fine]);
      }
      // 用多道渐宽低透明描边模拟辉光，比 ctx.filter 便宜得多（软件渲染也能跑满帧）
      const width = layer.width * (0.7 + level2(layer.level) * 0.5);
      ctx.lineCap = 'round';
      for (const [scale, fade] of [[2.2, 0.12], [1.45, 0.24], [0.85, 0.55], [0.42, 0.9]]) {
        ctx.strokeStyle = `rgba(${layer.color},${(alpha * fade).toFixed(3)})`;
        ctx.lineWidth = width * scale;
        ctx.beginPath();
        points.forEach(([x, y], index) => (index === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
        ctx.stroke();
      }
    }

    // 底部一层暖光，压住画面重心
    const glow = ctx.createRadialGradient(w * 0.5, h * 1.02, 0, w * 0.5, h * 1.02, h * 0.9);
    glow.addColorStop(0, `rgba(255,150,60,${(0.18 + levels.bass * 0.3) * strength})`);
    glow.addColorStop(1, 'rgba(255,150,60,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);
  }

  drawBars(ctx, w, h, levels, strength) {
    const count = 48;
    if (!this.bars) this.bars = new Float32Array(count);
    const data = this.data;
    const bin = data ? data.length : 0;
    for (let i = 0; i < count; i += 1) {
      let value;
      if (this.demo || !data) {
        // 演示 / 无音频：合成一条有峰谷的频谱，低频高、高频低
        const t = i / count;
        const envelope = Math.pow(1 - t, 0.8) * 0.7 + 0.12;
        value = envelope * (0.55 + 0.45 * Math.abs(Math.sin(this.phase * (1.4 + t * 3) + i * 0.7)));
      } else {
        // 对数取样，低频不会挤在左边
        const from = Math.floor(Math.pow(i / count, 1.8) * bin);
        const to = Math.max(from + 1, Math.floor(Math.pow((i + 1) / count, 1.8) * bin));
        let sum = 0;
        for (let k = from; k < to; k += 1) sum += data[k];
        value = sum / (to - from) / 255;
      }
      this.bars[i] = Math.max(value, this.bars[i] * 0.86);
    }
    const gap = 3;
    const barWidth = (w - gap * (count - 1)) / count;
    for (let i = 0; i < count; i += 1) {
      const value = clamp(this.bars[i] * (0.35 + strength), 0.015, 1);
      const barHeight = value * h * 0.42;
      const x = i * (barWidth + gap);
      const y = h - barHeight;
      const gradient = ctx.createLinearGradient(0, y, 0, h);
      gradient.addColorStop(0, `rgba(232,163,61,${(0.78 * strength).toFixed(3)})`);
      gradient.addColorStop(1, 'rgba(232,163,61,0.02)');
      ctx.fillStyle = gradient;
      ctx.fillRect(x, y, barWidth, barHeight);
      // 倒影
      const mirror = ctx.createLinearGradient(0, h, 0, h + barHeight * 0.55);
      mirror.addColorStop(0, `rgba(232,163,61,${(0.14 * strength).toFixed(3)})`);
      mirror.addColorStop(1, 'rgba(232,163,61,0)');
      ctx.fillStyle = mirror;
      ctx.fillRect(x, h, barWidth, Math.min(barHeight * 0.55, h * 0.14));
    }
  }

  drawWave(ctx, w, h, levels, strength) {
    const lines = 3;
    for (let index = 0; index < lines; index += 1) {
      const y0 = h * (0.38 + index * 0.1);
      const amp = h * (0.02 + levels.mid * 0.1) * (1 - index * 0.18) * (0.5 + strength);
      ctx.beginPath();
      for (let x = 0; x <= w; x += 8) {
        const y = y0
          + Math.sin(x * 0.008 + this.phase * (1.4 + index * 0.5)) * amp
          + Math.sin(x * 0.021 - this.phase * 2.1) * amp * 0.35;
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = index === 0
        ? `rgba(232,163,61,${(0.72 * strength).toFixed(3)})`
        : `rgba(255,255,255,${(0.16 * strength).toFixed(3)})`;
      ctx.lineWidth = index === 0 ? 2.2 : 1.1;
      ctx.stroke();
    }
    // 波形中线上的能量光斑
    const glow = ctx.createRadialGradient(w / 2, h * 0.5, 0, w / 2, h * 0.5, w * 0.5);
    glow.addColorStop(0, `rgba(232,163,61,${(levels.bass * 0.22 * strength).toFixed(3)})`);
    glow.addColorStop(1, 'rgba(232,163,61,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, h * 0.2, w, h * 0.6);
  }

  // 火星：从底部升起，低频越强升得越快
  drawEmber(ctx, w, h, levels, strength) {
    const boost = 0.6 + levels.bass * 2.2;
    for (const ember of this.embers) {
      ember.y -= (ember.vy * 0.008) * boost;
      ember.x += ember.drift * 0.003 + Math.sin(this.phase + ember.y * 9) * 0.0012;
      ember.life -= 0.002 * (1 + levels.energy);
      if (ember.y < -0.02 || ember.life <= 0) {
        ember.x = Math.random();
        ember.y = 1.02;
        ember.life = 1;
      }
      const alpha = Math.min(1, ember.life) * (0.2 + levels.bass * 0.5) * strength;
      const x = ember.x * w;
      const y = ember.y * h;
      const gradient = ctx.createRadialGradient(x, y, 0, x, y, ember.size * 8);
      gradient.addColorStop(0, `rgba(255,150,50,${alpha.toFixed(3)})`);
      gradient.addColorStop(1, 'rgba(255,80,20,0)');
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.arc(x, y, ember.size * 8, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // 落雪：白色光点缓缓飘落，随高频微晃
  drawSnow(ctx, w, h, levels, strength) {
    for (const flake of this.flakes) {
      flake.y += flake.vy * 0.004 * (0.7 + levels.treble * 0.8);
      flake.x += flake.drift * 0.003 + Math.sin(this.phase * 1.3 + flake.y * 7) * 0.001;
      if (flake.y > 1.03) { flake.y = -0.02; flake.x = Math.random(); }
      const alpha = Math.min(1, flake.life) * (0.25 + levels.mid * 0.4) * strength;
      ctx.beginPath();
      ctx.arc(flake.x * w, flake.y * h, flake.size * 1.4, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255,255,255,${alpha.toFixed(3)})`;
      ctx.fill();
    }
  }

  drawStars(ctx, w, h, levels, strength) {
    const cx = w / 2;
    const cy = h * 0.46;
    const boost = 1 + levels.bass * 2.4 * strength;
    for (const star of this.stars) {
      star.radius += star.speed * (0.6 + levels.energy * 3.2);
      star.life -= 0.0025;
      if (star.radius > Math.max(w, h) * 0.72 || star.life <= 0) {
        star.radius = 12 + Math.random() * 40;
        star.angle = Math.random() * Math.PI * 2;
        star.life = 1;
      }
      const x = cx + Math.cos(star.angle) * star.radius * boost;
      const y = cy + Math.sin(star.angle) * star.radius * boost * 0.72;
      const alpha = clamp(star.life, 0, 1) * (0.25 + levels.treble * 0.8) * strength;
      ctx.beginPath();
      ctx.arc(x, y, star.size * (0.8 + levels.bass * 1.6), 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255,232,190,${alpha.toFixed(3)})`;
      ctx.fill();
    }
  }
}

export const VISUALIZER_MODES = [
  { id: 'aurora', name: '极光' },
  { id: 'bars', name: '频谱' },
  { id: 'wave', name: '波形' },
  { id: 'stars', name: '星海' },
  { id: 'ember', name: '火星' },
  { id: 'snow', name: '落雪' }
];
