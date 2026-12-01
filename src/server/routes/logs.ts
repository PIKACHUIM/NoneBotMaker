import { Hono } from 'hono';
import type { ConversationLog, JsonObject, RuntimeBindings } from '../../shared/types';
import { readBoolean } from '../env';
import { createConversationLogRepository } from '../storage/conversation-log-repository';
import { ApiError } from './management';

interface MergedTurn {
  base: ConversationLog;
  inputs: string[];
  replies: string[];
  errors: string[];
  details: JsonObject;
  charges: Array<{ cost: number; model?: string; usage?: unknown; pricingSource?: unknown; estimated?: boolean; priceId?: unknown; status?: string }>;
  status?: string;
}

function turnKey(row: ConversationLog): string {
  // 同一事件的收发共享 eventId；没有 eventId 时按会话和5分钟窗口归并。
  if (row.eventId) return `event:${row.accountId}:${row.eventId}`;
  return `window:${row.accountId}:${row.groupId}:${row.userId}:${Math.floor(row.createdAt / 300_000)}`;
}

/** 把同一轮对话的接收、处理状态与发送内容合并为一条记录。 */
export function mergeConversationTurns(items: ConversationLog[]): ConversationLog[] {
  const turns = new Map<string, MergedTurn>();
  for (const row of [...items].sort((a, b) => a.createdAt - b.createdAt)) {
    const key = turnKey(row);
    let turn = turns.get(key);
    if (!turn) {
      turn = { base: row, inputs: [], replies: [], errors: [], details: { ...(row.details ?? {}) }, charges: [] };
      turns.set(key, turn);
    } else {
      turn.details = { ...turn.details, ...(row.details ?? {}) };
    }
    if (row.direction === 'in') {
      if (row.content) turn.inputs.push(row.content);
      continue;
    }
    const cost = row.details?.cost;
    if (typeof cost === 'number' && Number.isFinite(cost) && cost >= 0) {
      turn.charges.push({ cost, ...(typeof row.details?.model === 'string' ? { model: row.details.model } : {}),
        ...(row.details?.usage !== undefined ? { usage: row.details.usage } : {}),
        ...(row.details?.pricingSource !== undefined ? { pricingSource: row.details.pricingSource } : {}),
        ...(row.details?.estimated === true ? { estimated: true } : {}),
        ...(row.details?.priceId !== undefined ? { priceId: row.details.priceId } : {}),
        ...(row.status ? { status: row.status } : {}) });
    }
    if (row.content) turn.replies.push(row.content);
    if (row.status) turn.status = row.status;
    if (row.status === 'error' || row.status === 'failed') {
      const error = row.details?.error;
      turn.errors.push(typeof error === 'string' && error ? error : '发送失败');
    }
  }
  return [...turns.values()]
    .map((turn) => {
      const replied = turn.replies.length > 0;
      const retryErrors = replied && turn.errors.length ? turn.errors : undefined;
      const details = { ...turn.details };
      if (replied) { delete details.error; delete details.errorCode; delete details.sentCount; }
      return {
        ...turn.base,
        content: turn.inputs.length ? turn.inputs.join('\n') : turn.base.content,
        status: replied ? 'sent' : turn.errors.length ? 'error' : turn.status ?? turn.base.status ?? 'received',
        details: {
          ...details,
          ...(turn.charges.length ? { cost: turn.charges.reduce((sum, charge) => sum + charge.cost, 0), charges: turn.charges } : {}),
          ...(replied ? { reply: turn.replies.join('\n') } : {}),
          ...(turn.errors.length && !replied ? { error: turn.errors.join('\n') } : {}),
          ...(retryErrors ? { retryErrors } : {}),
        },
      };
    })
    .sort((a, b) => b.createdAt - a.createdAt);
}

function integerParameter(value: string | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) throw new ApiError(400, 'invalid_pagination');
  return parsed;
}

function timestampParameter(value: string | undefined, name: string): number | undefined {
  if (value === undefined || value === '') return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new ApiError(400, `invalid_${name}`);
  return parsed;
}

export function logFields(items: ConversationLog[]) {
  const fields = ['createdAt', 'pluginId', 'pluginType', 'accountId', 'groupId', 'groupExternalId', 'userId', 'direction', 'eventId', 'status', 'content', 'details']
    .map((key) => ({ key, label: key, type: key === 'details' ? 'json' : key === 'createdAt' ? 'timestamp' : 'text' }));
  const details = new Set(items.flatMap((item) => Object.keys(item.details ?? {})));
  for (const key of [...details].slice(0, 50)) fields.push({ key: `details.${key}`, label: key, type: 'json' });
  return fields;
}

export function registerLogRoutes(api: Hono<{ Bindings: RuntimeBindings }>): void {
  api.get('/logs', async (context) => {
    if (!readBoolean(context.env.LOG_RECORD)) return context.json({ enabled: false, items: [], total: 0, fields: logFields([]) });

    const query = context.req.query();
    const page = integerParameter(query.page, 1, 1, 1_000_000);
    const pageSize = integerParameter(query.pageSize, 20, 1, 100);
    const q = query.q?.trim();
    if (q && q.length > 200) throw new ApiError(400, 'invalid_q');
    const openid = query.openid?.trim();
    if (openid && openid.length > 512) throw new ApiError(400, 'invalid_openid');

    try {
      const repository = createConversationLogRepository(context.env);
      // 一页应显示 pageSize 轮对话，而不是 pageSize 条原始事件：一轮包含接收/多轮模型/工具/发送记录。
      // 先扫描最近的原始事件并在内存中按轮次合并，再按轮次分页；扫描上限避免大库全表读取。
      const scanLimit = 1_000;
      const result = await repository.list({
        accountId: query.accountId,
        groupId: query.groupId,
        pluginId: query.pluginId,
        pluginType: query.pluginType,
        openid,
        from: timestampParameter(query.from, 'from'),
        to: timestampParameter(query.to, 'to'),
        q,
        limit: scanLimit,
        offset: 0,
      });
      context.header('X-Storage-Consistency', repository.consistency);
      const turns = mergeConversationTurns(result.items);
      const start = (page - 1) * pageSize;
      const items = turns.slice(start, start + pageSize);
      return context.json({ enabled: true, items, total: turns.length, fields: logFields(items) });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(503, 'storage_unavailable');
    }
  });

  api.delete('/logs', async (context) => {
    try {
      const repository = createConversationLogRepository(context.env);
      const cleared = await repository.clear();
      context.header('X-Storage-Consistency', repository.consistency);
      return context.json({ cleared });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(503, 'storage_unavailable');
    }
  });
}
