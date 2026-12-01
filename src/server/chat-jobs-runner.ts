import type { RuntimeBindings } from '../shared/types';
import type { QQAccountContext, QQGroupMessage } from './protocols/qq/types';
import { resolveQQAccountById } from './protocols/qq/accounts';
import { sendChatMedia, sendChatText } from './protocols/sender';
import { resolveMessageTransport } from './runtime-settings';
import { createPersistentChatbotStores, createStoredChatbotHandler } from './plugins/chatbot/runtime';
import type { ChatbotHandlerDependencies } from './plugins/chatbot/handler';
import {
  claimChatJob,
  claimDueChatJobs,
  completeChatJob,
  createChatJob,
  failChatJob,
  listWakeJobs,
  cancelWakeJob,
  pruneChatJobs,
  reclaimStaleChatJobs,
  releaseChatJob,
  MAX_CHAT_JOB_ATTEMPTS,
  type ChatJob,
} from './chat-jobs';

/** Cloudflare Queues 单条延迟消息的上限为 12 小时。 */
const MAX_QUEUE_DELAY_SECONDS = 43_200;
const MAX_SWEEP_JOBS = 3;

export interface ChatQueueMessage {
  kind: 'turn' | 'wake';
  jobId: string;
}

export type WakeScheduler = Pick<ChatbotHandlerDependencies, 'scheduleWake' | 'listWakes' | 'cancelWake'>;

export interface ChatJobExecutionOptions {
  /** true 表示视频轮询等后续唤醒继续投递到 Queue；Cron 模式为 false。 */
  useQueue: boolean;
  at?: number;
}

export function parseChatQueueMessage(value: unknown): ChatQueueMessage | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const body = value as { kind?: unknown; jobId?: unknown };
  if ((body.kind !== 'turn' && body.kind !== 'wake') || typeof body.jobId !== 'string' || !body.jobId || body.jobId.length > 1024) return null;
  return { kind: body.kind, jobId: body.jobId };
}

function wakeMessage(job: ChatJob, payload: { message: QQGroupMessage; reason?: string }, at: number): QQGroupMessage {
  const reason = (payload.reason || payload.message.text || '').slice(0, 1000);
  return {
    ...payload.message,
    eventId: job.id,
    text: reason,
    attachments: [],
    batchMessages: undefined,
    isWake: true,
    wakeReason: reason,
    mentionsBot: true,
    receivedAt: at,
  };
}

/** Queue / Cron 模式下的唤醒调度：先写 D1，再按需投递延迟队列消息。 */
export function createD1WakeScheduler(bindings: RuntimeBindings, useQueue: boolean): WakeScheduler {
  const db = bindings.DB;
  if (!db) throw new Error('Chat wake scheduling requires D1.');
  return {
    scheduleWake: async (account: QQAccountContext, message: QQGroupMessage, delaySeconds: number, reason: string) => {
      const seconds = Math.max(1, Math.min(86_400, Math.trunc(delaySeconds) || 1));
      const at = Date.now();
      const id = `wake:${crypto.randomUUID()}`;
      const base: QQGroupMessage = { ...message, isWake: undefined, wakeReason: undefined };
      const created = await createChatJob(db, {
        id,
        kind: 'wake',
        accountId: account.account.id,
        groupId: message.groupId,
        dueAt: at + seconds * 1000,
        payload: JSON.stringify({ message: base, reason: reason.slice(0, 1000) }),
      }, at);
      if (!created) throw new Error('Chat wake job could not be stored.');
      if (!useQueue || !bindings.MESSAGE_QUEUE) return;
      try {
        await bindings.MESSAGE_QUEUE.send({ kind: 'wake', jobId: id } satisfies ChatQueueMessage, {
          delaySeconds: Math.min(MAX_QUEUE_DELAY_SECONDS, seconds),
        });
      } catch {
        // 队列投递失败时任务仍在 D1，Cron 会继续兜底。
      }
    },
    listWakes: async (account, message) => listWakeJobs(db, account.account.id, message.groupId),
    cancelWake: async (account, message, id) => cancelWakeJob(db, account.account.id, message.groupId, id),
  };
}

function buildHandler(bindings: RuntimeBindings, scheduler: WakeScheduler) {
  return createStoredChatbotHandler(bindings, {
    ...createPersistentChatbotStores(bindings),
    sendReply: sendChatText,
    sendMedia: sendChatMedia,
    scheduleWake: scheduler.scheduleWake,
    listWakes: scheduler.listWakes,
    cancelWake: scheduler.cancelWake,
  });
}

/** QQ 明确拒绝（msg_id 过期、无主动消息权限等）时重试只会重复扣费，直接标记失败。 */
function chatJobErrorRetryable(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  if (/QQ group reply failed \((?:400|401|403|404)\)/i.test(message)) return false;
  if (/QQ message reply failed \((?:400|401|403|404)\)/i.test(message)) return false;
  if (/Chat job (?:account|message|payload)/i.test(message)) return false;
  return true;
}

