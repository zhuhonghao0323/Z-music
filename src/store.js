import fs from 'node:fs';
import { APP_DIR, LIBRARY_FILE, SETTINGS_FILE, ensureAppDir, emptyLibrary, emptySettings } from './paths.js';

let library = null;
let settings = null;
let writeTimer = null;

function readJSON(file, fallback) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    if (!text.trim()) return fallback();
    return { ...fallback(), ...JSON.parse(text) };
  } catch {
    return fallback();
  }
}

function atomicWrite(file, value) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

export function getLibrary() {
  if (!library) {
    ensureAppDir();
    library = readJSON(LIBRARY_FILE, emptyLibrary);
    if (!Array.isArray(library.tracks)) library.tracks = [];
    if (!Array.isArray(library.playlists)) library.playlists = [];
    if (!Array.isArray(library.folders)) library.folders = [];
    if (!Array.isArray(library.favorites)) library.favorites = [];
    if (!Array.isArray(library.remotePlaylists)) library.remotePlaylists = [];
    if (!Array.isArray(library.remoteFavorites)) library.remoteFavorites = [];
    if (!Array.isArray(library.favoritePlaylists)) library.favoritePlaylists = [];
  }
  return library;
}

export function saveLibrary() {
  if (!library) return;
  clearTimeout(writeTimer);
  writeTimer = setTimeout(() => {
    try {
      atomicWrite(LIBRARY_FILE, library);
    } catch (error) {
      console.error('保存曲库失败', error);
    }
  }, 120);
}

export function saveLibraryNow() {
  if (!library) return;
  clearTimeout(writeTimer);
  atomicWrite(LIBRARY_FILE, library);
}

export function getSettings() {
  if (!settings) {
    ensureAppDir();
    settings = readJSON(SETTINGS_FILE, emptySettings);
    const defaults = emptySettings();
    if (!settings.sync) settings.sync = defaults.sync;
    // readJSON 只合并顶层，嵌套字段要自己补齐，否则新增配置项读不到默认值
    if (!settings.sources) settings.sources = defaults.sources;
    else settings.sources = { ...defaults.sources, ...settings.sources };
    if (!settings.effects) settings.effects = defaults.effects;
    else settings.effects = { ...defaults.effects, ...settings.effects };
    if (!settings.island) settings.island = defaults.island;
    else settings.island = { ...defaults.island, ...settings.island };
  }
  return settings;
}

export function saveSettings() {
  if (!settings) return;
  try {
    atomicWrite(SETTINGS_FILE, settings);
  } catch (error) {
    console.error('保存设置失败', error);
  }
}

export function appDir() {
  return APP_DIR;
}
