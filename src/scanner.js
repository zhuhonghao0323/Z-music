import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { COVER_DIR, ensureAppDir } from './paths.js';

const AUDIO_EXT = new Set(['.mp3', '.flac', '.m4a', '.aac', '.wav', '.ogg', '.opus']);
const SKIP_DIRS = new Set(['$recycle.bin', 'system volume information', 'node_modules', '.git', 'covers']);

function syncsafeInt(buffer, offset) {
  return ((buffer[offset] & 0x7f) << 21) |
    ((buffer[offset + 1] & 0x7f) << 14) |
    ((buffer[offset + 2] & 0x7f) << 7) |
    (buffer[offset + 3] & 0x7f);
}

function swap16(buffer) {
  const copy = Buffer.from(buffer);
  for (let i = 0; i + 1 < copy.length; i += 2) {
    const a = copy[i];
    copy[i] = copy[i + 1];
    copy[i + 1] = a;
  }
  return copy;
}

function decodeID3Text(data) {
  if (!data.length) return '';
  const encoding = data[0];
  const body = data.subarray(1);
  let text = '';
  if (encoding === 0) text = body.toString('latin1');
  else if (encoding === 1) {
    if (body[0] === 0xff && body[1] === 0xfe) text = body.subarray(2).toString('utf16le');
    else if (body[0] === 0xfe && body[1] === 0xff) text = swap16(body.subarray(2)).toString('utf16le');
    else text = body.toString('utf16le');
  } else if (encoding === 2) {
    text = swap16(body).toString('utf16le');
  } else {
    text = body.toString('utf8');
  }
  return text.replace(/\u0000/g, '').trim();
}

function findImage(buffer) {
  const jpeg = buffer.indexOf(Buffer.from([0xff, 0xd8, 0xff]));
  const png = buffer.indexOf(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  let start = -1;
  if (jpeg >= 0 && png >= 0) start = Math.min(jpeg, png);
  else start = jpeg >= 0 ? jpeg : png;
  if (start < 0) return null;
  return buffer.subarray(start);
}

function parseID3(buffer) {
  if (buffer.length < 10 || buffer.toString('ascii', 0, 3) !== 'ID3') return null;
  const version = buffer[3];
  const flags = buffer[5];
  const tagSize = syncsafeInt(buffer, 6);
  let offset = 10;
  if (flags & 0x40) {
    const extSize = buffer.readUInt32BE(offset);
    offset += extSize + 4;
  }
  const end = Math.min(buffer.length, 10 + tagSize);
  const tags = {};
  let cover = null;
  const frameHeader = version === 2 ? 6 : 10;
  while (offset + frameHeader <= end) {
    const idLen = version === 2 ? 3 : 4;
    const id = buffer.toString('ascii', offset, offset + idLen);
    if (!/^[A-Z0-9]+$/.test(id)) break;
    let frameSize;
    if (version === 2) frameSize = (buffer[offset + 3] << 16) | (buffer[offset + 4] << 8) | buffer[offset + 5];
    else if (version === 4) frameSize = syncsafeInt(buffer, offset + 4);
    else frameSize = buffer.readUInt32BE(offset + 4);
    const dataStart = offset + frameHeader;
    const dataEnd = dataStart + frameSize;
    if (frameSize <= 0 || dataEnd > buffer.length) break;
    const data = buffer.subarray(dataStart, dataEnd);
    if (id === 'TIT2' || id === 'TT2') tags.title = decodeID3Text(data);
    else if (id === 'TPE1' || id === 'TP1') tags.artist = decodeID3Text(data);
    else if (id === 'TALB' || id === 'TAL') tags.album = decodeID3Text(data);
    else if (id === 'APIC' || id === 'PIC') cover = findImage(data);
    offset = dataEnd;
  }
  return { title: tags.title, artist: tags.artist, album: tags.album, cover };
}

function parseFlac(buffer) {
  if (buffer.length < 4 || buffer.toString('ascii', 0, 4) !== 'fLaC') return null;
  let offset = 4;
  const tags = {};
  let cover = null;
  while (offset + 4 <= buffer.length) {
    const header = buffer[offset];
    const isLast = (header & 0x80) !== 0;
    const type = header & 0x7f;
    const size = (buffer[offset + 1] << 16) | (buffer[offset + 2] << 8) | buffer[offset + 3];
    const start = offset + 4;
    const end = start + size;
    if (end > buffer.length) break;
    const data = buffer.subarray(start, end);
    if (type === 4) {
      try {
        let cursor = 0;
        const vendorLength = data.readUInt32LE(cursor);
        cursor += 4 + vendorLength;
        const count = data.readUInt32LE(cursor);
        cursor += 4;
        for (let i = 0; i < count && cursor + 4 <= data.length; i += 1) {
          const length = data.readUInt32LE(cursor);
          cursor += 4;
          const entry = data.toString('utf8', cursor, cursor + length);
          cursor += length;
          const eq = entry.indexOf('=');
          if (eq > 0) tags[entry.slice(0, eq).toUpperCase()] = entry.slice(eq + 1);
        }
      } catch {
        // 标签损坏就退回文件名
      }
    } else if (type === 6) {
      cover = findImage(data);
    }
    if (isLast) break;
    offset = end;
  }
  return {
    title: tags.TITLE,
    artist: tags.ARTIST || tags.ALBUMARTIST,
    album: tags.ALBUM,
    cover
  };
}

function readTags(filePath) {
  let handle;
  try {
    const stat = fs.statSync(filePath);
    const length = Math.min(stat.size, 2 * 1024 * 1024);
    const buffer = Buffer.alloc(length);
    handle = fs.openSync(filePath, 'r');
    fs.readSync(handle, buffer, 0, length, 0);
    const ext = path.extname(filePath).toLowerCase();
    let parsed = null;
    if (ext === '.mp3') parsed = parseID3(buffer);
    else if (ext === '.flac') parsed = parseFlac(buffer);
    else if (ext === '.m4a' || ext === '.aac') parsed = parseM4A(buffer);
    return parsed || {};
  } catch {
    return {};
  } finally {
    if (handle !== undefined) {
      try { fs.closeSync(handle); } catch { /* ignore */ }
    }
  }
}

// M4A：在 moov/udta/meta/ilst 里找 ©nam / ©ART / ©alb / covr
function parseM4A(buffer) {
  const names = { '\u00a9nam': 'title', '\u00a9ART': 'artist', '\u00a9alb': 'album' };
  const result = {};
  let cover = null;
  const text = buffer.toString('latin1');
  for (const [atom, key] of Object.entries(names)) {
    const index = text.indexOf(atom);
    if (index < 0) continue;
    const dataIndex = text.indexOf('data', index);
    if (dataIndex < 0) continue;
    const start = dataIndex + 8;
    const length = buffer.readUInt32BE(dataIndex + 4) - 8;
    if (length > 0 && start + length <= buffer.length) {
      result[key] = buffer.toString('utf8', start + 8, start + length).replace(/\u0000/g, '').trim();
    }
  }
  const coverIndex = text.indexOf('covr');
  if (coverIndex >= 0) cover = findImage(buffer.subarray(coverIndex));
  if (cover) result.cover = cover;
  return result;
}

function decodeEntities(value) {
  return String(value || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function guessFromPath(filePath, root) {
  const ext = path.extname(filePath);
  let base = path.basename(filePath, ext).replace(/^\s*\d{1,3}[.\-_ ]+/, '').trim();
  let artist = '';
  let title = base;
  const dash = base.split(/\s+-\s+/);
  if (dash.length >= 2) {
    artist = dash[0].trim();
    title = dash.slice(1).join(' - ').trim();
  }
  const dir = path.dirname(filePath);
  const album = path.basename(dir);
  if (!artist) {
    const parent = path.dirname(dir);
    if (parent.length > root.length) artist = path.basename(parent);
  }
  return { title: title || base, artist, album: album === path.basename(root) ? '本地音乐' : album };
}

function cacheCover(buffer) {
  if (!buffer || !buffer.length) return '';
  ensureAppDir();
  const hash = crypto.createHash('sha1').update(buffer).digest('hex').slice(0, 20);
  const file = path.join(COVER_DIR, hash + '.img');
  if (!fs.existsSync(file)) {
    try { fs.writeFileSync(file, buffer); } catch { return ''; }
  }
  return '/cover/' + hash;
}

function folderCover(dir) {
  for (const name of ['cover.jpg', 'cover.jpeg', 'cover.png', 'folder.jpg', 'folder.png', 'front.jpg', 'front.png']) {
    const candidate = path.join(dir, name);
    if (fs.existsSync(candidate)) {
      try { return cacheCover(fs.readFileSync(candidate)); } catch { return ''; }
    }
  }
  return '';
}

function walk(dir, out, depth) {
  if (depth > 8) return;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const name = entry.name;
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(name.toLowerCase())) continue;
      walk(path.join(dir, name), out, depth + 1);
    } else if (entry.isFile()) {
      if (AUDIO_EXT.has(path.extname(name).toLowerCase())) {
        out.push(path.join(dir, name));
      }
    }
  }
}

