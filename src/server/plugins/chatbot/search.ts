import { boundedText, safeFetch } from './network';

export type WebSearchEngine = 'auto' | 'duckduckgo' | 'baidu' | 'bing' | 'bing_news' | 'news_feed' | 'brave' | 'tavily' | 'serper' | 'google' | 'google_news' | 'searxng';

export const SEARCH_ENGINES: WebSearchEngine[] = ['auto', 'duckduckgo', 'baidu', 'bing', 'bing_news', 'news_feed', 'brave', 'tavily', 'serper', 'google', 'google_news', 'searxng'];
export const KEYED_SEARCH_ENGINES: WebSearchEngine[] = ['brave', 'tavily', 'serper', 'google', 'bing'];

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface WebSearchResponse {
  engine: string;
  query: string;
  results: WebSearchResult[];
}

export const MAX_SEARCH_RESULTS = 10;
const BROWSER_HEADERS: Record<string, string> = {
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
};

export function normalizeSearchEngine(value: unknown): WebSearchEngine {
  return typeof value === 'string' && (SEARCH_ENGINES as string[]).includes(value) ? value as WebSearchEngine : 'auto';
}

function clampLimit(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) return 5;
  // 聊天场景下更多结果只会放大上下文和模型延迟，统一收敛到 6 条。
  return Math.min(6, Math.max(1, Math.trunc(parsed)));
}

function decodeEntities(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]*>/g, '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => safeCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, decimal: string) => safeCodePoint(parseInt(decimal, 10)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function safeCodePoint(value: number): string {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0x10ffff || value >= 0xd800 && value <= 0xdfff) return '';
  try { return String.fromCodePoint(value); } catch { return ''; }
}

function trimText(value: string, limit: number): string {
  const text = decodeEntities(value);
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function dedupe(results: WebSearchResult[], limit: number): WebSearchResult[] {
  const seen = new Set<string>();
  const unique: WebSearchResult[] = [];
  for (const result of results) {
    if (!result.url || seen.has(result.url)) continue;
    seen.add(result.url);
    unique.push(result);
    if (unique.length >= limit) break;
  }
  return unique;
}

/** duckduckgo-search 的 html 后端：GET + result__a/result__snippet 解析。 */
export function parseDuckDuckGoHtml(html: string, limit: number): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  const blocks = html.split(/<div class="result results_links/).slice(1);
  for (const block of blocks) {
    const anchor = /<a\b[^>]*class="result__a"[^>]*>([\s\S]*?)<\/a>/.exec(block);
    if (!anchor) continue;
    const href = /\bhref="([^"]*)"/.exec(anchor[0])?.[1] ?? '';
    const url = decodeDuckDuckGoUrl(href);
    if (!url) continue;
    const snippet = /<a\b[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>/.exec(block)?.[1] ?? '';
    results.push({ title: trimText(anchor[1], 300), url, snippet: trimText(snippet, 500) });
  }
  return dedupe(results, limit);
}

