import { CHATBOT_PLUGIN_TYPE } from '../../../shared/types';
import type {
  ChatMessage,
  CommandRecord,
  D1DatabaseLike,
  ExtensionRecord,
  LibraryRecord,
  ModelPriceRecord,
  ProjectMemoryRecord,
  GroupRecord,
  JsonObject,
  KVNamespaceLike,
  ProviderRecord,
  RuntimeBindings,
} from '../../../shared/types';
import { readBoolean } from '../../env';
import type { ChatAccountContext, ChatPlatformMessage } from '../../protocols/types';
import { chatProtocols, matchesConversationId } from '../../../shared/plugin-catalog';
import { findModelPrice } from '../../../shared/model-pricing';
import { runExtension, type WorkerLoaderLike } from '../../automation/extensions';
import { createD1MatcherSessionStore, PluginRuntime } from '../dispatcher';
import { createConversationLogRepository, type ConversationLogRepository } from '../../storage/conversation-log-repository';
import { createConversationMemoryRepository } from '../../storage/conversation-memory-repository';
import type { EdgeOneBlobStoreLike } from '../../storage/edgeone-blob-repository';
import { createRepository, type StoredRecord } from '../../storage/repository';
import { decryptSecrets } from '../../storage/secrets';
import { createChatbotHandler, type ChatbotHandlerDependencies } from './handler';
import { sendProactiveChatText } from '../../protocols/sender';
import { applyGroupPolicies, loadPolicyLayers } from './policies';
import { completeRecentTurns } from './tools';
import { createKVMemeStore } from './meme-storage';
import { createKVVoiceAssetStore } from './voice-library';

export interface GroupConversationStore {
  getRecent(groupId: string, limit: number): Promise<ChatMessage[]>;
  append(groupId: string, entries: ChatMessage[]): Promise<void>;
  replace?(groupId: string, entries: ChatMessage[]): Promise<void>;
  clear?(groupId: string): Promise<void>;
  getState?(groupId: string): Promise<JsonObject>;
  setState?(groupId: string, state: JsonObject): Promise<void>;
  claimApproval?(scopeKey: string, approvalId: string): Promise<boolean>;
}

export type ChatbotStateConsistency = 'atomic-upsert' | 'eventual' | 'provider-defined' | 'durable-object';

export function chatbotCostConsistency(bindings: RuntimeBindings): string {
  if (bindings.API_METHOD === 'websocket' && bindings.PLATFORM === 'cloudflare') {
    return 'durable-object; check-and-charge-are-separate; concurrent-overage-possible';
  }
  if (bindings.DB) return 'd1-atomic-upsert; check-and-charge-are-separate; concurrent-overage-possible';
  if (bindings.PLATFORM === 'edgeone' && bindings.EDGEONE_BLOB) {
    return 'blob-provider-defined; concurrent-overage-possible';
  }
  if ((bindings.PLATFORM === 'edgeone' && bindings.EDGEONE_KV) ||
      (bindings.PLATFORM === 'esa' && (bindings.ESA_KV ?? bindings.KV)) ||
      bindings.KV) {
    return 'kv-eventual; concurrent-overage-possible';
  }
  return 'unavailable';
}

export interface GroupCostStore {
  readonly consistency: ChatbotStateConsistency;
  isWithinLimits(group: GroupRecord, at: number): Promise<boolean>;
  add(group: GroupRecord, amount: number, at: number): Promise<void>;
}

export interface StoredChatbotDependencies {
  conversationStore: GroupConversationStore;
  costStore: GroupCostStore;
  sendReply: ChatbotHandlerDependencies['sendReply'];
  sendMedia?: ChatbotHandlerDependencies['sendMedia'];
  scheduleWake?: ChatbotHandlerDependencies['scheduleWake'];
  listWakes?: ChatbotHandlerDependencies['listWakes'];
  cancelWake?: ChatbotHandlerDependencies['cancelWake'];
  memeStore?: ChatbotHandlerDependencies['memeStore'];
  voiceStore?: ChatbotHandlerDependencies['voiceStore'];
  reserveOutbound?: ChatbotHandlerDependencies['reserveOutbound'];
  fetch?: typeof fetch;
  random?: () => number;
  now?: () => number;
}

const CONTEXT_PREFIX = 'nonebotmaker:chatbot:context:';
const COST_PREFIX = 'nonebotmaker:chatbot:cost:';
const CHAT_STATE_RETENTION_SECONDS = 30 * 24 * 60 * 60;
const MAX_CONTEXT_ENTRIES = 1000;

