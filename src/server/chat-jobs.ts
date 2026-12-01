import type { D1DatabaseLike } from '../shared/types';

/**
 * D1 任务表是 Queue 与 Cron 的共用底座：
 * - turn：一条待处理的 QQ 消息；
 * - wake：一次主动唤醒（视频轮询、chat_wake、定时提醒）。
 * 任务先落库再触发，Queue 或 Cron 任意一边消失都不会丢消息。
 */
export type ChatJobKind = 'turn' | 'wake';
export type ChatJobStatus = 'pending' | 'running' | 'done' | 'failed' | 'cancelled';

export interface ChatJobRow {
  id: string;
  kind: ChatJobKind;
  account_id: string;
  group_id: string;
  status: ChatJobStatus;
  attempts: number;
  due_at: number;
  payload: string;
  created_at: number;
  updated_at: number;
}

export interface ChatJob {
  id: string;
  kind: ChatJobKind;
  accountId: string;
  groupId: string;
  status: ChatJobStatus;
  attempts: number;
  dueAt: number;
  payload: string;
  createdAt: number;
  updatedAt: number;
}

export interface CreateChatJobInput {
  id: string;
  kind: ChatJobKind;
  accountId: string;
  groupId: string;
  dueAt: number;
  payload: string;
}

export const MAX_CHAT_JOB_ATTEMPTS = 5;
const STALE_RUNNING_MS = 20 * 60_000;
const RETENTION_MS = 7 * 24 * 60 * 60_000;

