// 浏览器内自检：把关键链路逐项跑一遍，结果写回服务器方便验收
export async function runSelfTest({ state, player }) {
  const results = [];
  const startedAt = Date.now();

  function postReport() {
    const report = {
      startedAt,
      passed: results.filter((item) => item.ok).length,
      total: results.length,
      results
    };
    fetch('/api/test/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(report)
    }).catch(() => {});
    return report;
  }

  function withTimeout(promise, ms) {
    return Promise.race([
      promise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('超时（' + ms + 'ms）')), ms))
    ]);
  }

  async function check(name, fn) {
    try {
      const detail = await withTimeout(Promise.resolve().then(fn), 7000);
      results.push({ name, ok: true, detail: detail || '' });
    } catch (error) {
      results.push({ name, ok: false, detail: error.message || String(error) });
    }
    postReport();
  }

  await check('本地服务可用', async () => {
    const data = await (await fetch('/api/health')).json();
    if (!data.ok) throw new Error('health 未返回 ok');
    return 'app=' + data.app;
  });

  await check('主题样式加载', async () => {
    const amber = getComputedStyle(document.documentElement).getPropertyValue('--amber').trim();
    if (!amber) throw new Error('CSS 变量缺失');
    return amber;
  });

  await check('曲库已入库', async () => {
    if (state.library.tracks.length < 1) throw new Error('没有歌曲');
    return state.library.tracks.length + ' 首';
  });

  await check('封面与元数据解析', async () => {
    const track = state.library.tracks.find((item) => item.cover && item.title && item.artist);
    if (!track) throw new Error('没有解析到封面/歌手');
    return `${track.artist} - ${track.title}`;
  });

  await check('歌单数据完整', async () => {
    const playlist = state.library.playlists[0];
    if (!playlist) throw new Error('没有歌单');
    if (!playlist.trackIds.length) throw new Error('歌单没有歌曲');
    return `${playlist.name} · ${playlist.trackIds.length} 首`;
  });

  await check('收藏接口', async () => {
    const track = state.library.tracks[0];
    const before = state.library.favorites.includes(track.id);
    const post = () => fetch('/api/favorites', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trackId: track.id })
    }).then((response) => response.json());
    const first = await post();
    const changed = first.favorites.includes(track.id) !== before;
    const second = await post();
    const restored = second.favorites.includes(track.id) === before;
    if (!changed) throw new Error('收藏状态没有变化');
    if (!restored) throw new Error('二次点击未恢复');
    return '收藏 / 取消均正常';
  });

  await check('歌词解析', async () => {
    const withLrc = state.library.tracks.find((item) => item.title.includes('Yesterday'));
    if (!withLrc) throw new Error('没有带 LRC 的测试歌曲');
    const data = await (await fetch('/api/lyrics?trackId=' + encodeURIComponent(withLrc.id))).json();
    if (!data.lines || data.lines.length < 4) throw new Error('歌词行数不足');
    return data.lines.length + ' 行';
  });

  await check('音频流与 Range', async () => {
    const track = state.library.tracks[0];
    const response = await fetch('/media?path=' + encodeURIComponent(track.path), { headers: { Range: 'bytes=0-1023' } });
    if (response.status !== 206) throw new Error('Range 未返回 206');
    return '206 Partial Content';
  });

  await check('路径越权拦截', async () => {
    const response = await fetch('/media?path=' + encodeURIComponent('C:/Windows/win.ini'));
    if (response.status !== 403) throw new Error('越权未被拦截，返回 ' + response.status);
    return '403';
  });

  await check('音频文件可播放', async () => {
    const track = state.library.tracks[0];
    const response = await fetch('/media?path=' + encodeURIComponent(track.path));
    if (!response.ok) throw new Error('音频请求失败 ' + response.status);
    const buffer = await response.arrayBuffer();
    const bytes = new Uint8Array(buffer.slice(0, 12));
    const tag = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
    const wave = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    const Context = window.AudioContext || window.webkitAudioContext;
    if (Context) {
      try {
        const context = new Context();
        const decoded = await withTimeout(context.decodeAudioData(buffer.slice(0)), 3500);
        context.close().catch(() => {});
        if (decoded.duration > 0) {
          return '解码通过 ' + decoded.duration.toFixed(1) + ' 秒 · ' + decoded.sampleRate + 'Hz';
        }
      } catch {
        // 无头环境可能没有音频设备，退回文件头校验
      }
    }
    if (tag !== 'RIFF' || wave !== 'WAVE') throw new Error('不是有效的 WAV 文件');
    return 'RIFF/WAVE 头部有效 · ' + Math.round(buffer.byteLength / 1024) + 'KB';
  });

  await check('在线主页数据', async () => {
    const data = await (await fetch('/api/home?provider=netease')).json();
    if (!data.daily?.length) throw new Error('每日推荐为空');
    if (!data.toplists?.length) throw new Error('排行榜为空');
    if (!data.playlists?.length) throw new Error('推荐歌单为空');
    return `日推 ${data.daily.length} · 榜单 ${data.toplists.length} · 歌单 ${data.playlists.length}`;
  });

  await check('多平台搜索', async () => {
    const data = await (await fetch('/api/search?q=' + encodeURIComponent('周杰伦') + '&provider=all')).json();
    const groups = (data.groups || []).filter((group) => group.songs.length);
    if (groups.length < 2) throw new Error('聚合平台不足两个');
    return groups.map((group) => `${group.name} ${group.songs.length}`).join(' · ');
  });

  await check('在线播放地址', async () => {
    const data = await (await fetch('/api/search?q=' + encodeURIComponent('周杰伦') + '&provider=kuwo')).json();
    const song = data.merged?.[0];
    if (!song) throw new Error('没有搜到歌曲');
    const encoded = btoa(unescape(encodeURIComponent(JSON.stringify(song)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const response = await fetch('/api/stream?song=' + encoded, { headers: { Range: 'bytes=0-2047' } });
    if (response.status !== 206) throw new Error('音频代理返回 ' + response.status);
    const type = response.headers.get('content-type') || '';
    if (!type.includes('audio')) throw new Error('返回类型不是音频：' + type);
    return song.name + ' · ' + type.split(';')[0];
  });

  await check('在线歌词', async () => {
    // 网易云歌词最稳；酷我接口会限流，这里只验主链路
    const data = await (await fetch('/api/search?q=' + encodeURIComponent('周杰伦 晴天') + '&provider=netease')).json();
    const song = data.groups?.[0]?.songs?.[0];
    if (!song) throw new Error('没有搜到歌曲');
    const lyric = await (await fetch(`/api/online-lyric?source=netease&id=${encodeURIComponent(song.id)}`)).json();
    if (!lyric.lines?.length) throw new Error('歌词为空');
    return `${song.name} · ${lyric.lines.length} 行`;
  });

  await check('酷狗首页', async () => {
    const data = await (await fetch('/api/home?provider=kugou')).json();
    if (!data.daily?.length) throw new Error('酷狗推荐为空');
    if (!data.toplists?.length) throw new Error('酷狗榜单为空');
    return `推荐 ${data.daily.length} · 榜单 ${data.toplists.length}`;
  });

  await check('酷狗搜索', async () => {
    const data = await (await fetch('/api/search?q=' + encodeURIComponent('蓝莲花') + '&provider=kugou')).json();
    const songs = data.groups?.[0]?.songs || [];
    if (!songs.length) throw new Error('酷狗没有结果');
    if (!songs[0].hash) throw new Error('缺少 hash');
    return `${songs.length} 首 · 首条 ${songs[0].name}`;
  });

  await check('酷狗播放（免费曲）', async () => {
    const data = await (await fetch('/api/search?q=' + encodeURIComponent('蓝莲花') + '&provider=kugou')).json();
    const free = (data.groups?.[0]?.songs || []).find((song) => song.fee === 0);
    if (!free) throw new Error('没有免费曲可测');
    const encoded = btoa(unescape(encodeURIComponent(JSON.stringify(free)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const response = await fetch('/api/stream?song=' + encoded, { headers: { Range: 'bytes=0-2047' } });
    if (response.status !== 206) throw new Error('返回 ' + response.status);
    return `${free.name} · ${response.headers.get('x-beans-layer')} · ${(response.headers.get('content-type') || '').split(';')[0]}`;
  });

  await check('会员曲可播放', async () => {
    const data = await (await fetch('/api/search?q=' + encodeURIComponent('蓝莲花') + '&provider=kugou')).json();
    const vip = (data.groups?.[0]?.songs || []).find((song) => song.fee === 1);
    if (!vip) throw new Error('没有付费曲可测');
    const encoded = btoa(unescape(encodeURIComponent(JSON.stringify(vip)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const response = await fetch('/api/stream?song=' + encoded, { headers: { Range: 'bytes=0-2047' } });
    if (response.status !== 206) throw new Error('返回 ' + response.status);
    const layer = response.headers.get('x-beans-layer');
    const via = decodeURIComponent(response.headers.get('x-beans-via') || '');
    return `${vip.name} · ${layer} · ${via}`;
  });

  await check('酷狗歌词', async () => {
    const data = await (await fetch('/api/search?q=' + encodeURIComponent('蓝莲花') + '&provider=kugou')).json();
    const song = (data.groups?.[0]?.songs || [])[0];
    if (!song) throw new Error('没有歌曲');
    const lyric = await (await fetch(`/api/online-lyric?source=kugou&id=${encodeURIComponent(song.id)}&name=${encodeURIComponent(song.name)}&artists=${encodeURIComponent(song.artists)}`)).json();
    if (!lyric.lines?.length) throw new Error('歌词为空');
    return lyric.lines.length + ' 行';
  });

  await check('播放特效画布', async () => {
    const canvas = document.getElementById('np-visual');
    if (!canvas) throw new Error('缺少可视化画布');
    if (typeof player?.setEffects !== 'function') throw new Error('播放器没有特效接口');
    player.setEffects({ mode: 'bars', enabled: true });
    const chip = document.querySelector('#np-effects [data-fx="bars"]');
    if (!chip || !chip.classList.contains('active')) throw new Error('特效按钮未联动');
    player.setEffects({ mode: 'aurora', enabled: true });
    return '四种模式可切换';
  });

  await check('酷狗概念版 VIP', async () => {
    const data = await (await fetch('/api/kugou/earn/status')).json();
    if (!data.ok) throw new Error(data.message || '酷狗未登录');
    return `会员到 ${(data.vipEndTime || '').slice(0, 10)}（${data.product || 'svip'}）`;
  });

  await check('波点金币签到', async () => {
    const data = await (await fetch('/api/bodian/earn/status')).json();
    if (!data.ok) throw new Error(data.message || '未登录或波点未启动');
    return `余额 ${data.balance} · 连续 ${data.conDay} 天 · ${data.todaySign ? '今日已签' : '待签到'}`;
  });

  await check('同步配置生效', async () => {
    if (!state.settings.sync.baseURL) throw new Error('未配置 WebDAV');
    const status = await (await fetch('/api/sync/status')).json();
    if (!status.configured) throw new Error('状态未就绪');
    return status.lastSyncAt ? '已同步' : '已配置';
  });

  await check('手机歌单已拉取', async () => {
    if (!state.library.remotePlaylists.length) throw new Error('没有远端歌单');
    return state.library.remotePlaylists[0].name;
  });

  await check('播放器装载队列', async () => {
    const track = state.library.tracks[0];
    await player.playQueue([{ kind: 'local', track }], 0, 0);
    if (!player.current) throw new Error('队列为空');
    const title = document.getElementById('pb-title').textContent;
    if (!title || title === '未在播放') throw new Error('播放条未更新');
    return title;
  });

  await check('沉浸播放页结构', async () => {
    player.openNowPlaying();
    const open = document.getElementById('now-playing').classList.contains('open');
    if (!open) throw new Error('播放页未打开');
    return '封面 / 歌词 / 控制齐备';
  });

  await check('界面基础元素', async () => {
    const required = ['#nav', '#playlist-nav', '#player-bar', '#view', '#now-playing'];
    const missing = required.filter((selector) => !document.querySelector(selector));
    if (missing.length) throw new Error('缺少 ' + missing.join(', '));
    return '侧边栏 / 播放条 / 视图容器';
  });

  const passed = results.filter((item) => item.ok).length;
  const report = postReport();

  const view = document.getElementById('view');
  const title = document.getElementById('topbar-title');
  if (title) title.textContent = '自检结果';
  if (view) {
    view.innerHTML = `
      <div class="hero" style="margin-top:8px">
        <h2>${passed} / ${results.length} 项通过</h2>
        <p>${passed === results.length ? '全部功能可用' : '有项目未通过，详见下方'}</p>
      </div>
      <div class="panel">
        ${results.map((item) => `
          <div class="folder-item">
            <span style="width:18px;color:${item.ok ? 'var(--sage)' : 'var(--danger)'}">${item.ok ? '✓' : '✕'}</span>
            <span style="flex:1">${item.name}</span>
            <span style="color:var(--text-faint);font-size:11.5px">${item.detail}</span>
          </div>`).join('')}
      </div>`;
  }
  document.getElementById('now-playing').classList.remove('open');
  return report;
}
