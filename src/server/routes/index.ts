import { Hono } from 'hono';
import type { RuntimeBindings } from '../../shared/types';
import {
  constantTimePasswordMatches,
  createSessionToken,
  getCookie,
  isSameOrigin,
  SESSION_COOKIE,
  sessionCookie,
  verifySessionToken,
} from '../auth';
import { ApiError, registerManagementRoutes } from './management';
import { registerLogRoutes } from './logs';
import { registerProviderModelRoutes } from './provider-models';
import { registerLogCleanupRoute } from './log-cleanup';
import { registerSetupRoutes } from './setup';
import { registerChatbotRuntimeRoutes } from './chatbot-runtime';
import { registerChatbotMemoryRoutes } from './chatbot-memories';
import { registerCapabilitySourceRoutes } from './capability-sources';
import { registerRuntimeSettingRoutes } from './runtime-settings';
import { registerPublicStatusRoutes } from './public-status';
import { registerScheduleRoutes, isInternalSchedulePath } from './schedules';
import { createRepository } from '../storage/repository';
import { decryptSecrets } from '../storage/secrets';
import { completeOpenAICompatible } from '../plugins/chatbot/provider';
import { createMiniMaxV2Task, pollMiniMaxV2Task } from '../plugins/chatbot/video-generation';
import { searchLyrics } from '../plugins/chatbot/lyrics';
import { webSearch } from '../plugins/chatbot/search';
import type { ChatMessage, JsonObject, ProviderRecord } from '../../shared/types';

const MANAGED_PATH = /(?:^|\/)(plugins|accounts|groups|providers|prices|skills|mcps|rules|tools|memories|policies|chatbot|logs|capability-sources|schedules|commands|extensions|settings)(?:\/|$)/;
const AUTH_PATH = /^\/(?:api\/)?auth(?:\/|$)/;
const QQ_WEBHOOK_PATH = /(?:^|\/)webhook\/qq\/?$/;
const LOG_CLEANUP_PATH = /(?:^|\/)internal\/logs\/purge\/?$/;

