import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

export const APP_DIR = path.join(process.env.APPDATA || os.homedir(), 'BeansMusic');
export const LIBRARY_FILE = path.join(APP_DIR, 'library.json');
export const SETTINGS_FILE = path.join(APP_DIR, 'settings.json');
export const COVER_DIR = path.join(APP_DIR, 'covers');

export function ensureAppDir() {
  for (const dir of [APP_DIR, COVER_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function emptyLibrary() {
  return {
    version: 1,
    folders: [],
    tracks: [],
    playlists: [],
    favorites: [],
    remotePlaylists: [],
    remotePlayback: null,
    remoteUpdatedAt: 0,
    lastSyncAt: 0
  };
}

export function emptySettings() {
  return {
    sync: { baseURL: '', username: '', password: '', directory: '/BeansMusic', auto: true },
    // 音源：酷狗为主（可选 Cookie 换 VIP），波点走本地服务，自定义脚本兜底
    sources: {
      kugouCookie: '',
      bodianBaseURL: 'http://127.0.0.1:3213',
      bodianCookie: '',
      prefer: 'kugou',
      allowCrossSource: true,
      autoCheckin: true,
      lastCheckinDate: ''
    },
    // 灵动岛：刘海/胶囊、停靠边、尺寸与收起时单行歌词
    island: { shape: 'notch', dock: 'top', size: 100, lyrics: true },
    // 播放特效（参考 lizi 的可视化强度与模式）
    effects: { enabled: true, mode: 'aurora', intensity: 0.62 },
    theme: 'dark',
    // 彩色渐变背景默认关闭，开启后深/浅主题都启用环境光
    gradient: false,
    lastVolume: 0.8,
    playMode: 'sequential'
  };
}
