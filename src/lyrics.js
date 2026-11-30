// LRC 解析：支持一行多个时间戳；同一时间的第二行自动合并为翻译
export function parseLRC(text) {
  const lines = String(text || '').split(/\r?\n/);
  const parsed = [];
  for (const raw of lines) {
    const matches = [...raw.matchAll(/\[(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g)];
    if (!matches.length) continue;
    const content = raw.replace(/\[[^\]]*\]/g, '').trim();
    if (!content) continue;
    for (const match of matches) {
      const minutes = Number(match[1]);
      const seconds = Number(match[2]);
      const fraction = match[3] ? Number(match[3]) : 0;
      const ms = match[3] && match[3].length === 3 ? fraction : fraction * 10;
      parsed.push({ time: minutes * 60 + seconds + ms / 1000, text: content });
    }
  }
  parsed.sort((a, b) => a.time - b.time);

  const merged = [];
  for (const line of parsed) {
    const last = merged[merged.length - 1];
    if (last && Math.abs(last.time - line.time) < 0.05) {
      if (!last.translation) last.translation = line.text;
    } else {
      merged.push({ ...line });
    }
  }
  return merged;
}

export function plainLyrics(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((line) => line.replace(/\[[^\]]*\]/g, '').trim())
    .filter(Boolean);
}
