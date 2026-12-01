import { Hono } from 'hono';
import type { RuntimeBindings } from '../../../shared/types';
import { QQ_GATEWAY_OBJECT_NAME, type QQAccountContext, type QQGroupMessage } from './types';
import { normalizeQQGroupMessage } from './message';
import { signWebhookChallenge, verifyWebhookSignature } from './signature';
import { resolveApiMethod, resolveMessageTransport } from '../../runtime-settings';
import { createChatJob, getChatJob } from '../../chat-jobs';

const MAX_WEBHOOK_BODY_BYTES = 1_048_576;
const MAX_JOB_PAYLOAD_CHARS = 400_000;
const ACK = { op: 12 } as const;

export interface QQWebhookDependencies {
  resolveAccount(appId: string, bindings: RuntimeBindings): Promise<QQAccountContext | null>;
  handleMessage(account: QQAccountContext, message: QQGroupMessage, bindings: RuntimeBindings): Promise<void>;
  now?: () => number;
}

interface DurableEnqueueResult { queued: boolean; capHit: boolean; error: string }
type FallbackResult = { ok: true; mode: 'queue' | 'cron'; duplicate?: boolean; error?: string } | { ok: false; error: string };

async function enqueueDurableObject(account: QQAccountContext, message: QQGroupMessage, bindings: RuntimeBindings): Promise<DurableEnqueueResult> {
  const namespace = bindings.QQ_GATEWAY_SESSIONS as {
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(request: Request): Promise<Response> };
  } | undefined;
  if (!namespace) return { queued: false, capHit: false, error: 'queue_binding_missing' };
  try {
    const response = await namespace.get(namespace.idFromName(QQ_GATEWAY_OBJECT_NAME)).fetch(new Request('https://qq-gateway.internal/enqueue', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ accountId: account.account.id, message }),
      signal: AbortSignal.timeout(5_000),
    }));
    if (response.ok) return { queued: true, capHit: false, error: '' };
    const body = await response.text().catch(() => '');
    return { queued: false, capHit: /spending cap/i.test(body), error: `http_${response.status}${body ? `:${body.slice(0, 160)}` : ''}` };
  } catch (error) {
    const messageText = error instanceof Error ? error.message : 'queue_unreachable';
    return { queued: false, capHit: /spending cap/i.test(messageText), error: messageText };
  }
}

/**
 * 消息先落 D1 chat_jobs，再投 Queue。
 * 这样 Queue 绑定缺失或投递失败时 Cron 仍能捡起任务，QQ 也不会因重投产生重复回复。
 */
async function enqueueD1Fallback(
  account: QQAccountContext,
  message: QQGroupMessage,
  bindings: RuntimeBindings,
  useQueue: boolean,
): Promise<FallbackResult> {
  const db = bindings.DB;
  if (!db) return { ok: false, error: 'd1_unavailable' };
  const jobId = `turn:${account.account.id}:${message.eventId ?? message.id}`;
  const payload = JSON.stringify({ message });
  if (payload.length > MAX_JOB_PAYLOAD_CHARS) return { ok: false, error: 'payload_too_large' };
  const at = Date.now();
  try {
    const created = await createChatJob(db, {
      id: jobId, kind: 'turn', accountId: account.account.id, groupId: message.groupId, dueAt: at, payload,
    }, at);
    if (!created) {
      const existing = await getChatJob(db, jobId);
      if (existing?.status === 'done' || existing?.status === 'cancelled') return { ok: true, mode: 'cron', duplicate: true };
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'job_store_unavailable' };
  }
  const queue = useQueue ? bindings.MESSAGE_QUEUE : undefined;
  if (!queue?.send) return { ok: true, mode: 'cron' };
  try {
    await queue.send({ kind: 'turn', jobId }, { delaySeconds: 0 });
    return { ok: true, mode: 'queue' };
  } catch (error) {
    return { ok: true, mode: 'cron', error: error instanceof Error ? error.message : 'queue_send_failed' };
  }
}