function toJob(row: ChatJobRow): ChatJob {
  return {
    id: row.id,
    kind: row.kind,
    accountId: row.account_id,
    groupId: row.group_id,
    status: row.status,
    attempts: row.attempts,
    dueAt: row.due_at,
    payload: row.payload,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** 写入任务；同 id 已存在时返回 false，用作 QQ 重投/Queue 重试的幂等键。 */
export async function createChatJob(db: D1DatabaseLike, input: CreateChatJobInput, at = Date.now()): Promise<boolean> {
  const row = await db.prepare(
    'INSERT INTO chat_jobs (id, kind, account_id, group_id, status, attempts, due_at, payload, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING RETURNING id',
  ).bind(input.id, input.kind, input.accountId, input.groupId, 'pending', input.dueAt, input.payload, at, at).first<{ id: string }>();
  return Boolean(row?.id);
}

export async function getChatJob(db: D1DatabaseLike, id: string): Promise<ChatJob | null> {
  const row = await db.prepare('SELECT * FROM chat_jobs WHERE id = ? LIMIT 1').bind(id).first<ChatJobRow>();
  return row ? toJob(row) : null;
}

/** 原子领取一条任务；返回 null 表示已被其他消费者处理或已完成。 */
export async function claimChatJob(db: D1DatabaseLike, id: string, at = Date.now()): Promise<ChatJob | null> {
  const result = await db.prepare(
    "UPDATE chat_jobs SET status = 'running', attempts = attempts + 1, updated_at = ? WHERE id = ? AND status = 'pending' RETURNING *",
  ).bind(at, id).all<ChatJobRow>();
  const row = result.results?.[0];
  return row ? toJob(row) : null;
}

/** Cron 每分钟领取到期任务；UPDATE ... RETURNING 保证同一条任务只会被一个执行者拿到。 */
export async function claimDueChatJobs(db: D1DatabaseLike, at = Date.now(), limit = 3): Promise<ChatJob[]> {
  const result = await db.prepare(
    "UPDATE chat_jobs SET status = 'running', attempts = attempts + 1, updated_at = ? WHERE id IN (SELECT id FROM chat_jobs WHERE status = 'pending' AND due_at <= ? ORDER BY due_at ASC, created_at ASC, id ASC LIMIT ?) RETURNING *",
  ).bind(at, at, limit).all<ChatJobRow>();
  return (result.results ?? []).map(toJob);
}

export async function completeChatJob(db: D1DatabaseLike, id: string, at = Date.now()): Promise<void> {
  // 任务完成后不再需要消息正文；保留状态行用于 Queue 重投幂等。
  await db.prepare("UPDATE chat_jobs SET status = 'done', payload = '{}', updated_at = ? WHERE id = ?").bind(at, id).run();
}

/** 失败后按次数退回 pending 或标记 failed；返回是否还应重试。 */
export async function failChatJob(
  db: D1DatabaseLike,
  id: string,
  at = Date.now(),
  maxAttempts = MAX_CHAT_JOB_ATTEMPTS,
  retryable = true,
): Promise<boolean> {
  if (!retryable) {
    await db.prepare("UPDATE chat_jobs SET status = 'failed', updated_at = ? WHERE id = ? AND status = 'running'").bind(at, id).run();
    return false;
  }
  const row = await db.prepare(
    "UPDATE chat_jobs SET status = CASE WHEN attempts >= ? THEN 'failed' ELSE 'pending' END, due_at = CASE WHEN attempts >= ? THEN due_at ELSE ? END, updated_at = ? WHERE id = ? AND status = 'running' RETURNING status",
  ).bind(maxAttempts, maxAttempts, at + 5_000, at, id).first<{ status: string }>();
  return row?.status === 'pending';
}

/** 由于延迟队列可能提前送达，未到期时把任务放回 pending。 */
export async function releaseChatJob(db: D1DatabaseLike, id: string, dueAt: number, at = Date.now()): Promise<void> {
  await db.prepare("UPDATE chat_jobs SET status = 'pending', due_at = ?, updated_at = ? WHERE id = ? AND status = 'running'").bind(dueAt, at, id).run();
}

/** 进程在任务执行中被回收时，超过 20 分钟的 running 任务允许重新领取。 */
export async function reclaimStaleChatJobs(db: D1DatabaseLike, at = Date.now()): Promise<void> {
  await db.prepare("UPDATE chat_jobs SET status = 'pending', due_at = ?, updated_at = ? WHERE status = 'running' AND updated_at < ?")
    .bind(at, at, at - STALE_RUNNING_MS).run();
}

export async function listWakeJobs(db: D1DatabaseLike, accountId: string, groupId: string): Promise<Array<{ id: string; dueAt: number; reason: string }>> {
  const result = await db.prepare(
    "SELECT id, due_at, payload FROM chat_jobs WHERE kind = 'wake' AND status = 'pending' AND account_id = ? AND group_id = ? ORDER BY due_at ASC",
  ).bind(accountId, groupId).all<{ id: string; due_at: number; payload: string }>();
  return (result.results ?? []).flatMap((row) => {
    try {
      const payload = JSON.parse(row.payload) as { reason?: unknown };
      return [{ id: row.id, dueAt: row.due_at, reason: typeof payload.reason === 'string' ? payload.reason : '' }];
    } catch {
      return [];
    }
  });
}

export async function cancelWakeJob(db: D1DatabaseLike, accountId: string, groupId: string, id: string, at = Date.now()): Promise<boolean> {
  const row = await db.prepare(
    "UPDATE chat_jobs SET status = 'cancelled', updated_at = ? WHERE id = ? AND kind = 'wake' AND account_id = ? AND group_id = ? AND status = 'pending' RETURNING id",
  ).bind(at, id, accountId, groupId).first<{ id: string }>();
  return Boolean(row?.id);
}

/** 清理已完成/失败/取消的任务，避免任务表无限增长。 */
export async function pruneChatJobs(db: D1DatabaseLike, at = Date.now()): Promise<void> {
  await db.prepare("DELETE FROM chat_jobs WHERE status IN ('done', 'failed', 'cancelled') AND updated_at < ?").bind(at - RETENTION_MS).run();
  await db.prepare("DELETE FROM records WHERE kind = 'chat-job-error' AND updated_at < ?").bind(new Date(at - RETENTION_MS).toISOString()).run();
}