/** 任务失败时把原因写入 records，便于没有 wrangler tail 时排查。 */
async function recordChatJobError(bindings: RuntimeBindings, job: ChatJob, error: unknown): Promise<void> {
  const db = bindings.DB;
  if (!db) return;
  const at = new Date().toISOString();
  const value = JSON.stringify({
    kind: job.kind, accountId: job.accountId, groupId: job.groupId, attempts: job.attempts,
    error: (error instanceof Error ? error.message : String(error)).slice(0, 800), at,
  });
  try {
    await db.prepare('INSERT INTO records (kind, id, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(kind, id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
      .bind('chat-job-error', job.id, value, at).run();
  } catch { /* diagnostics are best effort */ }
}

/** 执行一条已领取的任务；调用方负责 complete/fail 与队列 ack。 */
async function executeClaimedJob(bindings: RuntimeBindings, job: ChatJob, options: ChatJobExecutionOptions): Promise<void> {
  const at = options.at ?? Date.now();
  let payload: { message?: unknown; reason?: unknown };
  try {
    payload = JSON.parse(job.payload) as { message?: unknown; reason?: unknown };
  } catch {
    throw new Error('Chat job payload is invalid.');
  }
  if (!payload.message || typeof payload.message !== 'object' || Array.isArray(payload.message)) throw new Error('Chat job message is invalid.');
  const base = payload.message as QQGroupMessage;
  const account = await resolveQQAccountById(job.accountId, bindings);
  if (!account) throw new Error('Chat job account is unavailable.');
  const message = job.kind === 'wake'
    ? wakeMessage(job, { message: base, ...(typeof payload.reason === 'string' ? { reason: payload.reason } : {}) }, at)
    : base;
  const handler = buildHandler(bindings, createD1WakeScheduler(bindings, options.useQueue));
  await handler(account, message);
}

/**
 * 处理一条 Queue 消息。返回 'done' 表示可直接 ack；抛错表示应让 Queue 重试。
 * 提前送达的延迟唤醒会释放回 D1 并按剩余时间重新入队。
 */
export async function processChatQueueMessage(bindings: RuntimeBindings, body: unknown, at = Date.now()): Promise<'done' | 'skipped' | 'deferred'> {
  const message = parseChatQueueMessage(body);
  if (!message) return 'skipped';
  const db = bindings.DB;
  if (!db) throw new Error('Chat queue processing requires D1.');
  const job = await claimChatJob(db, message.jobId, at);
  if (!job) return 'skipped';
  if (job.kind === 'wake' && job.dueAt > at) {
    await releaseChatJob(db, job.id, job.dueAt, at);
    const remaining = Math.max(1, Math.ceil((job.dueAt - at) / 1000));
    await bindings.MESSAGE_QUEUE?.send({ kind: 'wake', jobId: job.id } satisfies ChatQueueMessage, {
      delaySeconds: Math.min(MAX_QUEUE_DELAY_SECONDS, remaining),
    });
    return 'deferred';
  }
  try {
    const useQueue = (await resolveMessageTransport(bindings)) !== 'cron' && Boolean(bindings.MESSAGE_QUEUE);
    await executeClaimedJob(bindings, job, { useQueue, at });
    await completeChatJob(db, job.id, at);
    return 'done';
  } catch (error) {
    await recordChatJobError(bindings, job, error);
    const retry = await failChatJob(db, job.id, at, MAX_CHAT_JOB_ATTEMPTS, chatJobErrorRetryable(error));
    if (retry) throw error;
    return 'done';
  }
}

/**
 * Cron 保底：领取到期的 turn/wake 任务并执行。与 Queue 共用原子领取，
 * 所以同一条消息不会被两边同时处理。
 */
export async function runDueChatJobs(bindings: RuntimeBindings, at = Date.now()): Promise<{ claimed: number; completed: number; failed: number }> {
  const db = bindings.DB;
  if (!db) return { claimed: 0, completed: 0, failed: 0 };
  await reclaimStaleChatJobs(db, at);
  const transport = await resolveMessageTransport(bindings);
  const useQueue = transport !== 'cron' && Boolean(bindings.MESSAGE_QUEUE);
  const jobs = await claimDueChatJobs(db, at, MAX_SWEEP_JOBS);
  let completed = 0;
  let failed = 0;
  for (const job of jobs) {
    try {
      await executeClaimedJob(bindings, job, { useQueue, at });
      await completeChatJob(db, job.id, Date.now());
      completed += 1;
    } catch (error) {
      await recordChatJobError(bindings, job, error);
      await failChatJob(db, job.id, Date.now(), MAX_CHAT_JOB_ATTEMPTS, chatJobErrorRetryable(error));
      failed += 1;
      console.error('Chat job execution failed.', error instanceof Error ? error.message : error);
    }
  }
  await pruneChatJobs(db, Date.now());
  return { claimed: jobs.length, completed, failed };
}
