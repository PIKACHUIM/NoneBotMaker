import { readFileSync } from 'node:fs';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { D1DatabaseLike, D1StatementLike, RuntimeBindings } from '../../../shared/types';
import type { QQAccountContext, QQGroupMessage } from './types';
import { signWebhookChallenge } from './signature';
import { createQQWebhookRouter } from './webhook';
import { invalidateRuntimeSettings } from '../../runtime-settings';

const sqliteModule = await import('node:sqlite').catch(() => null);
const DatabaseSyncConstructor = sqliteModule?.DatabaseSync;

function d1Adapter(database: DatabaseSync): D1DatabaseLike {
  return {
    prepare(query: string): D1StatementLike {
      const statement = database.prepare(query);
      let values: SQLInputValue[] = [];
      return {
        bind(...bound: unknown[]) { values = bound as SQLInputValue[]; return this; },
        async first<T>() { return (statement.get(...values) as T | undefined) ?? null; },
        async all<T>() { return { results: statement.all(...values) as T[] }; },
        async run() { return { meta: { changes: Number(statement.run(...values).changes) } }; },
      };
    },
  };
}

function transportDb(transport: 'do' | 'queue' | 'cron') {
  const database = new DatabaseSyncConstructor!(':memory:');
  database.exec('CREATE TABLE records (kind TEXT NOT NULL, id TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (kind, id))');
  database.exec(readFileSync('migrations/0008_chat_jobs.sql', 'utf8'));
  database.prepare("INSERT INTO records (kind, id, value, updated_at) VALUES ('settings', 'runtime', ?, '')")
    .run(JSON.stringify({ messageTransport: transport }));
  return { database, db: d1Adapter(database) };
}

beforeEach(() => { invalidateRuntimeSettings(); });

const account: QQAccountContext = {
  appId: '11111111',
  protocol: 'qq',
  credentials: {},
  botSecret: 'DG5g3B4j9X2KOErG',
  clientSecret: 'client-secret',
  pluginEnabled: true,
  account: {
    id: 'account-1',
    pluginId: 'plugin-1',
    protocol: 'qq',
    name: 'QQ Bot',
    enabled: true,
    credentials: {},
    config: {},
    createdAt: '',
    updatedAt: '',
  },
};

