import { boundedText, safeFetch } from './network';

export interface LyricsMatch {
  title: string;
  artist: string;
  album: string;
  durationSeconds?: number;
  instrumental: boolean;
  plainLyrics?: string;
  syncedLyrics?: string;
  /** 网易云的外文歌词翻译，便于模型理解原文含义后再演唱。 */
  translation?: string;
}

const LYRICS_ENDPOINT = 'https://lrclib.net/api/search';
const NETEASE_SEARCH = 'https://music.163.com/api/search/get/web';
const NETEASE_LYRIC = 'https://music.163.com/api/song/lyric';
const NETEASE_HEADERS = { 'user-agent': 'Mozilla/5.0', referer: 'https://music.163.com/' };
const MAX_LYRICS_CHARS = 4_000;
const MAX_MATCHES = 3;
const MAX_CANDIDATES = 20;

function text(value: unknown, limit = 300): string {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function normalized(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[\s\-_/]+/g, '');
}

export function selectLyricsMatches(payload: unknown, limit = MAX_CANDIDATES): LyricsMatch[] {
  if (!Array.isArray(payload)) return [];
  const matches: LyricsMatch[] = [];
  for (const item of payload) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const title = text(record.trackName);
    if (!title || record.instrumental === true) continue;
    const plain = text(record.plainLyrics, MAX_LYRICS_CHARS);
    const synced = text(record.syncedLyrics, MAX_LYRICS_CHARS);
    if (!plain && !synced) continue;
    matches.push({
      title,
      artist: text(record.artistName),
      album: text(record.albumName),
      ...(typeof record.duration === 'number' && Number.isFinite(record.duration) && record.duration > 0
        ? { durationSeconds: Math.round(record.duration) } : {}),
      instrumental: false,
      ...(plain ? { plainLyrics: plain } : {}),
      ...(synced ? { syncedLyrics: synced } : {}),
    });
    if (matches.length >= limit) break;
  }
  return matches;
}

const CREDIT_LINE = /^(?:作词|作曲|编曲|制作人|制谱|俄语顾问|翻译|混音|母带|监制|出品|词|曲)[^：:]{0,30}[:：]|^.{0,40}(?:演唱|原唱|翻唱|和声|录音|吉他|钢琴|弦乐)[^：:]{0,20}[:：]/i;

function stripLrcTimestamps(line: string): string {
  return line.replace(/\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]/g, '').trim();
}

function lrcToPlain(lrc: string): string {
  return lrc.split(/\r?\n/)
    .filter((line) => !/^\s*\[[a-z]+:/i.test(line))
    .map(stripLrcTimestamps)
    .filter((line) => Boolean(line) && !CREDIT_LINE.test(line))
    .join('\n')
    .slice(0, MAX_LYRICS_CHARS);
}

export function parseNeteaseLyrics(payload: unknown): { syncedLyrics?: string; translation?: string } {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return {};
  const record = payload as Record<string, unknown>;
  const lyric = record.lrc && typeof record.lrc === 'object' && !Array.isArray(record.lrc)
    ? (record.lrc as Record<string, unknown>).lyric : undefined;
  const translated = record.tlyric && typeof record.tlyric === 'object' && !Array.isArray(record.tlyric)
    ? (record.tlyric as Record<string, unknown>).lyric : undefined;
  const clean = (value: unknown): string | undefined => {
    if (typeof value !== 'string' || !value.trim()) return undefined;
    const lines = value.split(/\r?\n/).filter((line) => !CREDIT_LINE.test(stripLrcTimestamps(line)));
    return lines.join('\n').trim().slice(0, MAX_LYRICS_CHARS) || undefined;
  };
  const syncedLyrics = clean(lyric);
  const translation = clean(translated);
  return { ...(syncedLyrics ? { syncedLyrics } : {}), ...(translation ? { translation } : {}) };
}

export function selectNeteaseSong(songs: unknown, title: string, artist: string): Record<string, unknown> | undefined {
  if (!Array.isArray(songs)) return undefined;
  const wanted = normalized(title);
  const tokens = title.normalize('NFKC').toLowerCase().split(/[\s\-_/:：()（）《》[\]【】]+/).filter((token) => Array.from(token).length >= 2);
  let best: Record<string, unknown> | undefined;
  let bestScore = 0;
  for (const item of songs) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const name = text(record.name);
    if (!name) continue;
    const artists = Array.isArray(record.artists)
      ? record.artists.map((entry) => entry && typeof entry === 'object' ? text((entry as Record<string, unknown>).name) : '').join(' ')
      : '';
    const haystack = `${name} ${artists}`.toLowerCase();
    let score = 0;
    if (normalized(name) === wanted) score += 6;
    else if (normalized(name).includes(wanted) || wanted.includes(normalized(name))) score += 4;
    score += tokens.filter((token) => haystack.includes(token)).length;
    if (artist && artists.toLowerCase().includes(artist.toLowerCase())) score += 3;
    if (score > bestScore) { best = record; bestScore = score; }
  }
  return best;
}

