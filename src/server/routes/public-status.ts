import { Hono } from 'hono';
import type { RuntimeBindings } from '../../shared/types';
import { readBoolean } from '../env';
import { readRuntimeSettings, resolveApiMethod } from '../runtime-settings';
import { createConversationLogRepository } from '../storage/conversation-log-repository';
import { createRepository } from '../storage/repository';

const CACHE_MS = 30_000;
const HOUR_MS = 60 * 60 * 1000;
const WINDOW_HOURS = 24;
const MAX_SCANNED_LOGS = 5000;

export interface PublicStatusHour { hour: number; messagesIn: number; repliesOut: number; errors: number }

/** 公开监控面板的数据：只有计数与状态，不含名称、ID、地址、密钥、消息内容和费用。 */
export interface PublicStatus {
  status: 'operational' | 'degraded' | 'down';
  checkedAt: number;
  platform: string;
  apiMethod: 'webhook' | 'websocket';
  storage: { ok: boolean; latencyMs: number };
  accounts: { total: number; enabled: number; protocols: Array<{ protocol: string; total: number; enabled: number }> };
  conversations: { total: number; enabled: number };
  providers: { total: number; enabled: number };
  activity: {
    logging: boolean;
    truncated: boolean;
    lastActivityAt: number | null;
    messagesIn: number;
    repliesOut: number;
    errors: number;
    hours: PublicStatusHour[];
  };
}

let cache: { at: number; value: PublicStatus } | undefined;

export function resetPublicStatusCache(): void {
  cache = undefined;
}

async function collectActivity(bindings: RuntimeBindings, now: number): Promise<PublicStatus['activity']> {
  const start = Math.floor(now / HOUR_MS) * HOUR_MS - (WINDOW_HOURS - 1) * HOUR_MS;
  const hours: PublicStatusHour[] = Array.from({ length: WINDOW_HOURS }, (_, index) => ({ hour: start + index * HOUR_MS, messagesIn: 0, repliesOut: 0, errors: 0 }));
  const activity: PublicStatus['activity'] = { logging: readBoolean(bindings.LOG_RECORD), truncated: false, lastActivityAt: null, messagesIn: 0, repliesOut: 0, errors: 0, hours };
  if (!activity.logging) return { ...activity, hours: [] };
  const logs = createConversationLogRepository(bindings);
  let scanned = 0;
  let cursor: string | undefined;
  while (scanned < MAX_SCANNED_LOGS) {
    const page = await logs.list({ from: start, to: now, limit: 1000, ...(cursor ? { cursor } : { offset: 0 }) });
    scanned += page.items.length;
    for (const item of page.items) {
      const bucket = hours[Math.floor((item.createdAt - start) / HOUR_MS)];
      if (!bucket) continue;
      activity.lastActivityAt = Math.max(activity.lastActivityAt ?? 0, item.createdAt);
      if (item.direction === 'in' && item.status !== 'denied') { bucket.messagesIn += 1; activity.messagesIn += 1; }
      if (item.direction === 'out' && item.status === 'sent' && item.content) { bucket.repliesOut += 1; activity.repliesOut += 1; }
      if (item.status === 'error' || item.status === 'failed') { bucket.errors += 1; activity.errors += 1; }
    }
    if (!page.nextCursor || page.items.length === 0) return activity;
    cursor = page.nextCursor;
  }
  activity.truncated = true;
  return activity;
}

function overallStatus(storageOk: boolean, activity: PublicStatus['activity']): PublicStatus['status'] {
  if (!storageOk) return 'down';
  const last = activity.hours[activity.hours.length - 1];
  const previous = activity.hours[activity.hours.length - 2];
  const recentErrors = (last?.errors ?? 0) + (previous?.errors ?? 0);
  const recentReplies = (last?.repliesOut ?? 0) + (previous?.repliesOut ?? 0);
  return recentErrors > 0 && recentErrors >= recentReplies ? 'degraded' : 'operational';
}

export async function readPublicStatus(bindings: RuntimeBindings, now = Date.now()): Promise<PublicStatus> {
  const apiMethod = await resolveApiMethod(bindings);
  const started = Date.now();
  let storageOk = true;
  let accounts: Array<Record<string, unknown>> = [];
  let groups: Array<Record<string, unknown>> = [];
  let providers: Array<Record<string, unknown>> = [];
  try {
    const repository = createRepository(bindings);
    [accounts, groups, providers] = await Promise.all([repository.list('accounts'), repository.list('groups'), repository.list('providers')]);
  } catch {
    storageOk = false;
  }
  const latencyMs = Date.now() - started;
  let activity: PublicStatus['activity'];
  try {
    activity = storageOk ? await collectActivity(bindings, now) : { logging: readBoolean(bindings.LOG_RECORD), truncated: false, lastActivityAt: null, messagesIn: 0, repliesOut: 0, errors: 0, hours: [] };
  } catch {
    activity = { logging: readBoolean(bindings.LOG_RECORD), truncated: false, lastActivityAt: null, messagesIn: 0, repliesOut: 0, errors: 0, hours: [] };
  }
  const protocols = new Map<string, { protocol: string; total: number; enabled: number }>();
  for (const account of accounts) {
    const protocol = typeof account.protocol === 'string' && /^[a-z0-9_-]{1,32}$/i.test(account.protocol) ? account.protocol : 'other';
    const entry = protocols.get(protocol) ?? { protocol, total: 0, enabled: 0 };
    entry.total += 1;
    if (account.enabled === true) entry.enabled += 1;
    protocols.set(protocol, entry);
  }
  const count = (items: Array<Record<string, unknown>>) => ({ total: items.length, enabled: items.filter((item) => item.enabled === true).length });
  return {
    status: overallStatus(storageOk, activity),
    checkedAt: now,
    platform: typeof bindings.PLATFORM === 'string' && /^[a-z0-9_-]{1,32}$/i.test(bindings.PLATFORM) ? bindings.PLATFORM : 'node',
    apiMethod,
    storage: { ok: storageOk, latencyMs },
    accounts: { ...count(accounts), protocols: [...protocols.values()].sort((a, b) => b.total - a.total || a.protocol.localeCompare(b.protocol)) },
    conversations: count(groups),
    providers: count(providers),
    activity,
  };
}

export function registerPublicStatusRoutes(api: Hono<{ Bindings: RuntimeBindings }>): void {
  api.get('/public/status', async (context) => {
    const settings = await readRuntimeSettings(context.env);
    if (settings.statusPage !== true) return context.json({ error: 'status_page_disabled' }, 404);
    const now = Date.now();
    if (!cache || now - cache.at >= CACHE_MS) cache = { at: now, value: await readPublicStatus(context.env, now) };
    const value = cache.value;
    context.header('Cache-Control', 'public, max-age=30');
    return context.json({ data: value });
  });
}
