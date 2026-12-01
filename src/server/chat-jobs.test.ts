import { readFileSync } from 'node:fs';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { D1DatabaseLike, D1StatementLike } from '../shared/types';
import {
  cancelWakeJob,
  claimChatJob,
  claimDueChatJobs,
  completeChatJob,
  createChatJob,
  failChatJob,
  listWakeJobs,
  reclaimStaleChatJobs,
  releaseChatJob,
} from './chat-jobs';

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

function setup() {
  const database = new DatabaseSyncConstructor!(':memory:');
  database.exec(readFileSync('migrations/0008_chat_jobs.sql', 'utf8'));
  return { database, db: d1Adapter(database) };
}

describe.skipIf(!DatabaseSyncConstructor)('chat job store', () => {
  it('deduplicates turns by id and claims each job exactly once', async () => {
    const { db } = setup();
    const input = { id: 'turn:a:1', kind: 'turn' as const, accountId: 'a', groupId: 'g', dueAt: 1000, payload: '{}' };
    expect(await createChatJob(db, input, 1000)).toBe(true);
    expect(await createChatJob(db, input, 1000)).toBe(false);

    const claimed = await claimChatJob(db, 'turn:a:1', 1000);
    expect(claimed).toMatchObject({ id: 'turn:a:1', status: 'running', attempts: 1 });
    expect(await claimChatJob(db, 'turn:a:1', 1000)).toBeNull();

    await completeChatJob(db, 'turn:a:1', 1000);
    expect(await claimChatJob(db, 'turn:a:1', 1000)).toBeNull();
  });

  it('claims only due jobs and retries failures until the attempt limit', async () => {
    const { db } = setup();
    await createChatJob(db, { id: 'due', kind: 'turn', accountId: 'a', groupId: 'g', dueAt: 100, payload: '{}' }, 0);
    await createChatJob(db, { id: 'later', kind: 'turn', accountId: 'a', groupId: 'g', dueAt: 500_000, payload: '{}' }, 0);

    const first = (await claimDueChatJobs(db, 1000))[0];
    expect(first).toMatchObject({ id: 'due', attempts: 1 });
    expect(await failChatJob(db, 'due', 1000)).toBe(true);
    expect((await claimDueChatJobs(db, 1000)).map((job) => job.id)).toEqual([]);

    let attempts = first.attempts;
    for (let i = 0; i < 6; i += 1) {
      const at = 20_000 + i * 10_000;
      const jobs = await claimDueChatJobs(db, at);
      if (!jobs.length) break;
      attempts = jobs[0].attempts;
      if (!(await failChatJob(db, 'due', at))) break;
    }
    expect(attempts).toBe(5);
    expect((await claimDueChatJobs(db, 20_000)).map((job) => job.id)).toEqual([]);
    expect((await claimDueChatJobs(db, 600_000)).map((job) => job.id)).toEqual(['later']);
  });

  it('marks non-retryable failures as failed immediately', async () => {
    const { db } = setup();
    await createChatJob(db, { id: 'terminal', kind: 'turn', accountId: 'a', groupId: 'g', dueAt: 0, payload: '{}' }, 0);
    expect(await claimChatJob(db, 'terminal', 1000)).toMatchObject({ attempts: 1 });
    expect(await failChatJob(db, 'terminal', 1000, 5, false)).toBe(false);
    expect(await claimChatJob(db, 'terminal', 1000)).toBeNull();
    expect((await claimDueChatJobs(db, 10_000_000)).map((job) => job.id)).toEqual([]);
  });

  it('releases early wake deliveries and reclaims stale running jobs', async () => {
    const { db, database } = setup();
    await createChatJob(db, { id: 'wake', kind: 'wake', accountId: 'a', groupId: 'g', dueAt: 60_000, payload: JSON.stringify({ message: {}, reason: 'poll' }) }, 0);
    const early = await claimChatJob(db, 'wake', 1000);
    expect(early?.dueAt).toBe(60_000);
    await releaseChatJob(db, 'wake', 60_000, 1000);
    expect((await listWakeJobs(db, 'a', 'g'))[0]).toMatchObject({ id: 'wake', dueAt: 60_000, reason: 'poll' });

    const running = await claimChatJob(db, 'wake', 2000);
    expect(running?.status).toBe('running');
    database.prepare("UPDATE chat_jobs SET updated_at = 0 WHERE id = 'wake'").run();
    await reclaimStaleChatJobs(db, 3_000_000);
    expect((await listWakeJobs(db, 'a', 'g')).map((job) => job.id)).toEqual(['wake']);

    expect(await cancelWakeJob(db, 'a', 'g', 'wake')).toBe(true);
    expect(await listWakeJobs(db, 'a', 'g')).toEqual([]);
    expect(await cancelWakeJob(db, 'a', 'g', 'wake')).toBe(false);
  });
});