/** duckduckgo-search 的 lite 后端，作为 html 后端的兜底。 */
export function parseDuckDuckGoLite(html: string, limit: number): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  const links = [...html.matchAll(/<a\b[^>]*class=['"]result-link['"][^>]*>([\s\S]*?)<\/a>/g)];
  for (let index = 0; index < links.length; index += 1) {
    const link = links[index];
    const href = /\bhref=['"]([^'"]*)['"]/.exec(link[0])?.[1] ?? '';
    const url = decodeDuckDuckGoUrl(href);
    if (!url) continue;
    const rest = html.slice(link.index! + link[0].length);
    const snippet = /<td\b[^>]*class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/.exec(rest)?.[1] ?? '';
    results.push({ title: trimText(link[1], 300), url, snippet: trimText(snippet, 500) });
  }
  return dedupe(results, limit);
}

function decodeDuckDuckGoUrl(href: string): string {
  const value = href.startsWith('//') ? `https:${href}` : href;
  try {
    const url = new URL(value, 'https://duckduckgo.com');
    const target = url.searchParams.get('uddg');
    if (target && /^https?:\/\//i.test(target)) return target;
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : '';
  } catch { return ''; }
}

export function parseBingRss(xml: string, limit: number): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  for (const match of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const block = match[1];
    const title = /<title>([\s\S]*?)<\/title>/.exec(block)?.[1] ?? '';
    const link = /<link>([\s\S]*?)<\/link>/.exec(block)?.[1] ?? '';
    const description = /<description>([\s\S]*?)<\/description>/.exec(block)?.[1] ?? '';
    const url = decodeEntities(link);
    if (!/^https?:\/\//i.test(url)) continue;
    results.push({ title: trimText(title, 300), url, snippet: trimText(description, 500) });
  }
  return dedupe(results, limit);
}

function extractJsonArrays(text: string, key: string): unknown[] {
  const marker = `"${key}":[`;
  const values: unknown[] = [];
  let cursor = 0;
  for (;;) {
    const index = text.indexOf(marker, cursor);
    if (index < 0) return values;
    const start = index + marker.length - 1;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;
    for (let position = start; position < text.length; position += 1) {
      const code = text.charCodeAt(position);
      if (inString) {
        if (escaped) escaped = false;
        else if (code === 92) escaped = true;
        else if (code === 34) inString = false;
        continue;
      }
      if (code === 34) inString = true;
      else if (code === 91) depth += 1;
      else if (code === 93 && --depth === 0) { end = position + 1; break; }
    }
    if (end < 0) return values;
    try {
      const parsed: unknown = JSON.parse(text.slice(start, end));
      if (Array.isArray(parsed)) values.push(...parsed);
    } catch { /* skip malformed embedded state */ }
    cursor = end;
  }
}

/** 百度移动版把结果内嵌在 SSR JSON 中；Cloudflare 出口访问 www.baidu.com 会被验证码拦截。 */
export function parseBaiduMobile(html: string, limit: number): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  for (const item of extractJsonArrays(html, 'citationList')) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const link = record.linkInfo && typeof record.linkInfo === 'object' ? record.linkInfo as Record<string, unknown> : {};
    const url = typeof record.url === 'string' && /^https?:\/\//i.test(record.url) ? record.url
      : typeof link.href === 'string' && /^https?:\/\/m\.baidu\.com\//i.test(link.href) ? link.href : '';
    if (!url) continue;
    const abstract = typeof record.abstract === 'string' ? record.abstract : typeof record.content === 'string' ? record.content : '';
    results.push({
      title: trimText(typeof record.title === 'string' ? record.title : url, 300),
      url,
      snippet: trimText(abstract, 500),
    });
    if (results.length >= limit * 2) break;
  }
  return dedupe(results, limit);
}

async function baidu(query: string, limit: number, fetchImpl: typeof fetch): Promise<WebSearchResult[]> {
  const response = await safeFetch(`https://m.baidu.com/s?word=${encodeURIComponent(query)}`, {
    headers: { ...BROWSER_HEADERS, 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' },
  }, fetchImpl);
  const html = await boundedText(response, 4 * 1024 * 1024);
  const results = parseBaiduMobile(html, limit);
  if (!results.length) throw new Error(/wappass\.baidu\.com\/static\/captcha/.test(html) ? 'Baidu returned a verification page.' : 'Baidu returned no parsable results.');
  return results;
}

async function duckDuckGo(query: string, limit: number, fetchImpl: typeof fetch): Promise<WebSearchResult[]> {
  const region = /[\u3400-\u9fff]/.test(query) ? 'cn-zh' : 'us-en';
  const endpoint = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}&kl=${region}`;
  const response = await safeFetch(endpoint, { headers: BROWSER_HEADERS }, fetchImpl);
  const html = await boundedText(response, 1024 * 1024);
  const results = parseDuckDuckGoHtml(html, limit);
  if (results.length) return results;
  if (/anomaly-modal|challenge-form/i.test(html)) throw new Error('DuckDuckGo returned an anti-bot challenge.');
  const lite = await safeFetch(`https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}&kl=${region}`, { headers: BROWSER_HEADERS }, fetchImpl);
  return parseDuckDuckGoLite(await boundedText(lite, 1024 * 1024), limit);
}

async function bing(query: string, limit: number, fetchImpl: typeof fetch): Promise<WebSearchResult[]> {
  // Bing RSS 在查询为中文但未指定市场时会返回无关的缓存结果，必须带上匹配的 mkt。
  const market = /[\u3400-\u9fff]/.test(query) ? 'zh-CN' : 'en-US';
  const endpoint = `https://www.bing.com/search?q=${encodeURIComponent(query)}&format=rss&count=${limit}&mkt=${market}`;
  const response = await safeFetch(endpoint, { headers: { ...BROWSER_HEADERS, accept: 'application/rss+xml,application/xml;q=0.9,*/*;q=0.8' } }, fetchImpl);
  return parseBingRss(await boundedText(response, 1024 * 1024), limit);
}

