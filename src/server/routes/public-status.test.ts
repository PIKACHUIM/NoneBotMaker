import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { D1DatabaseLike, D1StatementLike, RuntimeBindings } from '../../shared/types';
import { createSessionToken, SESSION_COOKIE } from '../auth';
import { invalidateRuntimeSettings } from '../runtime-settings';
import { D1ConversationLogRepository } from '../storage/conversation-log-repository';
import { D1Repository } from '../storage/d1-repository';
import { initializeD1Setup } from '../storage/d1-setup';
import { createApiRouter } from './index';
import { resetPublicStatusCache } from './public-status';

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
        async run() { statement.run(...values); return { success: true }; },
      };
    },
  };
}

afterEach(() => {
  invalidateRuntimeSettings();
  resetPublicStatusCache();
});

describe('public status page', () => {
  it.skipIf(!DatabaseSyncConstructor)('is off by default, toggled by an admin, and never exposes names, IDs, secrets or content', async () => {
    const database = new DatabaseSyncConstructor!(':memory:');
    try {
      const db = d1Adapter(database);
      await initializeD1Setup(db);
      const bindings = { DB: db, SYS_SECRET: 'status-secret', LOG_RECORD: 'true', PLATFORM: 'cloudflare' } as RuntimeBindings;
      const at = new Date().toISOString();
      const records = new D1Repository(db);
      await records.put('accounts', { id: 'account-secret-id', name: 'Secret Bot Name', protocol: 'qq', enabled: true, credentials: { appSecret: 'sk-account' }, createdAt: at, updatedAt: at });
      await records.put('groups', { id: 'group-secret-id', accountId: 'account-secret-id', externalId: 'openid-secret', name: 'Private Group', enabled: true, createdAt: at, updatedAt: at });
      await records.put('providers', { id: 'provider-1', name: 'Hidden Provider', baseUrl: 'https://internal.example.com/v1', apiKey: 'sk-provider', enabled: false, models: [], createdAt: at, updatedAt: at });
      const now = Date.now();
      const base = { accountId: 'account-secret-id', groupId: 'group-secret-id', groupExternalId: 'openid-secret', userId: 'user-secret', expiresAt: now + 86_400_000 };
      await new D1ConversationLogRepository(db).append([
        { ...base, id: 'in-1', direction: 'in', content: 'private message text', createdAt: now - 1000 },
        { ...base, id: 'out-1', direction: 'out', content: 'private reply text', status: 'sent', createdAt: now - 500 },
      ]);
      const router = createApiRouter();

      const disabled = await router.request('/public/status', {}, bindings);
      expect(disabled.status).toBe(404);

      const anonymousToggle = await router.request('/settings/runtime', {
        method: 'PUT', headers: { Origin: 'http://localhost', 'Content-Type': 'application/json' }, body: JSON.stringify({ statusPage: true }),
      }, bindings);
      expect(anonymousToggle.status).toBe(401);

      const cookie = `${SESSION_COOKIE}=${await createSessionToken(bindings)}`;
      const enabled = await router.request('/settings/runtime', {
        method: 'PUT', headers: { Origin: 'http://localhost', Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ statusPage: true }),
      }, bindings);
      expect(enabled.status).toBe(200);
      expect(await enabled.json()).toEqual({ data: { apiMethod: 'webhook', messageTransport: 'do', queueAvailable: false, statusPage: true } });

      const settings = await router.request('/settings/runtime', { headers: { Cookie: cookie } }, bindings);
      expect((await settings.json() as { data: { statusPage: boolean } }).data.statusPage).toBe(true);

      const response = await router.request('/public/status', {}, bindings);
      expect(response.status).toBe(200);
      const text = await response.text();
      for (const secret of ['account-secret-id', 'Secret Bot Name', 'sk-account', 'group-secret-id', 'openid-secret', 'Private Group', 'Hidden Provider', 'internal.example.com', 'sk-provider', 'user-secret', 'private message text', 'private reply text']) {
        expect(text).not.toContain(secret);
      }
      const { data } = JSON.parse(text) as { data: Record<string, any> };
      expect(data.status).toBe('operational');
      expect(data.storage.ok).toBe(true);
      expect(data.accounts).toEqual({ total: 1, enabled: 1, protocols: [{ protocol: 'qq', total: 1, enabled: 1 }] });
      expect(data.conversations).toEqual({ total: 1, enabled: 1 });
      expect(data.providers).toEqual({ total: 1, enabled: 0 });
      expect(data.activity).toMatchObject({ logging: true, messagesIn: 1, repliesOut: 1, errors: 0 });
      expect(data.activity.hours).toHaveLength(24);

      await router.request('/settings/runtime', {
        method: 'PUT', headers: { Origin: 'http://localhost', Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ statusPage: false }),
      }, bindings);
      expect((await router.request('/public/status', {}, bindings)).status).toBe(404);
    } finally {
      database.close();
    }
  });

  it('rejects a non-boolean toggle', async () => {
    const bindings = { SYS_SECRET: 'status-secret' } as RuntimeBindings;
    const cookie = `${SESSION_COOKIE}=${await createSessionToken(bindings)}`;
    const response = await createApiRouter().request('/settings/runtime', {
      method: 'PUT', headers: { Origin: 'http://localhost', Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ statusPage: 'yes' }),
    }, bindings);
    expect(response.status).toBe(400);
  });
});