function decodeContext(stored: string | null): ChatMessage[] {
  if (!stored) return [];
  const value = JSON.parse(stored) as ChatMessage[] | { entries: ChatMessage[]; expiresAt: number };
  if (Array.isArray(value)) return value;
  return value.expiresAt > Date.now() ? value.entries : [];
}

function encodeContext(entries: ChatMessage[]): string {
  return JSON.stringify({ entries: completeRecentTurns(entries, MAX_CONTEXT_ENTRIES), expiresAt: Date.now() + CHAT_STATE_RETENTION_SECONDS * 1000 });
}

interface CostState {
  dayKey: string;
  dailySpend: number;
  monthKey: string;
  monthlySpend: number;
  totalSpend: number;
}

interface CostRow {
  day_key: string;
  daily_spend: number;
  month_key: string;
  monthly_spend: number;
  total_spend: number;
}

function periods(at: number): { dayKey: string; monthKey: string } {
  const iso = new Date(at).toISOString();
  return { dayKey: iso.slice(0, 10), monthKey: iso.slice(0, 7) };
}

function storedCostState(value: string | null, at: number): CostState {
  const period = periods(at);
  if (!value) return { ...period, dailySpend: 0, monthlySpend: 0, totalSpend: 0 };
  const stored = JSON.parse(value) as Partial<CostState>;
  return {
    dayKey: period.dayKey,
    dailySpend: stored.dayKey === period.dayKey && Number.isFinite(stored.dailySpend) ? stored.dailySpend as number : 0,
    monthKey: period.monthKey,
    monthlySpend: stored.monthKey === period.monthKey && Number.isFinite(stored.monthlySpend) ? stored.monthlySpend as number : 0,
    totalSpend: Number.isFinite(stored.totalSpend) ? stored.totalSpend as number : 0,
  };
}

function currentCostState(row: CostRow | null, at: number): CostState {
  const period = periods(at);
  return {
    dayKey: period.dayKey,
    dailySpend: row?.day_key === period.dayKey ? row.daily_spend : 0,
    monthKey: period.monthKey,
    monthlySpend: row?.month_key === period.monthKey ? row.monthly_spend : 0,
    totalSpend: row?.total_spend ?? 0,
  };
}

function isWithinLimits(group: GroupRecord, spend: CostState): boolean {
  return !(
    (group.dailyCostLimit > 0 && spend.dailySpend >= group.dailyCostLimit) ||
    (group.monthlyCostLimit > 0 && spend.monthlySpend >= group.monthlyCostLimit) ||
    (group.totalCostLimit > 0 && spend.totalSpend >= group.totalCostLimit)
  );
}

function nextCostState(current: CostState, amount: number): CostState {
  return {
    ...current,
    dailySpend: current.dailySpend + amount,
    monthlySpend: current.monthlySpend + amount,
    totalSpend: current.totalSpend + amount,
  };
}

function encodeId(value: string): string {
  return encodeURIComponent(value);
}

function createKeyValueStores(
  get: (key: string) => Promise<string | null>,
  put: (key: string, value: string, expirationTtl?: number) => Promise<void>,
  consistency: Exclude<ChatbotStateConsistency, 'atomic-upsert' | 'durable-object'>,
): Pick<StoredChatbotDependencies, 'conversationStore' | 'costStore'> {
  return {
    conversationStore: {
      getRecent: async (groupId, limit) => {
        const stored = await get(`${CONTEXT_PREFIX}${encodeId(groupId)}`);
        return completeRecentTurns(decodeContext(stored), limit);
      },
      append: async (groupId, entries) => {
        const key = `${CONTEXT_PREFIX}${encodeId(groupId)}`;
        await put(key, encodeContext([...decodeContext(await get(key)), ...entries]), CHAT_STATE_RETENTION_SECONDS);
      },
      replace: async (groupId, entries) => put(`${CONTEXT_PREFIX}${encodeId(groupId)}`, encodeContext(entries), CHAT_STATE_RETENTION_SECONDS),
      clear: async (groupId) => put(`${CONTEXT_PREFIX}${encodeId(groupId)}`, encodeContext([]), CHAT_STATE_RETENTION_SECONDS),
      getState: async (groupId) => {
        const stored = await get(`${CONTEXT_PREFIX}state:${encodeId(groupId)}`);
        return stored ? JSON.parse(stored) as JsonObject : {};
      },
      setState: async (groupId, state) => put(`${CONTEXT_PREFIX}state:${encodeId(groupId)}`, JSON.stringify(state)),

    },
    costStore: {
      consistency,
      isWithinLimits: async (group, at) => {
        const state = storedCostState(await get(`${COST_PREFIX}${encodeId(group.id)}`), at);
        return isWithinLimits(group, state);
      },
      add: async (group, amount, at) => {
        const key = `${COST_PREFIX}${encodeId(group.id)}`;
        const current = storedCostState(await get(key), at);
        await put(key, JSON.stringify(nextCostState(current, amount)));
      },
    },
  };
}

