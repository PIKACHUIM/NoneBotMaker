import { describe, expect, it, vi } from 'vitest';
import { isNewsQuery, parseBaiduMobile, parseBingRss, parseDuckDuckGoHtml, parseDuckDuckGoLite, webSearch } from './search';

const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
const dns = () => json({ Status: 0, Answer: [{ type: 1, data: '8.8.8.8' }] });
const routed = (handler: (url: string) => Response | Promise<Response>) => vi.fn(async (input: RequestInfo | URL) => (
  String(input).includes('cloudflare-dns.com') ? dns() : handler(String(input))
));

const ddgHtml = `
<div class="result results_links results_links_deep web-result">
  <div class="links_main links_deep result__body">
    <h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa%3Fx%3D1&amp;rut=abc">A &amp; B <b>title</b></a></h2>
    <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa">Snippet &quot;one&quot; with &#39;quotes&#39;.</a>
  </div>
</div>
<div class="result results_links results_links_deep web-result">
  <div class="links_main links_deep result__body">
    <a class="result__a" href="https://direct.example/b">Direct</a>
    <a class="result__snippet">Second snippet.</a>
  </div>
</div>`;

describe('free web search parsers', () => {
  it('parses DuckDuckGo html results and decodes redirect links', () => {
    expect(parseDuckDuckGoHtml(ddgHtml, 5)).toEqual([
      { title: 'A & B title', url: 'https://example.com/a?x=1', snippet: 'Snippet "one" with \'quotes\'.' },
      { title: 'Direct', url: 'https://direct.example/b', snippet: 'Second snippet.' },
    ]);
  });

  it('parses DuckDuckGo lite results', () => {
    const html = `
      <a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Flite.example%2Fpage&amp;rut=1" class='result-link'>Lite result</a>
      <td class='result-snippet'>Lite snippet</td>`;
    expect(parseDuckDuckGoLite(html, 3)).toEqual([{ title: 'Lite result', url: 'https://lite.example/page', snippet: 'Lite snippet' }]);
  });

  it('parses Bing RSS and skips non-http links', () => {
    const xml = `<rss><channel>
      <item><title>Bing &amp; title</title><link>https://bing.example/a</link><description><![CDATA[<b>hello</b> world]]></description></item>
      <item><title>Bad</title><link>javascript:alert(1)</link><description>nope</description></item>
    </channel></rss>`;
    expect(parseBingRss(xml, 5)).toEqual([{ title: 'Bing & title', url: 'https://bing.example/a', snippet: 'hello world' }]);
  });

  it('parses Baidu mobile SSR results and skips unsafe links', () => {
    const html = `<script>window.__state={"citationList":[{"abstract":"A &amp; B","title":"T","url":"https://example.com/a"},{"title":"bad","url":"javascript:1"}]};</script>`;
    expect(parseBaiduMobile(html, 5)).toEqual([{ title: 'T', url: 'https://example.com/a', snippet: 'A & B' }]);
  });

  it('uses Baidu mobile when DuckDuckGo is challenged', async () => {
    const fetchImpl = routed((url) => url.includes('duckduckgo')
      ? new Response('<html><div class="anomaly-modal">challenge</div></html>', { headers: { 'content-type': 'text/html' } })
      : new Response('<script>{"citationList":[{"title":"B","url":"https://b.example","abstract":"s"}]}</script>', { headers: { 'content-type': 'text/html' } }));
    await expect(webSearch('test', { engine: 'auto' }, fetchImpl as typeof fetch)).resolves.toMatchObject({
      engine: 'baidu', results: [{ title: 'B', url: 'https://b.example', snippet: 's' }],
    });
  });

  it('falls back from DuckDuckGo and Baidu to Bing in auto mode', async () => {
    const fetchImpl = routed((url) => url.includes('duckduckgo')
      ? new Response('<html><div class="anomaly-modal">challenge</div></html>', { headers: { 'content-type': 'text/html' } })
      : url.includes('baidu')
        ? new Response('<html><div>wappass.baidu.com/static/captcha</div></html>', { headers: { 'content-type': 'text/html' } })
        : new Response('<rss><channel><item><title>B</title><link>https://b.example</link><description>s</description></item></channel></rss>', { headers: { 'content-type': 'application/rss+xml' } }));
    await expect(webSearch('test', { engine: 'auto' }, fetchImpl as typeof fetch)).resolves.toMatchObject({
      engine: 'bing', results: [{ title: 'B', url: 'https://b.example', snippet: 's' }],
    });
  });

  it('uses keyed Tavily and Serper APIs from the tool settings', async () => {
    const tavilyFetch = routed((url) => {
      expect(url).toBe('https://api.tavily.com/search');
      return json({ results: [{ title: 'Tavily', url: 'https://t.example', content: 'tavily snippet' }] });
    });
    await expect(webSearch('news', { engine: 'tavily', apiKey: 'tvly-key', limit: 3 }, tavilyFetch as typeof fetch)).resolves.toMatchObject({
      engine: 'tavily', results: [{ title: 'Tavily', url: 'https://t.example', snippet: 'tavily snippet' }],
    });
    const serperFetch = routed((url) => {
      expect(url).toBe('https://google.serper.dev/search');
      return json({ organic: [{ title: 'Serper', link: 'https://s.example', snippet: 'serper snippet' }] });
    });
    await expect(webSearch('news', { engine: 'serper', apiKey: 'serper-key' }, serperFetch as typeof fetch)).resolves.toMatchObject({
      engine: 'serper', results: [{ title: 'Serper', url: 'https://s.example', snippet: 'serper snippet' }],
    });
  });

  it('validates keyed engine settings and uses a configured SearXNG base URL', async () => {
    await expect(webSearch('test', { engine: 'brave' }, vi.fn() as unknown as typeof fetch)).rejects.toThrow('API key');
    await expect(webSearch('test', { engine: 'google', apiKey: 'key' }, vi.fn() as unknown as typeof fetch)).rejects.toThrow('Search Engine ID');
    await expect(webSearch('test', { engine: 'searxng' }, vi.fn() as unknown as typeof fetch)).rejects.toThrow('base URL');
    const searxFetch = routed((url) => {
      expect(url).toContain('https://searx.example/search?');
      return json({ results: [{ title: 'SearXNG', url: 'https://x.example', content: 'searx snippet' }] });
    });
    await expect(webSearch('test', { engine: 'searxng', baseUrl: 'https://searx.example' }, searxFetch as typeof fetch)).resolves.toMatchObject({ engine: 'searxng' });
    await expect(webSearch('x'.repeat(501), {}, vi.fn() as unknown as typeof fetch)).rejects.toThrow('500');
  });

  it('routes news intent to Google News RSS before the ad-heavy web engines', async () => {
    expect(isNewsQuery('今天的新闻')).toBe(true);
    expect(isNewsQuery('latest breaking headlines')).toBe(true);
    expect(isNewsQuery('vue tutorial')).toBe(false);
    const fetchImpl = routed((url) => {
      expect(url).toContain('https://news.google.com/rss/search?');
      expect(url).toContain('hl=zh-CN');
      return new Response('<rss><channel><item><title>今日要闻 - 新闻社</title><link>https://news.example/a</link><description>摘要</description></item></channel></rss>', { headers: { 'content-type': 'application/rss+xml' } });
    });
    await expect(webSearch('今日新闻', { engine: 'auto' }, fetchImpl as typeof fetch)).resolves.toMatchObject({
      engine: 'google_news', results: [{ title: '今日要闻 - 新闻社', url: 'https://news.example/a', snippet: '摘要' }],
    });
  });

  it('returns the first engine that responds instead of waiting for a stalled one', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('cloudflare-dns.com')) return dns();
      if (url.includes('duckduckgo')) return new Promise<Response>(() => undefined);
      if (url.includes('baidu')) return new Response('<html><div>wappass.baidu.com/static/captcha</div></html>', { headers: { 'content-type': 'text/html' } });
      return new Response('<rss><channel><item><title>Fast</title><link>https://fast.example</link><description>s</description></item></channel></rss>', { headers: { 'content-type': 'application/rss+xml' } });
    });
    const started = Date.now();
    await expect(webSearch('test', { engine: 'auto' }, fetchImpl as typeof fetch)).resolves.toMatchObject({
      engine: 'bing', results: [{ title: 'Fast', url: 'https://fast.example' }],
    });
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('aborts the whole auto search when every engine stalls', async () => {
    const fetchImpl = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    const started = Date.now();
    await expect(webSearch('test', { engine: 'auto', budgetMs: 150 }, fetchImpl as typeof fetch)).rejects.toThrow(/timed out/);
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});