export function scanFolders(folders, existingTracks = []) {
  const byPath = new Map(existingTracks.map((track) => [track.path, track]));
  const tracks = [];
  const seen = new Set();

  for (const root of folders) {
    if (!root || !fs.existsSync(root)) continue;
    const files = [];
    walk(root, files, 0);
    for (const file of files) {
      if (seen.has(file)) continue;
      seen.add(file);
      const existing = byPath.get(file);
      let stat;
      try { stat = fs.statSync(file); } catch { continue; }

      if (existing && existing.size === stat.size && existing.mtimeMs === stat.mtimeMs) {
        tracks.push(existing);
        continue;
      }

      const tags = readTags(file);
      const guessed = guessFromPath(file, root);
      let cover = tags.cover ? cacheCover(tags.cover) : '';
      if (!cover) cover = folderCover(path.dirname(file));
      tracks.push({
        id: existing ? existing.id : 't_' + crypto.randomBytes(6).toString('hex'),
        path: file,
        title: decodeEntities(tags.title) || guessed.title,
        artist: decodeEntities(tags.artist) || guessed.artist,
        album: decodeEntities(tags.album) || guessed.album,
        cover,
        duration: existing ? existing.duration || 0 : 0,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        addedAt: existing ? existing.addedAt : Date.now()
      });
    }
  }

  tracks.sort((a, b) => (a.artist || '').localeCompare(b.artist || '', 'zh-CN') || a.title.localeCompare(b.title, 'zh-CN'));
  return tracks;
}

export function isAudioPath(filePath) {
  return AUDIO_EXT.has(path.extname(filePath).toLowerCase());
}

export function findSidecarLyrics(filePath) {
  const ext = path.extname(filePath);
  const base = filePath.slice(0, -ext.length);
  for (const candidate of [base + '.lrc', base + '.LRC']) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}