export function createApiRouter() {
  const api = new Hono<{ Bindings: RuntimeBindings }>();

  api.onError((error, context) => {
    if (error instanceof ApiError) return context.json({ error: error.code }, error.status);
    if (error instanceof SyntaxError) return context.json({ error: 'invalid_json' }, 400);
    return context.json({ error: 'internal_error' }, 500);
  });

  api.use('*', async (context, next) => {
    const method = context.req.method.toUpperCase();
    const path = context.req.path;
    const isCleanupEndpoint = LOG_CLEANUP_PATH.test(path);
    const isInternalSchedule = isInternalSchedulePath(path);
    const isAdminEndpoint = AUTH_PATH.test(path) || MANAGED_PATH.test(path) || isCleanupEndpoint || isInternalSchedule;
    const isQQWebhook = QQ_WEBHOOK_PATH.test(path);
    const authorization = context.req.header('Authorization');
    const cleanupToken = authorization?.startsWith('Bearer ') ? authorization.slice(7) : '';
    const cleanupBearerAuthorized = isCleanupEndpoint && Boolean(context.env.SYS_SECRET) &&
      await constantTimePasswordMatches(cleanupToken, context.env.SYS_SECRET ?? '');
    const internalScheduleAuthorized = isInternalSchedule && Boolean(context.env.SYS_SECRET) &&
      await constantTimePasswordMatches(cleanupToken, context.env.SYS_SECRET ?? '');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && isAdminEndpoint && !isQQWebhook && !isInternalSchedule &&
      !cleanupBearerAuthorized && !internalScheduleAuthorized && !isSameOrigin(context.req.raw)) {
      return context.json({ error: 'origin_check_failed' }, 403);
    }

    if (isInternalSchedule) {
      if (!internalScheduleAuthorized) return context.json({ error: 'unauthorized' }, 401);
    } else if ((!isCleanupEndpoint && MANAGED_PATH.test(path)) || (isCleanupEndpoint && !cleanupBearerAuthorized)) {
      const authenticated = await verifySessionToken(
        context.env,
        getCookie(context.req.raw, SESSION_COOKIE),
      );
      if (!authenticated) return context.json({ error: 'unauthorized' }, 401);
      const isBlob = context.env.PLATFORM === 'edgeone' && Boolean(context.env.EDGEONE_BLOB);
      context.header('X-Storage-Consistency', isBlob ? 'provider-defined' : 'eventual');
    }

    await next();
  });

  api.get('/health', (context) => context.json({ ok: true, service: 'nonebotmaker' }));

  // TEMP DIAGNOSTIC: 验证 MiniMax V2 创建任务接口的真实延迟；诊断完成后删除。
  api.get('/diag/video', async (context) => {
    const token = context.req.query('token') ?? '';
    if (!context.env.DIAG_TOKEN || token !== context.env.DIAG_TOKEN) return context.json({ error: 'unauthorized' }, 401);
    const repository = createRepository(context.env);
    const providers = await repository.list('providers') as unknown as ProviderRecord[];
    const provider = providers.find((entry) => entry.name === (context.req.query('provider') ?? 'MINIMAXH3'));
    if (!provider) return context.json({ error: 'provider_not_found' }, 404);
    const decrypted = await decryptSecrets(provider as unknown as JsonObject, context.env) as unknown as ProviderRecord;
    const model = context.req.query('model') ?? 'H3-768P';
    const started = Date.now();
    const taskId = context.req.query('taskId');
    if (taskId) {
      try {
        const result = await pollMiniMaxV2Task(decrypted, { taskId, model, protocol: 'minimax-v2' }, fetch);
        return context.json({ ok: true, ms: Date.now() - started, done: result.done, bytes: result.bytes?.byteLength, error: result.error });
      } catch (error) {
        return context.json({ ok: false, ms: Date.now() - started, error: error instanceof Error ? error.message : String(error) });
      }
    }
    try {
      const task = await createMiniMaxV2Task(decrypted, {
        model, prompt: 'A calm lake at sunrise, cinematic, no text.', duration: 6,
        resolution: '768P', protocol: 'minimax-v2', fallbackCostPerSecond: 0.4,
      }, fetch);
      return context.json({ ok: true, ms: Date.now() - started, task });
    } catch (error) {
      return context.json({ ok: false, ms: Date.now() - started, error: error instanceof Error ? error.message : String(error) });
    }
  });

  api.get('/diag/netease', async (context) => {
    const token = context.req.query('token') ?? '';
    if (!context.env.DIAG_TOKEN || token !== context.env.DIAG_TOKEN) return context.json({ error: 'unauthorized' }, 401);
    const q = encodeURIComponent(context.req.query('q') || '我曾经爱过你');
    const endpoints = [
      `https://music.163.com/api/search/get/web?s=${q}&type=1&limit=5`,
      `https://music.163.com/api/cloudsearch/pc?s=${q}&type=1&limit=5`,
      `https://music.163.com/api/search/get?s=${q}&type=1&limit=5`,
    ];
    const results: Array<Record<string, unknown>> = [];
    const headers = { 'user-agent': 'Mozilla/5.0', referer: 'https://music.163.com/' };
    for (const endpoint of endpoints) {
      const started = Date.now();
      try {
        const response = await fetch(endpoint, { headers, signal: AbortSignal.timeout(8_000) });
        results.push({ endpoint, status: response.status, type: response.headers.get('content-type'), ms: Date.now() - started, body: (await response.text()).slice(0, 300) });
      } catch (error) {
        results.push({ endpoint, ms: Date.now() - started, error: error instanceof Error ? error.message : String(error) });
      }
    }
    return context.json({ results });
  });

  // TEMP DIAGNOSTIC: 验证线上网络能否拿到新闻与歌词；诊断完成后删除。
  api.get('/diag/search', async (context) => {
    const token = context.req.query('token') ?? '';
    if (!context.env.DIAG_TOKEN || token !== context.env.DIAG_TOKEN) return context.json({ error: 'unauthorized' }, 401);
    const started = Date.now();
    try {
      const result = await webSearch(context.req.query('q') || '今日新闻', { engine: 'auto', limit: 6 }, fetch);
      return context.json({ ok: true, ms: Date.now() - started, engine: result.engine, results: result.results.map((item) => item.title) });
    } catch (error) {
      return context.json({ ok: false, ms: Date.now() - started, error: error instanceof Error ? error.message : String(error) });
    }
  });

  api.get('/diag/lyrics', async (context) => {
    const token = context.req.query('token') ?? '';
    if (!context.env.DIAG_TOKEN || token !== context.env.DIAG_TOKEN) return context.json({ error: 'unauthorized' }, 401);
    const started = Date.now();
    try {
      const matches = await searchLyrics(context.req.query('title') || '', context.req.query('artist') || '', fetch);
      return context.json({ ok: true, ms: Date.now() - started, matches: matches.map((item) => ({ title: item.title, artist: item.artist, synced: Boolean(item.syncedLyrics), plain: (item.plainLyrics ?? '').length, translation: (item.translation ?? '').length })) });
    } catch (error) {
      return context.json({ ok: false, ms: Date.now() - started, error: error instanceof Error ? error.message : String(error) });
    }
  });

  // TEMP DIAGNOSTIC: 对比中转在“带工具结果的第二轮”上的真实延迟；诊断完成后删除。
  api.get('/diag/chat', async (context) => {
    const token = context.req.query('token') ?? '';
    if (!context.env.DIAG_TOKEN || token !== context.env.DIAG_TOKEN) return context.json({ error: 'unauthorized' }, 401);
    const repository = createRepository(context.env);
    const providers = await repository.list('providers') as unknown as ProviderRecord[];
    const provider = providers.find((entry) => entry.name === (context.req.query('provider') ?? 'GPTS-PLUS'));
    if (!provider) return context.json({ error: 'provider_not_found' }, 404);
    const decrypted = await decryptSecrets(provider as unknown as JsonObject, context.env) as unknown as ProviderRecord;
    const model = context.req.query('model') ?? 'gpt-6-astra';
    const messages: ChatMessage[] = [
      { role: 'system', content: '你是一个新闻编辑，只输出简短要点。' },
      { role: 'user', content: '汇总今天的新闻，输出 5 条要点。' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'call_diag', type: 'function', function: { name: 'WebSearch', arguments: '{"query":"今日新闻"}' } }] },
      { role: 'tool', tool_call_id: 'call_diag', content: JSON.stringify({ results: Array.from({ length: 6 }, (_, index) => ({
        title: `今日新闻 ${index}`, url: `https://news.example/${index}`, snippet: '这是一条用于延迟测试的新闻摘要。'.repeat(6),
      })) }) },
    ];
    const started = Date.now();
    try {
      const result = await completeOpenAICompatible(decrypted, {
        model, messages, stream: true, maxTokens: 800, reasoningEffort: 'medium',
      }, fetch, 90_000);
      return context.json({ ok: true, ms: Date.now() - started, length: result.content.length, toolCalls: result.toolCalls.length, content: result.content.slice(0, 200) });
    } catch (error) {
      return context.json({ ok: false, ms: Date.now() - started, error: error instanceof Error ? error.message : String(error) });
    }
  });

  api.post('/auth/login', async (context) => {
    if (!context.env.SYS_PASSWD) return context.json({ error: 'login_unavailable' }, 503);
    let body: unknown;
    try {
      body = await context.req.json();
    } catch {
      return context.json({ error: 'invalid_json' }, 400);
    }
    if (typeof body !== 'object' || body === null || typeof (body as Record<string, unknown>).password !== 'string') {
      return context.json({ error: 'invalid_password' }, 400);
    }
    if (!(await constantTimePasswordMatches((body as { password: string }).password, context.env.SYS_PASSWD))) {
      return context.json({ error: 'unauthorized' }, 401);
    }
    try {
      const token = await createSessionToken(context.env);
      context.header('Set-Cookie', sessionCookie(token));
      return context.json({ data: { authenticated: true } });
    } catch {
      return context.json({ error: 'login_unavailable' }, 503);
    }
  });

  api.post('/auth/logout', (context) => {
    context.header('Set-Cookie', sessionCookie('', 0));
    return context.json({ data: { authenticated: false } });
  });

  api.get('/auth/me', async (context) => {
    const authenticated = await verifySessionToken(context.env, getCookie(context.req.raw, SESSION_COOKIE));
    if (!authenticated) return context.json({ error: 'unauthorized' }, 401);
    return context.json({ data: { authenticated: true } });
  });

  registerSetupRoutes(api);
  registerLogRoutes(api);
  registerLogCleanupRoute(api);
  registerProviderModelRoutes(api);
  registerChatbotRuntimeRoutes(api);
  registerChatbotMemoryRoutes(api);
  registerCapabilitySourceRoutes(api);
  registerRuntimeSettingRoutes(api);
  registerPublicStatusRoutes(api);
  registerScheduleRoutes(api);
  registerManagementRoutes(api);
  return api;
}
