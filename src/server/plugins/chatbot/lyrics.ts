import { boundedText, safeFetch } from './network';

export interface LyricsMatch {
  title: string;
  artist: string;
  album: string;
  durationSeconds?: number;
  instrumental: boolean;
  plainLyrics?: string;
  syncedLyrics?: string;
}

const LYRICS_ENDPOINT = 'https://lrclib.net/api/search';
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

/**
 * LRCLIB 是公开的歌词库，返回纯文本和带时间轴的歌词；时间轴可直接作为换气与音调标注的参考。
 * 调用方只应把可确认的短片段交给语音合成，避免整首照搬。
 */
export async function searchLyrics(title: string, artist = '', fetchImpl: typeof fetch = fetch): Promise<LyricsMatch[]> {
  const query = `${title} ${artist}`.normalize('NFKC').trim();
  if (!query || query.length > 200) throw new Error('Lyrics query must be between 1 and 200 characters.');
  const response = await safeFetch(`${LYRICS_ENDPOINT}?q=${encodeURIComponent(query)}`, {
    headers: { accept: 'application/json' },
  }, fetchImpl, 12_000);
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
