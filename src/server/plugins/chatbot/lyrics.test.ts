import { describe, expect, it, vi } from 'vitest';
import { parseNeteaseLyrics, searchLyrics, selectLyricsMatches, selectNeteaseSong } from './lyrics';

const dns = () => Response.json({ Status: 0, Answer: [{ type: 1, data: '8.8.8.8' }] });

describe('lyrics search', () => {
  it('selects non-instrumental entries with usable lyrics and caps their length', () => {
    const matches = selectLyricsMatches([
      { trackName: 'A', artistName: 'X', instrumental: true, plainLyrics: 'nope' },
      { trackName: 'B', artistName: 'Y', plainLyrics: 'line'.repeat(2_000), syncedLyrics: '[00:01] line' },
      { trackName: '', plainLyrics: 'missing title' },
      { trackName: 'C', plainLyrics: '' },
    ]);
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({ title: 'B', artist: 'Y', instrumental: false });
    expect(matches[0].plainLyrics!.length).toBeLessThanOrEqual(4_000);
  });

  it('queries the public lyrics API and prefers an exact title with timing data', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('cloudflare-dns.com')) return dns();
      expect(url).toContain('https://lrclib.net/api/search?q=');
      expect(url).toContain(encodeURIComponent('Song Y'));
      return Response.json([
        { trackName: 'Song (Live)', artistName: 'X', plainLyrics: 'a' },
        { trackName: 'Song', artistName: 'Y', plainLyrics: 'b', syncedLyrics: '[00:01.00] b' },
        { trackName: 'Song', artistName: 'Z', plainLyrics: 'c' },
      ]);
    });
    const matches = await searchLyrics('Song', 'Y', fetchImpl as typeof fetch);
    expect(matches[0]).toMatchObject({ title: 'Song', artist: 'Y' });
    expect(matches[0].syncedLyrics).toBeTruthy();
    expect(matches).toHaveLength(3);
  });

  it('falls back to the NetEase lyric API when the public lyrics library has no match', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('cloudflare-dns.com')) return dns();
      if (url.includes('lrclib.net')) return Response.json([]);
      if (url.includes('music.163.com/api/search')) return Response.json({
        result: { songs: [
          { id: 2, name: 'Song (Live)', artists: [{ name: 'Other' }], album: { name: 'Live' }, duration: 60_000 },
          { id: 1, name: 'Song', artists: [{ name: 'Artist' }], album: { name: 'Album' }, duration: 61_000 },
        ] },
      });
      if (url.includes('music.163.com/api/song/lyric')) return Response.json({
        lrc: { lyric: '[00:01.00] line one\n[00:02.00] line two' },
        tlyric: { lyric: '[00:01.00] translated' },
      });
      throw new Error(`Unexpected URL ${url}`);
    });
    const matches = await searchLyrics('Song', 'Artist', fetchImpl as typeof fetch);
    expect(matches[0]).toMatchObject({ title: 'Song', artist: 'Artist', album: 'Album', plainLyrics: 'line one\nline two' });
    expect(matches[0].translation).toContain('translated');
  });

  it('selects the matching NetEase song and parses its timed lyrics', () => {
    const songs = [
      { id: 2, name: 'Another', artists: [{ name: 'X' }] },
      { id: 1, name: 'Song', artists: [{ name: 'Artist' }] },
    ];
    expect(selectNeteaseSong(songs, 'Song', 'Artist')).toMatchObject({ id: 1 });
    expect(parseNeteaseLyrics({ lrc: { lyric: '[00:01.00] a' }, tlyric: { lyric: '[00:01.00] b' } }))
      .toEqual({ syncedLyrics: '[00:01.00] a', translation: '[00:01.00] b' });
  });

  it('rejects empty queries and non-JSON responses', async () => {
    await expect(searchLyrics(' ', '', vi.fn() as unknown as typeof fetch)).rejects.toThrow('query');
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => String(input).includes('cloudflare-dns.com')
      ? dns() : new Response('<html>no</html>', { headers: { 'content-type': 'text/html' } }));
    await expect(searchLyrics('Song', '', fetchImpl as typeof fetch)).rejects.toThrow('JSON');
  });
});