describe('QQ webhook', () => {
  it('signs the official callback challenge using the Bot Secret seed', async () => {
    const signature = await signWebhookChallenge('DG5g3B4j9X2KOErG', '1725442341', 'Arq0D5A61EgUu4OxUvOp');
    expect(signature).toBe(
      '87befc99c42c651b3aac0278e71ada338433ae26fcb24307bdc5ad38c1adc2d01bcfcadc0842edac85e85205028a1132afe09280305f13aa6909ffc2d652c706',
    );
  });

  it('returns the signed plain_token challenge response', async () => {
    const router = createQQWebhookRouter({
      resolveAccount: async () => account,
      handleMessage: vi.fn(async () => undefined),
    });
    const response = await router.request('/webhook/qq', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-Bot-Appid': account.appId },
      body: JSON.stringify({ op: 13, d: { event_ts: '1725442341', plain_token: 'Arq0D5A61EgUu4OxUvOp' } }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      plain_token: 'Arq0D5A61EgUu4OxUvOp',
      signature:
        '87befc99c42c651b3aac0278e71ada338433ae26fcb24307bdc5ad38c1adc2d01bcfcadc0842edac85e85205028a1132afe09280305f13aa6909ffc2d652c706',
    });
  });

  it('does not expose the challenge signer as an arbitrary JSON signing oracle', async () => {
    const router = createQQWebhookRouter({ resolveAccount: async () => account, handleMessage: vi.fn(async () => undefined) });
    const response = await router.request('/webhook/qq', { method: 'POST', headers: { 'content-type': 'application/json', 'X-Bot-Appid': account.appId }, body: JSON.stringify({ op: 13, d: { event_ts: '1725442341', plain_token: '{"op":0,"d":{}}' } }) });
    expect(response.status).toBe(400);
  });

  it('rejects websocket mode on non-Cloudflare platforms', async () => {
    const resolveAccount = vi.fn(async () => account);
    const router = createQQWebhookRouter({
      resolveAccount,
      handleMessage: vi.fn(async () => undefined),
    });
    const response = await router.request(
      '/webhook/qq',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
      { API_METHOD: 'websocket', PLATFORM: 'edgeone' },
    );

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'websocket_unsupported' });
    expect(resolveAccount).not.toHaveBeenCalled();
  });

  it('requires a valid Ed25519 signature before dispatching an event', async () => {
    const handleMessage = vi.fn(async (_account: QQAccountContext, _message: QQGroupMessage) => undefined);
    const router = createQQWebhookRouter({ resolveAccount: async () => account, handleMessage, now: () => 1725442341000 });
    const body = JSON.stringify({
      op: 0,
      id: 'event-1',
      t: 'GROUP_AT_MESSAGE_CREATE',
      d: {
        id: 'message-1',
        group_openid: 'group-1',
        content: 'hello',
        author: { member_openid: 'member-1', username: 'Member' },
      },
    });
    const timestamp = '1725442341';
    const signature = await signWebhookChallenge(account.botSecret!, timestamp, body);
    const headers = {
      'content-type': 'application/json',
      'X-Bot-Appid': account.appId,
      'X-Signature-Timestamp': timestamp,
      'X-Signature-Ed25519': signature,
    };

    const accepted = await router.request('/webhook/qq', { method: 'POST', headers, body });
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual({ op: 12 });
    expect(handleMessage).toHaveBeenCalledWith(
      account,
      expect.objectContaining({ groupId: 'group-1', userId: 'member-1', mentionsBot: true }),
      {},
    );

    const rejected = await router.request('/webhook/qq', { method: 'POST', headers, body: `${body} ` });
    expect(rejected.status).toBe(401);
    expect(handleMessage).toHaveBeenCalledOnce();
    const duplicate = await router.request('/webhook/qq', { method: 'POST', headers, body });
    expect(duplicate.status).toBe(200);
    expect(handleMessage).toHaveBeenCalledOnce();
  });

  it('rejects stale signed callbacks and fails closed when durable enqueue fails', async () => {
    const appSecret = 'canonical-secret';
    const handleMessage = vi.fn(async () => undefined);
    const router = createQQWebhookRouter({ resolveAccount: async () => ({ ...account, appSecret }), handleMessage, now: () => 2_000_000 });
    const body = JSON.stringify({ op: 0, t: 'C2C_MESSAGE_CREATE', id: 'e', d: { id: 'm', author: { user_openid: 'user' }, content: 'hello' } });
    const makeHeaders = async (timestamp: string) => ({ 'content-type': 'application/json', 'X-Bot-Appid': account.appId, 'X-Signature-Timestamp': timestamp, 'X-Signature-Ed25519': await signWebhookChallenge(appSecret, timestamp, body) });
    expect((await router.request('/webhook/qq', { method: 'POST', headers: await makeHeaders('1000'), body })).status).toBe(401);
    const fetch = vi.fn(async () => new Response(null, { status: 503 }));
    const bindings = { PLATFORM: 'cloudflare', QQ_GATEWAY_SESSIONS: { idFromName: (name: string) => name, get: () => ({ fetch }) } };
    expect((await router.request('/webhook/qq', { method: 'POST', headers: await makeHeaders('2000'), body }, bindings)).status).toBe(503);
    expect(handleMessage).not.toHaveBeenCalled();
    fetch.mockImplementation(async () => Response.json({ queued: true }, { status: 202 }));
    const response = await router.request('/webhook/qq', { method: 'POST', headers: await makeHeaders('2000'), body }, bindings);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ op: 12 });
    expect(handleMessage).not.toHaveBeenCalled();
  });

  it('processes inline when the Durable Object spending cap blocks the queue', async () => {
    const appSecret = 'canonical-secret';
    const handleMessage = vi.fn(async () => undefined);
    const router = createQQWebhookRouter({ resolveAccount: async () => ({ ...account, appSecret }), handleMessage, now: () => 2_000_000 });
    const body = JSON.stringify({ op: 0, t: 'C2C_MESSAGE_CREATE', id: 'e', d: { id: 'm', author: { user_openid: 'user' }, content: 'hello' } });
    const headers = {
      'content-type': 'application/json', 'X-Bot-Appid': account.appId,
      'X-Signature-Timestamp': '2000', 'X-Signature-Ed25519': await signWebhookChallenge(appSecret, '2000', body),
    };
    const fetch = vi.fn(async () => new Response("Exceeded the account's spending cap for Durable Objects.", { status: 500 }));
    const bindings = { PLATFORM: 'cloudflare', QQ_GATEWAY_SESSIONS: { idFromName: (name: string) => name, get: () => ({ fetch }) } };
    const response = await router.request('/webhook/qq', { method: 'POST', headers, body }, bindings);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ op: 12 });
    expect(handleMessage).toHaveBeenCalledOnce();
  });

  it('enqueues to Cloudflare Queues when the transport setting is queue', async () => {
    const { database, db } = transportDb('queue');
    const send = vi.fn(async () => undefined);
    const handleMessage = vi.fn(async () => undefined);
    const bindings = { PLATFORM: 'cloudflare', DB: db, MESSAGE_QUEUE: { send } } as unknown as RuntimeBindings;
    const response = await dispatchSigned(createQQWebhookRouter({ resolveAccount: async () => ({ ...account, appSecret: 'canonical-secret' }), handleMessage }), bindings);
    expect(response.status).toBe(200);
    expect(send).toHaveBeenCalledWith({ kind: 'turn', jobId: 'turn:account-1:e' }, { delaySeconds: 0 });
    expect(handleMessage).not.toHaveBeenCalled();
    expect(database.prepare('SELECT status, kind FROM chat_jobs WHERE id = ?').get('turn:account-1:e')).toEqual({ status: 'pending', kind: 'turn' });
  });

  it('keeps the D1 job for Cron when the queue producer fails', async () => {
    const { database, db } = transportDb('queue');
    const send = vi.fn(async () => { throw new Error('queue unavailable'); });
    const bindings = { PLATFORM: 'cloudflare', DB: db, MESSAGE_QUEUE: { send } } as unknown as RuntimeBindings;
    const response = await dispatchSigned(createQQWebhookRouter({ resolveAccount: async () => ({ ...account, appSecret: 'canonical-secret' }), handleMessage: vi.fn() }), bindings);
    expect(response.status).toBe(200);
    expect(database.prepare('SELECT status FROM chat_jobs WHERE id = ?').get('turn:account-1:e')).toEqual({ status: 'pending' });
    expect(JSON.parse(String((database.prepare("SELECT value FROM records WHERE kind = 'qq-webhook'").get() as { value: string }).value))).toMatchObject({ transport: 'cron' });
  });

  it('stores a D1 job without a queue binding when the transport is cron', async () => {
    const { database, db } = transportDb('cron');
    const send = vi.fn(async () => undefined);
    const bindings = { PLATFORM: 'cloudflare', DB: db, MESSAGE_QUEUE: { send } } as unknown as RuntimeBindings;
    const response = await dispatchSigned(createQQWebhookRouter({ resolveAccount: async () => ({ ...account, appSecret: 'canonical-secret' }), handleMessage: vi.fn() }), bindings);
    expect(response.status).toBe(200);
    expect(send).not.toHaveBeenCalled();
    expect(database.prepare('SELECT status FROM chat_jobs WHERE id = ?').get('turn:account-1:e')).toEqual({ status: 'pending' });
  });

  it('falls back from a capped Durable Object to D1 plus Queue', async () => {
    const { database, db } = transportDb('do');
    const send = vi.fn(async () => undefined);
    const fetch = vi.fn(async () => new Response("Exceeded the account's spending cap for Durable Objects.", { status: 500 }));
    const bindings = {
      PLATFORM: 'cloudflare', DB: db, MESSAGE_QUEUE: { send },
      QQ_GATEWAY_SESSIONS: { idFromName: (name: string) => name, get: () => ({ fetch }) },
    } as unknown as RuntimeBindings;
    const response = await dispatchSigned(createQQWebhookRouter({ resolveAccount: async () => ({ ...account, appSecret: 'canonical-secret' }), handleMessage: vi.fn() }), bindings);
    expect(response.status).toBe(200);
    expect(send).toHaveBeenCalledWith({ kind: 'turn', jobId: 'turn:account-1:e' }, { delaySeconds: 0 });
    expect(database.prepare('SELECT status FROM chat_jobs WHERE id = ?').get('turn:account-1:e')).toEqual({ status: 'pending' });
  });

  async function dispatchSigned(router: ReturnType<typeof createQQWebhookRouter>, bindings: RuntimeBindings): Promise<Response> {
    const body = JSON.stringify({ op: 0, t: 'C2C_MESSAGE_CREATE', id: 'e', d: { id: 'm', author: { user_openid: 'user' }, content: 'hello' } });
    const timestamp = String(Math.floor(Date.now() / 1000));
    return router.request('/webhook/qq', {
      method: 'POST',
      headers: {
        'content-type': 'application/json', 'X-Bot-Appid': account.appId,
        'X-Signature-Timestamp': timestamp, 'X-Signature-Ed25519': await signWebhookChallenge('canonical-secret', timestamp, body),
      },
      body,
    }, bindings);
  }
});