function createD1ChatbotStores(db: D1DatabaseLike): Pick<StoredChatbotDependencies, 'conversationStore' | 'costStore'> {
  async function getValue(groupId: string): Promise<string | null> {
    const row = await db.prepare('SELECT value, updated_at FROM chatbot_group_context WHERE group_id = ? LIMIT 1')
      .bind(groupId).first<{ value: string; updated_at: number }>();
    return row?.value ?? null;
  }
  async function putValue(groupId: string, value: string): Promise<void> {
    await db.prepare('INSERT INTO chatbot_group_context (group_id, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(group_id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
      .bind(groupId, value, Date.now()).run();
  }
  const contextStore: GroupConversationStore = {
    getRecent: async (groupId, limit) => completeRecentTurns(decodeContext(await getValue(groupId)), limit),
    append: async (groupId, entries) => putValue(groupId, encodeContext([...decodeContext(await getValue(groupId)), ...entries])),
    replace: async (groupId, entries) => putValue(groupId, encodeContext(entries)),
    clear: async (groupId) => putValue(groupId, encodeContext([])),
    getState: async (groupId) => { const value = await getValue(`state:${groupId}`); return value ? JSON.parse(value) as JsonObject : {}; },
    setState: async (groupId, state) => putValue(`state:${groupId}`, JSON.stringify(state)),
    claimApproval: async (scopeKey, approvalId) => {
      const id = JSON.stringify([scopeKey, approvalId]);
      const row = await db.prepare('INSERT INTO records (kind, id, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(kind, id) DO NOTHING RETURNING id')
        .bind('chatbot-approval-claims-v1', id, '{}', new Date().toISOString()).first<{ id: string }>();
      return Boolean(row);
    },
  };
  const costStore: GroupCostStore = {
    consistency: 'atomic-upsert',
    isWithinLimits: async (group, at) => {
      const row = await db.prepare(
        'SELECT day_key, daily_spend, month_key, monthly_spend, total_spend FROM chatbot_group_costs WHERE group_id = ? LIMIT 1',
      ).bind(group.id).first<CostRow>();
      return isWithinLimits(group, currentCostState(row, at));
    },
    add: async (group, amount, at) => {
      const period = periods(at);
      await db.prepare(
        'INSERT INTO chatbot_group_costs (group_id, day_key, daily_spend, month_key, monthly_spend, total_spend) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(group_id) DO UPDATE SET daily_spend = CASE WHEN day_key = excluded.day_key THEN daily_spend + excluded.daily_spend ELSE excluded.daily_spend END, day_key = excluded.day_key, monthly_spend = CASE WHEN month_key = excluded.month_key THEN monthly_spend + excluded.monthly_spend ELSE excluded.monthly_spend END, month_key = excluded.month_key, total_spend = total_spend + excluded.total_spend',
      ).bind(group.id, period.dayKey, amount, period.monthKey, amount, amount).run();
    },
  };
  return { conversationStore: contextStore, costStore };
}

function createBlobChatbotStores(blob: EdgeOneBlobStoreLike): Pick<StoredChatbotDependencies, 'conversationStore' | 'costStore'> {
  const get = async (key: string) => {
    const value = await blob.get(key);
    return value === null ? null : typeof value === 'string' ? value : await value.text();
  };
  const put = async (key: string, value: string) => { await blob.put(key, value); };
  return createKeyValueStores(get, put, 'provider-defined');
}

/** 唤醒消息可能已超过被动回复窗口：先尝试被动回复，失败后改用主动消息。 */
function wakeAwareSendReply(sendReply: ChatbotHandlerDependencies['sendReply']): ChatbotHandlerDependencies['sendReply'] {
  return async (account, targetId, messageId, content, options) => {
    try {
      await sendReply(account, targetId, messageId, content, options);
    } catch (error) {
      if (!options?.proactive || account.protocol !== 'qq') throw error;
      await sendProactiveChatText(account, targetId, options.conversationType, content, options.seq);
    }
  };
}

export function createPersistentChatbotStores(
  bindings: RuntimeBindings,
): Pick<StoredChatbotDependencies, 'conversationStore' | 'costStore'> {  if (bindings.DB) return createD1ChatbotStores(bindings.DB);

  if (bindings.PLATFORM === 'edgeone') {
    const blob = bindings.EDGEONE_BLOB as EdgeOneBlobStoreLike | undefined;
    if (blob) return createBlobChatbotStores(blob);
    const kv = bindings.EDGEONE_KV as KVNamespaceLike | undefined;
    if (kv) return createKeyValueStores(
      (key) => kv.get(key),
      (key, value, expirationTtl) => kv.put(key, value, expirationTtl ? { expirationTtl } : undefined),
      'eventual',
    );
  }

  if (bindings.PLATFORM === 'esa') {
    const kv = (bindings.ESA_KV ?? bindings.KV) as KVNamespaceLike | undefined;
    if (kv) return createKeyValueStores(
      (key) => kv.get(key),
      (key, value, expirationTtl) => kv.put(key, value, expirationTtl ? { expirationTtl } : undefined),
      'eventual',
    );
  }

  if (bindings.KV) return createKeyValueStores(
    (key) => bindings.KV!.get(key),
    (key, value, expirationTtl) => bindings.KV!.put(key, value, expirationTtl ? { expirationTtl } : undefined),
    'eventual',
  );

  throw new Error(`Persistent chatbot state storage is not configured for ${bindings.PLATFORM ?? 'this platform'}. Configure DB, EDGEONE_BLOB/EDGEONE_KV, ESA_KV, or KV.`);
}

export function createStoredChatbotHandler(
  bindings: RuntimeBindings,
  services: StoredChatbotDependencies,
) {
  const records = createRepository(bindings);
  const conversationLogs: Pick<ConversationLogRepository, 'append'> | undefined = readBoolean(bindings.LOG_RECORD)
    ? createConversationLogRepository(bindings)
    : undefined;
  const dependencies: ChatbotHandlerDependencies = {
    findGroup: async (accountId, groupOpenId, conversationType = 'group') => {
      const recordsForAccount = await records.list('groups');
      const group = recordsForAccount.find((record) => record.accountId === accountId && matchesConversationId(record.externalId, groupOpenId) && (record.conversationType ?? 'group') === conversationType);
      if (!group) return null;
      const resolved = await decryptSecrets(group as JsonObject, bindings) as unknown as GroupRecord;
      const policies = await loadPolicyLayers(records, group);
      const account = await records.get('accounts', accountId);
      const plugin = account?.pluginId ? await records.get('plugins', String(account.pluginId)) : null;
      return applyGroupPolicies(resolved, policies, plugin?.config as JsonObject | undefined);
    },
    findProvider: async (providerId) => {
      const provider = await records.get('providers', providerId);
      if (!provider) return null;
      return await decryptSecrets(provider as JsonObject, bindings) as unknown as ProviderRecord;
    },
    findPrice: async (model, unit = 'tokens') => {
      const prices = await records.list('prices') as unknown as ModelPriceRecord[];
      return findModelPrice(prices.filter((price) => (price.unit ?? 'tokens') === unit), model) ?? null;
    },
    findLibrary: async (kind, id) => {
      const library = await records.get(kind, id);
      return library ? await decryptSecrets(library as JsonObject, bindings) as unknown as LibraryRecord : null;
    },
    findTool: async (id) => {
      const record = await records.get('tools', id);
      return record ? await decryptSecrets(record as JsonObject, bindings) as unknown as LibraryRecord : null;
    },
    listCommands: async () => (await records.list('commands')) as unknown as CommandRecord[],
    listExtensions: async () => (await records.list('extensions')) as unknown as ExtensionRecord[],
    runExtension: async (id, event) => {
      const record = await records.get('extensions', id);
      if (!record) throw new Error('Plugin extension was not found.');
      const extension = await decryptSecrets(record as JsonObject, bindings) as unknown as ExtensionRecord;
      return runExtension(extension, event, { fetch: services.fetch, loader: bindings.PLUGIN_LOADER as WorkerLoaderLike | undefined });
    },
    findWorkspaceMemories: async (accountId) => (await records.list('memories')).filter((record) => record.accountId === accountId) as unknown as ProjectMemoryRecord[],
    saveWorkspaceMemory: async (accountId, memory) => {
      const name = memory.name.normalize('NFKC').trim();
      const validType = ['user', 'feedback', 'project', 'reference'].includes(memory.type);
      if (!accountId || !/^[\p{L}\p{N}][\p{L}\p{N}_ .-]{0,63}$/u.test(name) || !validType || !memory.title.trim() || memory.title.length > 120 ||
          memory.desc.length > 500 || !memory.content.trim() || new TextEncoder().encode(memory.content).byteLength > 20_000 || !Number.isFinite(Date.parse(memory.time))) {
        throw new Error('Shared project memory fields are invalid or exceed their limits.');
      }
      const previous = (await records.list('memories')).find((record) => record.accountId === accountId && record.name === name);
      const now = new Date().toISOString();
      const record: StoredRecord = { id: previous?.id ?? crypto.randomUUID(), accountId, name, type: memory.type, title: memory.title.trim(), desc: memory.desc.slice(0, 500), content: memory.content, time: memory.time, createdAt: previous?.createdAt ?? now, updatedAt: now };
      await records.put('memories', record);
      return record as unknown as ProjectMemoryRecord;
    },
    deleteWorkspaceMemory: async (accountId, name) => {
      const record = (await records.list('memories')).find((item) => item.accountId === accountId && item.name === name);
      if (!record) return false;
      await records.delete('memories', record.id);
      return true;
    },
    getRecentContext: (groupId, limit) => services.conversationStore.getRecent(groupId, limit),
    appendContext: (groupId, entries) => services.conversationStore.append(groupId, entries),
    replaceContext: services.conversationStore.replace?.bind(services.conversationStore),
    clearContext: services.conversationStore.clear?.bind(services.conversationStore),
    getState: services.conversationStore.getState?.bind(services.conversationStore),
    setState: services.conversationStore.setState?.bind(services.conversationStore),
    conversationMemories: bindings.DB ? createConversationMemoryRepository(bindings) : undefined,
    claimApproval: services.conversationStore.claimApproval?.bind(services.conversationStore),
    scheduleWake: services.scheduleWake,
    listWakes: services.listWakes,
    cancelWake: services.cancelWake,
    memeStore: services.memeStore ?? createKVMemeStore(bindings) ?? undefined,
    voiceStore: services.voiceStore ?? createKVVoiceAssetStore(bindings) ?? undefined,
    reserveOutbound: services.reserveOutbound,
    isWithinCostLimits: (group, at) => services.costStore.isWithinLimits(group, at),
    recordGroupCost: (group, amount, at) => services.costStore.add(group, amount, at),
    ...(conversationLogs ? { conversationLogs } : {}),
    logRecord: bindings.LOG_RECORD,
    sendReply: wakeAwareSendReply(services.sendReply),
    sendMedia: services.sendMedia,
    fetch: services.fetch,
    random: services.random,
    now: services.now,
  };
  const handler = createChatbotHandler(dependencies);
  const runtime = new PluginRuntime({ sessions: bindings.DB ? createD1MatcherSessionStore(bindings) : undefined, now: services.now });
  for (const protocol of new Set(['qq', ...chatProtocols().map((entry) => entry.id)])) {
    runtime.registerAdapter({ platform: protocol, normalizeEvent: (_bot, input) => {
      if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
      const value = input as { account?: ChatAccountContext; message?: ChatPlatformMessage };
      const message = value.message;
      if (!value.account || !message || typeof message.accountId !== 'string' || typeof message.groupId !== 'string' || typeof message.userId !== 'string') return null;
      return { type: 'message', platform: value.account.protocol, botId: message.accountId, sessionId: JSON.stringify([message.conversationType ?? 'group', message.groupId]), userId: message.userId, message, payload: { account: value.account } };
    } });
  }
  runtime.register({ id: CHATBOT_PLUGIN_TYPE, matchers: [{ id: 'message', type: 'message', priority: 20, handlers: [async (context) => {
    const account = (context.event.payload as { account: ChatAccountContext }).account;
    await handler(account, context.event.message as ChatPlatformMessage);
  }] }] });
  return async (account: ChatAccountContext, message: ChatPlatformMessage): Promise<void> => {
    const bot = { id: account.account.id, platform: account.protocol, send: async (event: import('../dispatcher').RuntimeEvent, text: string) => services.sendReply(account, event.message!.groupId, event.message!.id, text, { seq: 1, conversationType: event.message?.conversationType ?? 'group', ...(event.message?.replyToken ? { replyToken: event.message.replyToken } : {}) }) };
    const result = await runtime.dispatchAdapterEvent(bot, { account, message });
    if (result.errors.length) throw result.errors[0].error;
  };
}