/** Google News RSS 对“今日新闻”这类实时查询明显优于网页搜索，且不需要 API Key。 */
async function googleNews(query: string, limit: number, fetchImpl: typeof fetch): Promise<WebSearchResult[]> {
  const chinese = /[\u3400-\u9fff]/.test(query);
  // Google 会对单个 Cloudflare 出口偶发 503；换地区重试一次通常即可恢复。
  const locales: Array<[string, string, string]> = chinese
    ? [['zh-CN', 'CN', 'CN:zh-Hans'], ['en-US', 'US', 'US:en']]
    : [['en-US', 'US', 'US:en'], ['zh-CN', 'CN', 'CN:zh-Hans']];
  let lastError: unknown;
  for (const [hl, gl, ceid] of locales) {
    const endpoint = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=${hl}&gl=${gl}&ceid=${ceid}`;
    try {
      const response = await safeFetch(endpoint, {
        headers: {
          ...BROWSER_HEADERS,
          accept: 'application/rss+xml,application/xml;q=0.9,*/*;q=0.8',
          'accept-language': `${hl},en;q=0.8`,
        },
      }, fetchImpl, 3_500);
      const results = parseBingRss(await boundedText(response, 2 * 1024 * 1024), limit);
      if (results.length) return results;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw lastError instanceof Error ? lastError : new Error('Google News returned no results.');
}

/** Bing News 的 RSS 出口稳定，且不像网页搜索那样混入门户首页；作为 Google News 的兜底。 */
async function bingNews(query: string, limit: number, fetchImpl: typeof fetch): Promise<WebSearchResult[]> {
  const market = /[\u3400-\u9fff]/.test(query) ? 'zh-CN' : 'en-US';
  const endpoint = `https://www.bing.com/news/search?q=${encodeURIComponent(query)}&format=rss&mkt=${market}`;
  const response = await safeFetch(endpoint, { headers: { ...BROWSER_HEADERS, accept: 'application/rss+xml,application/xml;q=0.9,*/*;q=0.8' } }, fetchImpl);
  return parseBingRss(await boundedText(response, 1024 * 1024), limit);
}

/** 国内新闻站 RSS：Google News 被 Cloudflare 出口偶发 503 时，至少还能拿到当天头条。 */
const NEWS_FEEDS = [
  'https://www.chinanews.com.cn/rss/scroll-news.xml',
  'https://www.chinanews.com.cn/rss/china.xml',
  'https://www.chinanews.com.cn/rss/world.xml',
];
// 只保留科技、社会、经济、文化类条目，避免通用新闻源把政治/选举类标题带进群聊。
const POLITICAL_NEWS = /国台办|九合一|选举|习近平|中共中央|全国人大|政协|外交部|国防部|台独|港独|疆独|藏独|六四|法轮|达赖|蔡英文|赖清德|普京|特朗普|白宫|克里姆林宫/i;

async function newsFeed(_query: string, limit: number, fetchImpl: typeof fetch): Promise<WebSearchResult[]> {
  const results: WebSearchResult[] = [];
  for (const feed of NEWS_FEEDS) {
    try {
      const response = await safeFetch(feed, { headers: { ...BROWSER_HEADERS, accept: 'application/rss+xml,application/xml;q=0.9,*/*;q=0.8' } }, fetchImpl, 4_000);
      results.push(...parseBingRss(await boundedText(response, 1024 * 1024), limit).filter((item) => !POLITICAL_NEWS.test(item.title)));
    } catch { /* try the next feed */ }
    if (results.length >= limit) break;
  }
  if (!results.length) throw new Error('News feeds returned no results.');
  return dedupe(results, limit);
}

/** News intent is common in chat; route it to a news index instead of ad-heavy web search. */
export function isNewsQuery(query: string): boolean {
  return /新闻|要闻|快讯|头条|最新消息|最新进展|今天发生了什么|今日发生|news|headlines?|breaking/i.test(query);
}

async function brave(query: string, limit: number, apiKey: string, fetchImpl: typeof fetch): Promise<WebSearchResult[]> {
  const response = await safeFetch(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${limit}`, {
    headers: { accept: 'application/json', 'X-Subscription-Token': apiKey },
  }, fetchImpl);
  const payload = JSON.parse(await boundedText(response, 512 * 1024)) as { web?: { results?: Array<{ title?: unknown; url?: unknown; description?: unknown }> } };
  return dedupe((payload.web?.results ?? []).flatMap((item) => typeof item.url === 'string'
    ? [{ title: trimText(String(item.title ?? ''), 300), url: item.url, snippet: trimText(String(item.description ?? ''), 500) }]
    : []), limit);
}

async function tavily(query: string, limit: number, apiKey: string, baseUrl: string | undefined, fetchImpl: typeof fetch): Promise<WebSearchResult[]> {
  const response = await safeFetch(baseUrl || 'https://api.tavily.com/search', {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ api_key: apiKey, query, max_results: limit, search_depth: 'basic' }),
  }, fetchImpl);
  const payload = JSON.parse(await boundedText(response, 512 * 1024)) as { results?: Array<{ title?: unknown; url?: unknown; content?: unknown }> };
  return dedupe((payload.results ?? []).flatMap((item) => typeof item.url === 'string'
    ? [{ title: trimText(String(item.title ?? ''), 300), url: item.url, snippet: trimText(String(item.content ?? ''), 500) }]
    : []), limit);
}

async function serper(query: string, limit: number, apiKey: string, baseUrl: string | undefined, fetchImpl: typeof fetch): Promise<WebSearchResult[]> {
  const response = await safeFetch(baseUrl || 'https://google.serper.dev/search', {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json', 'X-API-KEY': apiKey },
    body: JSON.stringify({ q: query, num: limit }),
  }, fetchImpl);
  const payload = JSON.parse(await boundedText(response, 512 * 1024)) as { organic?: Array<{ title?: unknown; link?: unknown; snippet?: unknown }> };
  return dedupe((payload.organic ?? []).flatMap((item) => typeof item.link === 'string'
    ? [{ title: trimText(String(item.title ?? ''), 300), url: item.link, snippet: trimText(String(item.snippet ?? ''), 500) }]
    : []), limit);
}

async function google(query: string, limit: number, apiKey: string, cx: string, fetchImpl: typeof fetch): Promise<WebSearchResult[]> {
  if (!cx.trim()) throw new Error('Google Search requires a Search Engine ID (cx) in the WebSearch tool settings.');
  const endpoint = `https://www.googleapis.com/customsearch/v1?key=${encodeURIComponent(apiKey)}&cx=${encodeURIComponent(cx.trim())}&q=${encodeURIComponent(query)}&num=${limit}`;
  const response = await safeFetch(endpoint, { headers: { accept: 'application/json' } }, fetchImpl);
  const payload = JSON.parse(await boundedText(response, 512 * 1024)) as { items?: Array<{ title?: unknown; link?: unknown; snippet?: unknown }> };
  return dedupe((payload.items ?? []).flatMap((item) => typeof item.link === 'string'
    ? [{ title: trimText(String(item.title ?? ''), 300), url: item.link, snippet: trimText(String(item.snippet ?? ''), 500) }]
    : []), limit);
}

async function bingApi(query: string, limit: number, apiKey: string, fetchImpl: typeof fetch): Promise<WebSearchResult[]> {
  const market = /[\u3400-\u9fff]/.test(query) ? 'zh-CN' : 'en-US';
  const endpoint = `https://api.bing.microsoft.com/v7.0/search?q=${encodeURIComponent(query)}&count=${limit}&mkt=${market}`;
  const response = await safeFetch(endpoint, { headers: { accept: 'application/json', 'Ocp-Apim-Subscription-Key': apiKey } }, fetchImpl);
  const payload = JSON.parse(await boundedText(response, 512 * 1024)) as { webPages?: { value?: Array<{ name?: unknown; url?: unknown; snippet?: unknown }> } };
  return dedupe((payload.webPages?.value ?? []).flatMap((item) => typeof item.url === 'string'
    ? [{ title: trimText(String(item.name ?? ''), 300), url: item.url, snippet: trimText(String(item.snippet ?? ''), 500) }]
    : []), limit);
}

async function searxng(query: string, limit: number, baseUrl: string | undefined, apiKey: string, fetchImpl: typeof fetch): Promise<WebSearchResult[]> {
  if (!baseUrl?.trim()) throw new Error('SearXNG requires a base URL in the WebSearch tool settings.');
  const endpoint = `${baseUrl.trim().replace(/\/+$/, '')}/search?q=${encodeURIComponent(query)}&format=json&limit=${limit}`;
  const response = await safeFetch(endpoint, { headers: { accept: 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) } }, fetchImpl);
  const payload = JSON.parse(await boundedText(response, 512 * 1024)) as { results?: Array<{ title?: unknown; url?: unknown; content?: unknown }> };
  return dedupe((payload.results ?? []).flatMap((item) => typeof item.url === 'string'
    ? [{ title: trimText(String(item.title ?? ''), 300), url: item.url, snippet: trimText(String(item.content ?? ''), 500) }]
    : []), limit);
}

export interface WebSearchOptions {
  engine?: unknown;
  limit?: unknown;
  /** Preferred key name for tool-level configuration. */
  apiKey?: unknown;
  /** Backward-compatible key used by older plugin settings. */
  braveApiKey?: unknown;
  baseUrl?: unknown;
  cx?: unknown;
  /** 自动模式的总预算；仅用于测试和特殊部署，默认 9 秒。 */
  budgetMs?: unknown;
}

/** 消息处理有整体时限：搜索必须在预算内返回，否则整轮会被运行时静默终止。 */
const AUTO_SEARCH_BUDGET_MS = 9_000;
const ENGINE_TIMEOUT_MS = 8_000;

/**
 * 把整批搜索的截止信号注入到引擎的 fetch 调用里；safeFetch 会与自身超时取先到者。
 * 这样自动模式并发尝试时，落败引擎的请求会被尽快取消，不占用消息处理预算。
 */
function deadlineFetch(fetchImpl: typeof fetch, signal: AbortSignal): typeof fetch {
  return ((input: RequestInfo | URL, init: RequestInit = {}) => fetchImpl(input, {
    ...init,
    signal: init.signal ? AbortSignal.any([init.signal, signal]) : signal,
  })) as typeof fetch;
}

function runEngine(
  engine: WebSearchEngine,
  query: string,
  limit: number,
  apiKey: string,
  baseUrl: string,
  cx: string,
  fetchImpl: typeof fetch,
): Promise<WebSearchResult[]> {
  return engine === 'duckduckgo' ? duckDuckGo(query, limit, fetchImpl)
    : engine === 'baidu' ? baidu(query, limit, fetchImpl)
      : engine === 'bing' ? apiKey ? bingApi(query, limit, apiKey, fetchImpl) : bing(query, limit, fetchImpl)
        : engine === 'brave' ? brave(query, limit, apiKey, fetchImpl)
          : engine === 'tavily' ? tavily(query, limit, apiKey, baseUrl || undefined, fetchImpl)
            : engine === 'serper' ? serper(query, limit, apiKey, baseUrl || undefined, fetchImpl)
              : engine === 'google' ? google(query, limit, apiKey, cx, fetchImpl)
                : engine === 'google_news' ? googleNews(query, limit, fetchImpl)
                  : engine === 'bing_news' ? bingNews(query, limit, fetchImpl)
                    : engine === 'news_feed' ? newsFeed(query, limit, fetchImpl)
                      : searxng(query, limit, baseUrl || undefined, apiKey, fetchImpl);
}

/** 并发尝试引擎；新闻查询先给新闻源一个优先窗口，避免被较快的通用网页搜索抢占。 */
async function autoSearch(
  order: WebSearchEngine[],
  query: string,
  limit: number,
  apiKey: string,
  baseUrl: string,
  cx: string,
  fetchImpl: typeof fetch,
  budgetMs = AUTO_SEARCH_BUDGET_MS,
  priorityCount = 0,
): Promise<WebSearchResponse> {
  const controller = new AbortController();
  const failures: string[] = [];
  let remaining = order.length;
  const priority = Math.max(0, Math.min(priorityCount, order.length));
  const response = await new Promise<WebSearchResponse | null>((resolve) => {
    let settled = false;
    let restStarted = false;
    let pendingPriority = priority;
    let waveTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = (value: WebSearchResponse | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (waveTimer !== undefined) clearTimeout(waveTimer);
      controller.abort();
      resolve(value);
    };
    const timer = setTimeout(() => {
      failures.push('auto: timed out');
      finish(null);
    }, budgetMs);
    const startRest = (): void => {
      if (restStarted) return;
      restStarted = true;
      if (waveTimer !== undefined) clearTimeout(waveTimer);
      for (const engine of order.slice(priority)) launch(engine);
    };
    const launch = (engine: WebSearchEngine): void => {
      runEngine(engine, query, limit, apiKey, baseUrl, cx, deadlineFetch(fetchImpl, controller.signal))
        .then((results) => {
          if (results.length) finish({ engine, query, results });
          else failures.push(`${engine}: no results`);
        })
        .catch((error) => {
          failures.push(`${engine}: ${error instanceof Error ? error.message : 'request failed'}`);
        })
        .finally(() => {
          remaining -= 1;
          if (pendingPriority > 0) {
            pendingPriority -= 1;
            if (pendingPriority === 0) startRest();
          }
          if (remaining === 0) finish(null);
        });
    };
    for (const engine of order.slice(0, priority)) launch(engine);
    if (priority === 0) startRest();
    else waveTimer = setTimeout(startRest, 3_500);
  });
  if (response) return response;
  throw new Error(`Web search failed (${failures.join('; ')}).`);
}

export async function webSearch(
  query: string,
  options: WebSearchOptions = {},
  fetchImpl: typeof fetch = fetch,
): Promise<WebSearchResponse> {
  const text = query.normalize('NFKC').trim();
  if (!text || text.length > 500) throw new Error('Search query must be between 1 and 500 characters.');
  const limit = clampLimit(options.limit);
  const selected = normalizeSearchEngine(options.engine);
  const apiKey = (typeof options.apiKey === 'string' ? options.apiKey : typeof options.braveApiKey === 'string' ? options.braveApiKey : '').trim();
  const baseUrl = typeof options.baseUrl === 'string' ? options.baseUrl.trim() : '';
  const cx = typeof options.cx === 'string' ? options.cx.trim() : '';
  const requiresKey: WebSearchEngine[] = ['brave', 'tavily', 'serper', 'google'];
  if (selected !== 'auto' && requiresKey.includes(selected) && !apiKey) {
    throw new Error(`${selected} search requires an API key in the WebSearch tool settings.`);
  }
  if (selected === 'google' && !cx) throw new Error('Google Search requires a Search Engine ID (cx) in the WebSearch tool settings.');
  if (selected === 'searxng' && !baseUrl) throw new Error('SearXNG requires a base URL in the WebSearch tool settings.');

  if (selected === 'auto') {
    const news = isNewsQuery(text);
    const order: WebSearchEngine[] = news
      ? ['google_news', 'news_feed', 'duckduckgo', 'baidu']
      : ['duckduckgo', 'baidu', 'bing'];
    const budgetMs = typeof options.budgetMs === 'number' && Number.isFinite(options.budgetMs) && options.budgetMs >= 100 && options.budgetMs <= 60_000
      ? Math.trunc(options.budgetMs) : AUTO_SEARCH_BUDGET_MS;
    return autoSearch(order, text, limit, apiKey, baseUrl, cx, fetchImpl, budgetMs, news ? 1 : 0);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ENGINE_TIMEOUT_MS + 2_000);
  try {
    const results = await runEngine(selected, text, limit, apiKey, baseUrl, cx, deadlineFetch(fetchImpl, controller.signal));
    if (!results.length) throw new Error(`${selected} search returned no results.`);
    return { engine: selected, query: text, results };
  } catch (error) {
    if (error instanceof Error && /abort/i.test(error.message)) throw new Error(`${selected} search timed out.`);
    throw error;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