/** 网易云覆盖大量中文/游戏 OST；LRCLIB 查不到时用它补齐，并返回带时间轴的原词与翻译。 */
async function searchNetease(title: string, artist: string, fetchImpl: typeof fetch): Promise<LyricsMatch[]> {
  const query = `${title} ${artist}`.trim();
  if (!query) return [];
  const search = await safeFetch(`${NETEASE_SEARCH}?s=${encodeURIComponent(query)}&type=1&limit=5`, {
    headers: NETEASE_HEADERS,
  }, fetchImpl, 6_000);
  let payload: unknown;
  try { payload = JSON.parse(await boundedText(search, 512_000)); } catch { throw new Error('Lyrics provider returned invalid data.'); }
  const result = payload && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Record<string, unknown>).result : undefined;
  const songs = result && typeof result === 'object' && !Array.isArray(result) ? (result as Record<string, unknown>).songs : undefined;
  const song = selectNeteaseSong(songs, title, artist);
  if (!song) return [];
  const id = song.id;
  if (typeof id !== 'number' && typeof id !== 'string') return [];
  const lyricResponse = await safeFetch(`${NETEASE_LYRIC}?id=${encodeURIComponent(String(id))}&lv=1&kv=1&tv=-1`, {
    headers: NETEASE_HEADERS,
  }, fetchImpl, 6_000);
  let lyricPayload: unknown;
  try { lyricPayload = JSON.parse(await boundedText(lyricResponse, 1_000_000)); } catch { throw new Error('Lyrics provider returned invalid data.'); }
  const parsed = parseNeteaseLyrics(lyricPayload);
  if (!parsed.syncedLyrics) return [];
  const plainLyrics = lrcToPlain(parsed.syncedLyrics);
  if (!plainLyrics) return [];
  const artists = Array.isArray(song.artists)
    ? song.artists.map((entry) => entry && typeof entry === 'object' ? text((entry as Record<string, unknown>).name) : '').filter(Boolean).join(' / ')
    : '';
  const album = song.album && typeof song.album === 'object' && !Array.isArray(song.album) ? text((song.album as Record<string, unknown>).name) : '';
  const duration = typeof song.duration === 'number' && Number.isFinite(song.duration) && song.duration > 0 ? Math.round(song.duration / 1000) : undefined;
  return [{
    title: text(song.name), artist: artists, album,
    ...(duration !== undefined ? { durationSeconds: duration } : {}),
    instrumental: false, plainLyrics, syncedLyrics: parsed.syncedLyrics,
    ...(parsed.translation ? { translation: parsed.translation } : {}),
  }];
}

/** LRCLIB 对混合中英文的查询很敏感：分别用完整标题、拉丁标题、中文标题各查一次。 */
function lrclibQueries(title: string, artist: string): string[] {
  const latin = title.match(/[A-Za-z][A-Za-z0-9'’ -]*/g)?.join(' ').replace(/\s+/g, ' ').trim() ?? '';
  const cjk = title.match(/[\u3400-\u9fff]+/g)?.join(' ').trim() ?? '';
  return [...new Set([
    `${title} ${artist}`,
    latin ? `${latin} ${artist}` : '',
    cjk ? `${cjk} ${artist}` : '',
    latin,
    cjk,
  ].map((query) => query.trim()).filter(Boolean))];
}

async function searchLrclib(query: string, title: string, fetchImpl: typeof fetch): Promise<LyricsMatch[]> {
  const response = await safeFetch(`${LYRICS_ENDPOINT}?q=${encodeURIComponent(query)}`, {
    headers: { accept: 'application/json' },
  }, fetchImpl, 6_000);
  const contentType = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    await response.body?.cancel();
    throw new Error('Lyrics provider did not return JSON.');
  }
  let payload: unknown;
  try { payload = JSON.parse(await boundedText(response, 1_500_000)); }
  catch { throw new Error('Lyrics provider returned invalid data.'); }
  const wanted = normalized(title);
  return selectLyricsMatches(payload)
    .sort((left, right) => {
      const leftScore = (normalized(left.title).includes(wanted) ? 0 : 2) + (left.syncedLyrics ? 0 : 1);
      const rightScore = (normalized(right.title).includes(wanted) ? 0 : 2) + (right.syncedLyrics ? 0 : 1);
      return leftScore - rightScore;
    })
    .slice(0, MAX_MATCHES);
}

/**
 * LRCLIB 是公开的歌词库，返回纯文本和带时间轴的歌词；时间轴可直接作为换气与音调标注的参考。
 * 查不到时回退网易云，覆盖中文与游戏 OST。调用方只应把可确认的短片段交给语音合成。
 */
export async function searchLyrics(title: string, artist = '', fetchImpl: typeof fetch = fetch): Promise<LyricsMatch[]> {
  const query = `${title} ${artist}`.normalize('NFKC').trim();
  if (!query || query.length > 200) throw new Error('Lyrics query must be between 1 and 200 characters.');
  for (const candidate of lrclibQueries(title, artist)) {
    const matches = await searchLrclib(candidate, title, fetchImpl);
    if (matches.length) return matches;
  }
  return searchNetease(title, artist, fetchImpl);
}
