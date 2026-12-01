import { describe, expect, it, vi } from 'vitest';
import type { RuntimeBindings } from '../../shared/types';

const cleanup = vi.hoisted(() => ({
  purgeExpiredLogs: vi.fn(async () => 3),
  purgeExpiredMemories: vi.fn(async () => 2),
  runDueSchedules: vi.fn(async () => []),
  runDueChatJobs: vi.fn(async () => ({ claimed: 0, completed: 0, failed: 0 })),
  processChatQueueMessage: vi.fn(async () => 'done'),
}));
vi.mock('../../server/storage/log-retention', () => ({ purgeExpiredLogs: cleanup.purgeExpiredLogs }));
vi.mock('../../server/storage/conversation-memory-repository', () => ({ createConversationMemoryRepository: () => ({ purgeExpired: cleanup.purgeExpiredMemories }) }));
vi.mock('../../server/automation/schedules', () => ({ runDueSchedules: cleanup.runDueSchedules }));
vi.mock('../../server/chat-jobs-runner', () => ({ runDueChatJobs: cleanup.runDueChatJobs, processChatQueueMessage: cleanup.processChatQueueMessage }));

import worker from './worker';

describe('Cloudflare Worker routing', () => {
  it('keeps health and management reachable when gateway maintenance fails', async () => {
    const statement = { bind: vi.fn(), all: vi.fn(async () => ({ results: [{ value: JSON.stringify({ id: 'broken-account', protocol: 'qq' }) }] })) };
    statement.bind.mockImplementation(() => statement);
    const bindings = { DB: { prepare: () => statement }, QQ_GATEWAY_SESSIONS: { idFromName: (name: string) => name, get: () => ({ fetch: async () => new Response('unavailable', { status: 503 }) }) } } as unknown as RuntimeBindings;
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const response = await worker.fetch(new Request('https://example.test/api/health'), bindings);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ ok: true });
    } finally { error.mockRestore(); }
  });

  it('routes API and QQ webhook requests to the application, and pages to assets', async () => {
    const assets = { fetch: vi.fn(async () => new Response('asset')) };
    const bindings = { ASSETS: assets } as unknown as RuntimeBindings;

    const health = await worker.fetch(new Request('https://example.test/api/health'), bindings);
    const webhook = await worker.fetch(new Request('https://example.test/webhook/qq', { method: 'POST' }), bindings);
    const setup = await worker.fetch(new Request('https://example.test/setup'), bindings);

    expect(await health.json()).toMatchObject({ ok: true });
    expect(webhook.status).toBe(401);
    expect(await setup.text()).toBe('asset');
    expect(assets.fetch).toHaveBeenCalledOnce();
  });
});

describe('Cloudflare scheduled cleanup', () => {
  it('passes the scheduled timestamp to physical log and memory cleanup', () => {
    const scheduledTime = 1_800_000_000_000;
    const bindings = { DB: {} } as RuntimeBindings;
    const waitUntil = vi.fn((_promise: Promise<unknown>) => undefined);

    worker.scheduled({ scheduledTime }, bindings, { waitUntil });

    expect(cleanup.purgeExpiredLogs).toHaveBeenCalledWith(
      { ...bindings, PLATFORM: 'cloudflare' },
      scheduledTime,
    );
    expect(cleanup.purgeExpiredMemories).toHaveBeenCalledWith(scheduledTime);
    expect(cleanup.runDueSchedules).toHaveBeenCalledWith(
      { ...bindings, PLATFORM: 'cloudflare' },
      scheduledTime,
    );
    expect(cleanup.runDueChatJobs).toHaveBeenCalledWith(
      { ...bindings, PLATFORM: 'cloudflare' },
      scheduledTime,
    );
    expect(waitUntil).toHaveBeenCalledTimes(4);
  });

  it('runs the queue consumer and acknowledges successful messages', async () => {
    const ack = vi.fn();
    const retry = vi.fn();
    const bindings = { DB: {} } as RuntimeBindings;

    await worker.queue(
      { queue: 'nonebots-chat', messages: [{ body: { kind: 'turn', jobId: 'turn:a:1' }, ack, retry }] },
      bindings,
    );

    expect(cleanup.processChatQueueMessage).toHaveBeenCalledWith(
      { ...bindings, PLATFORM: 'cloudflare' },
      { kind: 'turn', jobId: 'turn:a:1' },
    );
    expect(ack).toHaveBeenCalledOnce();
    expect(retry).not.toHaveBeenCalled();
  });
});
