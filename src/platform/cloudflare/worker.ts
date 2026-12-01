import { app } from '../../server/app';
import type { RuntimeBindings } from '../../shared/types';
import { purgeExpiredLogs } from '../../server/storage/log-retention';
import { createConversationMemoryRepository } from '../../server/storage/conversation-memory-repository';
import { runDueSchedules } from '../../server/automation/schedules';
import { runDueChatJobs } from '../../server/chat-jobs-runner';
import { ensureQQGatewaySessions } from './qq-do';
import { ensureChatGatewaySessions } from './chat-gateway-do';
import { consumeChatQueue, type MessageBatchLike } from './chat-queue';
export { QQGatewayDurableObject } from './qq-do';
export { ChatGatewayDurableObject } from './chat-gateway-do';
export { AutomationDurableObject } from './automation-do';

interface ScheduledControllerLike {
  scheduledTime: number;
}

interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
}

interface DurableObjectNamespaceLike {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(request: Request): Promise<Response> };
}

let lastAutomationEnsureAt = 0;

function ensureAutomationScheduler(bindings: RuntimeBindings): Promise<void> | undefined {
  const namespace = bindings.AUTOMATION_SCHEDULER as DurableObjectNamespaceLike | undefined;
  if (!namespace || typeof namespace.idFromName !== 'function' || typeof namespace.get !== 'function') return undefined;
  if (Date.now() - lastAutomationEnsureAt < 60_000) return undefined;
  lastAutomationEnsureAt = Date.now();
  return namespace.get(namespace.idFromName('global'))
    .fetch(new Request('https://automation.internal/ensure'))
    .then(() => undefined)
    .catch((error) => {
      console.error('Automation scheduler ensure failed.', error instanceof Error ? error.message : error);
    });
}

export default {
  async fetch(request: Request, env: RuntimeBindings, context?: ExecutionContextLike): Promise<Response> {
    const url = new URL(request.url);
    const bindings = { ...env, PLATFORM: 'cloudflare' };
    const maintenance = ensureQQGatewaySessions(bindings).catch((error) => {
      console.error('QQ gateway maintenance failed; management remains available.', error instanceof Error ? error.message : error);
    });
    const chatGateways = ensureChatGatewaySessions(bindings).catch((error) => {
      console.error('Chat gateway maintenance failed; other protocols remain available.', error instanceof Error ? error.message : error);
    });
    const automation = ensureAutomationScheduler(bindings);
    if (context) {
      context.waitUntil(maintenance);
      context.waitUntil(chatGateways);
      if (automation) context.waitUntil(automation);
    } else {
      await maintenance;
      await chatGateways;
      if (automation) await automation;
    }
    const isApplicationPath = url.pathname.startsWith('/api/') || url.pathname.startsWith('/webhook/');
    if (isApplicationPath || !env.ASSETS) {
      // 必须把 ExecutionContext 传进去，webhook 才能在 ACK 之后用 waitUntil 继续后台处理。
      const response = await app.fetch(request, bindings, context as unknown as Parameters<typeof app.fetch>[2]);
      // 任何 POST 都留痕：QQ 回调地址写错时也能看到它到底打到了哪里。
      if (request.method === 'POST' && !url.pathname.startsWith('/api/') && context) {
        context.waitUntil(recordInboundPost(bindings, url.pathname, response.status, request));
      }
      return response;
    }
    const assetResponse = await env.ASSETS.fetch(request);
    if (request.method === 'POST' && context) {
      context.waitUntil(recordInboundPost(bindings, url.pathname, assetResponse.status, request));
    }
    return assetResponse;
  },
  scheduled(controller: ScheduledControllerLike, env: RuntimeBindings, context: ExecutionContextLike): void {
    const bindings = { ...env, PLATFORM: 'cloudflare' };
    context.waitUntil(purgeExpiredLogs(bindings, controller.scheduledTime));
    if (bindings.DB) {
      context.waitUntil(createConversationMemoryRepository(bindings).purgeExpired(controller.scheduledTime));
      context.waitUntil(runDueSchedules(bindings, controller.scheduledTime).catch((error) => {
        console.error('Scheduled task run failed.', error instanceof Error ? error.message : error);
      }));
      // Queue 未消费或 Queue 绑定缺失时，Cron 每分钟领取 D1 任务作为最后保底。
      context.waitUntil(runDueChatJobs(bindings, controller.scheduledTime).catch((error) => {
        console.error('Chat job sweep failed.', error instanceof Error ? error.message : error);
      }));
    }
  },
  async queue(batch: MessageBatchLike, env: RuntimeBindings): Promise<void> {
    await consumeChatQueue(batch, { ...env, PLATFORM: 'cloudflare' });
  },
};

/** 记录最近一次外部 POST，用于确认平台回调是否真的到达了 Worker。 */
async function recordInboundPost(bindings: RuntimeBindings, path: string, status: number, request: Request): Promise<void> {
  const db = bindings.DB;
  if (!db) return;
  const at = new Date().toISOString();
  const value = JSON.stringify({
    path,
    status,
    appId: request.headers.get('X-Bot-Appid') ?? '',
    ct: (request.headers.get('content-type') ?? '').slice(0, 40),
    ua: (request.headers.get('user-agent') ?? '').slice(0, 60),
    colo: (request as { cf?: { colo?: string } }).cf?.colo ?? '',
    updatedAt: at,
  });
  try {
    await db.prepare('INSERT INTO records (kind, id, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(kind, id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
      .bind('webhook-any', 'last', value, at).run();
  } catch { /* diagnostics are best effort */ }
}