export function createQQWebhookRouter(dependencies: QQWebhookDependencies) {
  const router = new Hono<{ Bindings: RuntimeBindings }>();
  const now = dependencies.now ?? Date.now;
  const recent = new Map<string, { at: number; processing: Promise<void> }>();
  let lastHitAt = 0;

  /** 命中记录：正常请求每 5 秒最多一条，拒绝原因不受节流限制。 */
  async function trace(bindings: RuntimeBindings, details: Record<string, unknown>, force = false): Promise<void> {
    if (!force && now() - lastHitAt < 5_000) return;
    lastHitAt = now();
    await recordWebhookEvent(bindings, details);
  }

  /** 浏览器可直接打开的自检入口：只证明域名→Worker 这段链路通，不参与 QQ 业务。 */
  router.get('/webhook/qq', async (context) => {
    const bindings = context.env ?? {};
    await trace(bindings, {
      event: 'probe',
      method: bindings.API_METHOD ?? 'webhook',
      ua: (context.req.header('user-agent') ?? '').slice(0, 60),
      colo: (context.req.raw as { cf?: { colo?: string } }).cf?.colo ?? '',
    }, true);
    return context.json({ ok: true, endpoint: 'qq-webhook', method: bindings.API_METHOD ?? 'webhook' });
  });

  router.post('/webhook/qq', async (context) => {
    const bindings = context.env ?? {};
    const method = await resolveApiMethod(bindings);
    const appId = context.req.header('X-Bot-Appid') ?? '';
    const traceBase = {
      appId: appId || '(none)',
      ct: (context.req.header('content-type') ?? '').slice(0, 40),
      sig: Boolean(context.req.header('X-Signature-Ed25519')),
      ts: context.req.header('X-Signature-Timestamp') ?? '',
      ua: (context.req.header('user-agent') ?? '').slice(0, 60),
      colo: (context.req.raw as { cf?: { colo?: string } }).cf?.colo ?? '',
    };
    if (method !== 'webhook') {
      await trace(bindings, { event: 'reject', reason: `method:${method}`, ...traceBase }, true);
      const unsupportedPlatform = method === 'websocket' && bindings.PLATFORM !== 'cloudflare';
      return unsupportedPlatform
        ? context.json({ error: 'websocket_unsupported' }, 503)
        : context.json({ error: 'webhook_disabled' }, 404);
    }

    await trace(bindings, { event: 'hit', ...traceBase });
    if (!appId) {
      await trace(bindings, { event: 'reject', reason: 'missing_appid', ...traceBase }, true);
      return context.json({ error: 'invalid callback' }, 401);
    }

    const account = await dependencies.resolveAccount(appId, bindings);
    const appSecret = account?.appSecret ?? account?.botSecret;
    if (!account || account.appId !== appId || !appSecret) {
      await trace(bindings, { event: 'reject', reason: 'unknown_appid', ...traceBase }, true);
      return context.json({ error: 'invalid callback' }, 401);
    }

    const contentType = context.req.header('content-type') ?? '';
    if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
      await trace(bindings, { event: 'reject', reason: 'bad_content_type', ...traceBase }, true);
      return context.json({ error: 'invalid callback' }, 415);
    }
    const contentLength = Number(context.req.header('content-length') ?? 0);
    if (contentLength > MAX_WEBHOOK_BODY_BYTES) return context.json({ error: 'invalid callback' }, 413);

    const reader = context.req.raw.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    if (reader) {
      try {
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          size += chunk.value.byteLength;
          if (size > MAX_WEBHOOK_BODY_BYTES) { await reader.cancel(); return context.json({ error: 'invalid callback' }, 413); }
          chunks.push(chunk.value);
        }
      } finally { reader.releaseLock(); }
    }
    const body = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
    if (body.length === 0 || body.length > MAX_WEBHOOK_BODY_BYTES) {
      await trace(bindings, { event: 'reject', reason: 'empty_body', ...traceBase }, true);
      return context.json({ error: 'invalid callback' }, 400);
    }

    let payload: QQWebhookPayload;
    try {
      payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)) as QQWebhookPayload;
    } catch {
      await trace(bindings, { event: 'reject', reason: 'bad_json', ...traceBase }, true);
      return context.json({ error: 'invalid callback' }, 400);
    }
    if (!payload || typeof payload !== 'object' || !Number.isInteger(payload.op)) {
      await trace(bindings, { event: 'reject', reason: 'bad_payload', ...traceBase }, true);
      return context.json({ error: 'invalid callback' }, 400);
    }

    if (payload.op === 13) {
      const challenge = payload.d as { event_ts?: unknown; plain_token?: unknown } | undefined;
      if (
        !challenge ||
        typeof challenge.event_ts !== 'string' ||
        !/^\d{1,20}$/.test(challenge.event_ts) ||
        typeof challenge.plain_token !== 'string' ||
        !/^[A-Za-z0-9_-]{1,256}$/.test(challenge.plain_token)
      ) {
        await trace(bindings, { event: 'reject', reason: 'bad_challenge', ...traceBase }, true);
        return context.json({ error: 'invalid callback' }, 400);
      }
      const signature = await signWebhookChallenge(appSecret, challenge.event_ts, challenge.plain_token);
      await recordWebhookEvent(bindings, { event: 'challenge', appId });
      return context.json({ plain_token: challenge.plain_token, signature });
    }

    if (payload.op !== 0) {
      await trace(bindings, { event: 'reject', reason: `op:${payload.op}`, ...traceBase }, true);
      return context.json({ error: 'invalid callback' }, 400);
    }
    const timestamp = context.req.header('X-Signature-Timestamp');
    const signature = context.req.header('X-Signature-Ed25519');
    if (
      !timestamp ||
      !signature ||
      !/^\d{1,12}$/.test(timestamp) ||
      Math.abs(now() - Number(timestamp) * 1000) > 5 * 60_000 ||
      !(await verifyWebhookSignature(appSecret, timestamp, body, signature))
    ) {
      await trace(bindings, { event: 'reject', reason: 'bad_signature', ...traceBase, t: payload.t ?? '', op: payload.op }, true);
      return context.json({ error: 'invalid callback' }, 401);
    }

    const message = normalizeQQGroupMessage(payload, account, now());
    if (message) {
      if (bindings.PLATFORM === 'cloudflare') {
        const transport = await resolveMessageTransport(bindings);
        let queueError = '';
        let capHit = false;
        if (transport === 'do') {
          const durable = await enqueueDurableObject(account, message, bindings);
          if (durable.queued) {
            await recordWebhookEvent(bindings, { event: 'message', appId: account.appId, account: account.account.id, group: message.groupId, user: message.userId, t: payload.t ?? '', op: payload.op, queued: true, transport: 'do' });
            return context.json(ACK);
          }
          queueError = durable.error;
          capHit = durable.capHit;
        }
        // DO 无额度、绑定缺失或临时失败时，先落 D1 再尝试 Queue；Cron 会在两者都不可用时兜底。
        const fallback = await enqueueD1Fallback(account, message, bindings, transport !== 'cron');
        if (fallback.ok) {
          await recordWebhookEvent(bindings, {
            event: 'message', appId: account.appId, account: account.account.id, group: message.groupId, user: message.userId,
            t: payload.t ?? '', op: payload.op, queued: fallback.mode === 'queue', transport: fallback.mode,
            duplicate: fallback.duplicate === true, error: queueError || fallback.error || undefined,
          });
          return context.json(ACK);
        }
        if (transport === 'do' && !bindings.DB && capHit) {
          // 没有 D1 时保留原有兜底：先 ACK，再在 Worker 内处理。长任务仍可能被 30 秒后台时限截断。
          const processing = processInline(account, message, bindings);
          await recordWebhookEvent(bindings, { event: 'message', appId: account.appId, account: account.account.id, group: message.groupId, user: message.userId, t: payload.t ?? '', op: payload.op, queued: false, fallback: 'inline', error: queueError || fallback.error });
          const outcome = processing.then(
            () => recordWebhookEvent(bindings, { event: 'processed', appId: account.appId, account: account.account.id, group: message.groupId }),
            (error: unknown) => recordWebhookEvent(bindings, { event: 'failed', appId: account.appId, account: account.account.id, group: message.groupId, error: error instanceof Error ? error.message : String(error) }),
          );
          // 先 ACK，再用 waitUntil 抢占 30 秒后台时间；直接 await 会在 QQ 断开连接时被取消。
          try { context.executionCtx.waitUntil(outcome); }
          catch { await outcome; }
          return context.json(ACK);
        }
        await recordWebhookEvent(bindings, {
          event: 'message', appId: account.appId, account: account.account.id, group: message.groupId, user: message.userId,
          t: payload.t ?? '', op: payload.op, queued: false, transport, error: queueError || fallback.error || 'fallback_unavailable',
        });
        return context.json({ error: 'queue_unavailable' }, 503);
      } else {
        await processInline(account, message, bindings);
      }
    } else {
      await trace(bindings, { event: 'ignored', appId: account.appId, t: payload.t ?? '', op: payload.op }, true);
    }
    return context.json(ACK);
  });

  function processInline(account: QQAccountContext, message: QQGroupMessage, bindings: RuntimeBindings): Promise<void> {
    for (const [key, entry] of recent) if (now() - entry.at > 10 * 60_000) recent.delete(key);
    const key = `${account.account.id}:${message.eventId ?? message.id}`;
    const previous = recent.get(key);
    if (previous) return previous.processing;
    if (recent.size >= 2000) throw new Error('QQ webhook deduplication capacity reached.');
    const processing = dependencies.handleMessage(account, message, bindings);
    recent.set(key, { at: now(), processing });
    return processing.catch((error: unknown) => { recent.delete(key); throw error; });
  }

  /** 兜底：回调地址多写/漏写斜杠时也要留下痕迹，否则只会静默 404。 */
  router.all('/webhook/qq/*', async (context) => {
    await trace(context.env ?? {}, {
      event: 'miss',
      path: new URL(context.req.url).pathname,
      method: context.req.method,
      appId: context.req.header('X-Bot-Appid') ?? '(none)',
    }, true);
    return context.json({ error: 'not_found' }, 404);
  });

  return router;
}

interface QQWebhookPayload {
  op?: number;
  t?: string;
  id?: string;
  d?: unknown;
}

/** 只记录最近一次回调命中，用于确认 QQ 端是否真的把事件发到了这里。 */
async function recordWebhookEvent(bindings: RuntimeBindings, details: Record<string, unknown>): Promise<void> {
  const db = bindings.DB;
  if (!db) return;
  const at = new Date().toISOString();
  const value = JSON.stringify({ ...details, updatedAt: at });
  try {
    await db.prepare('INSERT INTO records (kind, id, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(kind, id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
      .bind('qq-webhook', 'last', value, at).run();
  } catch { /* diagnostics are best effort */ }
}
