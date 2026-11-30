import os from 'node:os';
import crypto from 'node:crypto';
import { WebDAVClient } from './core/webdav.js';
import { syncOnce, emptyDocument } from './core/sync.js';
import { getLibrary, getSettings, saveLibrary, saveSettings } from './store.js';

let syncing = false;
let lastError = null;
let lastResult = '';
let currentPlayback = null;
let lastPlaybackSignature = '';
let lastPlaybackStamp = 0;
let autoTimer = null;
let debounceTimer = null;

function settings() {
  return getSettings();
}

export function deviceId() {
  const value = settings();
  if (!value.deviceId) {
    value.deviceId = crypto.randomUUID();
    saveSettings();
  }
  return value.deviceId;
}

function deviceName() {
  return os.hostname() || 'Windows';
}

export function isConfigured() {
  const sync = settings().sync || {};
  return Boolean((sync.baseURL || '').trim());
}

function makeClient() {
  const sync = settings().sync || {};
  if (!sync.baseURL) throw new Error('请先填写 WebDAV 地址');
  return new WebDAVClient({
    baseURL: sync.baseURL.trim(),
    username: sync.username || '',
    password: sync.password || '',
    directory: sync.directory || '/BeansMusic'
  });
}

export async function testConnection() {
  try {
    const client = makeClient();
    await client.ping();
    await client.ensureDirectory();
    return { ok: true, message: '连接成功：' + client.fileURL() };
  } catch (error) {
    return { ok: false, message: error.message || '连接失败' };
  }
}

/** 记录当前播放；只有「手机端曲目」才写进同步文档，本地文件不会污染 iOS 曲库 */
export function setPlayback(payload) {
  if (!payload) return;
  currentPlayback = {
    kind: payload.kind === 'remote' ? 'remote' : 'local',
    song: payload.song || null,
    track: payload.track || null,
    position: Number(payload.position) || 0,
    duration: Number(payload.duration) || 0,
    isPlaying: Boolean(payload.isPlaying),
    playMode: payload.playMode || 'sequential'
  };
  scheduleAutoSync();
}

function buildPlaybackDoc() {
  if (!currentPlayback || currentPlayback.kind !== 'remote' || !currentPlayback.song) return null;
  const identity = currentPlayback.song.identityKey || `${currentPlayback.song.source}-${currentPlayback.song.id}`;
  const signature = `${identity}|${currentPlayback.isPlaying}`;
  let stamp = lastPlaybackStamp;
  if (signature !== lastPlaybackSignature || currentPlayback.isPlaying) {
    stamp = Date.now();
    lastPlaybackSignature = signature;
    lastPlaybackStamp = stamp;
  }
  return {
    song: currentPlayback.song,
    position: currentPlayback.position,
    duration: currentPlayback.duration || currentPlayback.song.duration || 0,
    isPlaying: currentPlayback.isPlaying,
    playMode: currentPlayback.playMode,
    updatedAt: stamp,
    deviceId: deviceId()
  };
}

export async function syncNow({ quiet = false } = {}) {
  if (syncing) return { ok: false, message: '正在同步' };
  if (!isConfigured()) {
    if (!quiet) lastError = '请先填写 WebDAV 地址';
    return { ok: false, message: '请先填写 WebDAV 地址' };
  }
  syncing = true;
  lastError = null;
  if (!quiet) lastResult = '正在同步…';

  try {
    const client = makeClient();
    const library = getLibrary();
    const local = emptyDocument({
      deviceId: deviceId(),
      deviceName: deviceName(),
      playlists: library.remotePlaylists || [],
      playback: buildPlaybackDoc()
    });

    const merged = await syncOnce(client, local, {
      deviceId: deviceId(),
      deviceName: deviceName()
    });

    library.remotePlaylists = merged.playlists || [];
    library.remoteUpdatedAt = merged.updatedAt || Date.now();
    library.lastSyncAt = Date.now();
    library.remotePlayback = merged.playback && merged.playback.deviceId !== deviceId() ? merged.playback : null;
    saveLibrary();

    lastResult = `已同步 ${library.remotePlaylists.length} 个歌单`;
    return { ok: true, message: lastResult, playlists: library.remotePlaylists.length };
  } catch (error) {
    lastError = error.message || '同步失败';
    lastResult = '同步失败：' + lastError;
    return { ok: false, message: lastResult };
  } finally {
    syncing = false;
  }
}

function scheduleAutoSync() {
  const sync = settings().sync || {};
  if (!sync.auto || !isConfigured()) return;
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    syncNow({ quiet: true }).catch(() => {});
  }, 6000);
}

export function startAutoSync() {
  clearInterval(autoTimer);
  autoTimer = setInterval(() => {
    const sync = settings().sync || {};
    if (!sync.auto || !isConfigured()) return;
    syncNow({ quiet: true }).catch(() => {});
  }, 60 * 1000);
  if (isConfigured() && (settings().sync || {}).auto) {
    setTimeout(() => { syncNow({ quiet: true }).catch(() => {}); }, 2500);
  }
}

export function status() {
  const library = getLibrary();
  return {
    configured: isConfigured(),
    syncing,
    lastSyncAt: library.lastSyncAt || 0,
    lastResult,
    lastError,
    remotePlayback: library.remotePlayback || null,
    deviceId: deviceId(),
    deviceName: deviceName()
  };
}
