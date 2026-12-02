import { describe, expect, it, vi } from 'vitest';
import type { ProviderRecord } from '../../../shared/types';
import { createMiniMaxV2Task, generateVideo, pollMiniMaxV2Task, videoApiUrl, videoCostFor, VideoGenerationAttemptError, type VideoGenerationRequest } from './video-generation';

const mp4 = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0]);
const provider: ProviderRecord = {
  id: 'video-provider', name: 'MiniMax', baseUrl: 'https://api.minimax.io', apiKey: 'private-key',
  enabled: true, models: ['MiniMax-H3'], createdAt: '', updatedAt: '',
};
const request: VideoGenerationRequest = {
  model: 'MiniMax-H3', prompt: 'a slow camera pan over a lake', duration: 6,
  resolution: '768P', protocol: 'minimax', fallbackCostPerSecond: 0.2,
};
const dns = () => Response.json({ Status: 0, Answer: [{ type: 1, data: '8.8.8.8' }] });
const json = (value: unknown) => Response.json(value);

describe('video generation', () => {
  it('runs the MiniMax create, poll and file-retrieve flow and prices per second', async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('cloudflare-dns.com')) return dns();
      if (url === 'https://api.minimax.io/v1/video_generation') return json({ task_id: 'task-1', base_resp: { status_code: 0 } });
      if (url.startsWith('https://api.minimax.io/v1/query/video_generation?')) return json({ status: 'Success', file_id: 'file-1' });
      if (url.startsWith('https://api.minimax.io/v1/files/retrieve?')) return json({ file: { download_url: 'https://cdn.example.com/out.mp4' } });
      if (url === 'https://cdn.example.com/out.mp4') return new Response(mp4, { headers: { 'content-type': 'video/mp4' } });
      throw new Error(`Unexpected URL ${url}`);
    });
    const result = await generateVideo(provider, request, { id: 'h3', videoCostPerSecond: 0.08, videoCostPerSecondHd: 0.13 }, fetchImpl, { pollIntervalMs: 0, maxPolls: 2 });
    expect(result).toMatchObject({ bytes: mp4, contentType: 'video/mp4', duration: 6, resolution: '768P', cost: 0.48, pricingSource: 'price', estimated: false, priceId: 'h3' });
    expect(calls.some((url) => url.includes('/v1/query/video_generation?'))).toBe(true);
    expect(calls.some((url) => url.includes('/v1/files/retrieve?'))).toBe(true);
    const create = fetchImpl.mock.calls.find(([url]) => String(url).endsWith('/v1/video_generation'));
    expect(JSON.parse(String(create?.[1]?.body))).toMatchObject({ model: 'MiniMax-H3', duration: 6, resolution: '768P' });
  });

  it('runs the MiniMax V2 content flow from a /v1 base URL and downloads content.url', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('cloudflare-dns.com')) return dns();
      if (url === 'https://video.example/v2/video_generation') {
        expect(JSON.parse(String(init?.body))).toMatchObject({
          model: 'MiniMax-H3',
          content: [{ type: 'text', text: request.prompt }],
          duration: 6,
          resolution: '768P',
          ratio: '16:9',
        });
        return json({ task_id: 'v2-task' });
      }
      if (url === 'https://video.example/v2/query/video_generation/v2-task') return json({
        task: { id: 'v2-task', status: 'succeeded', content: { url: 'https://cdn.example.com/v2.mp4' } },
      });
      if (url === 'https://cdn.example.com/v2.mp4') return new Response(mp4, { headers: { 'content-type': 'video/mp4' } });
      throw new Error(`Unexpected URL ${url}`);
    });
    const result = await generateVideo({ ...provider, baseUrl: 'https://video.example/v1', models: ['MiniMax-H3'] },
      { ...request, protocol: 'minimax-v2' }, null, fetchImpl, { pollIntervalMs: 0, maxPolls: 2 });
    expect(result).toMatchObject({ bytes: mp4, protocol: 'minimax-v2', model: 'MiniMax-H3' });
  });

  it('falls back to the authenticated MiniMax V2 content endpoint when no public URL is returned', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('cloudflare-dns.com')) return dns();
      if (url === 'https://video.example/v2/video_generation') return json({ task_id: 'v2-task' });
      if (url === 'https://video.example/v2/query/video_generation/v2-task') return json({ task: { status: 'succeeded' } });
      if (url === 'https://video.example/v2/video_generation/v2-task/content') {
        expect((init?.headers as Record<string, string>).authorization).toBe('Bearer private-key');
        return new Response(mp4, { headers: { 'content-type': 'video/mp4' } });
      }
      throw new Error(`Unexpected URL ${url}`);
    });
    const result = await generateVideo({ ...provider, baseUrl: 'https://video.example/v1', models: ['MiniMax-H3'] },
      { ...request, protocol: 'minimax-v2' }, null, fetchImpl, { pollIntervalMs: 0, maxPolls: 2 });
    expect(result.bytes).toEqual(mp4);
  });

  it('creates MiniMax V2 tasks separately and polls until the render finishes', async () => {
    let polls = 0;
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('cloudflare-dns.com')) return dns();
      if (url === 'https://video.example/v2/video_generation') return json({ task_id: 'async-1' });
      if (url === 'https://video.example/v2/query/video_generation/async-1') {
        polls += 1;
        return polls === 1 ? json({ task: { status: 'processing' } }) : json({ task: { status: 'succeeded', content: { url: 'https://cdn.example.com/async.mp4' } } });
      }
      if (url === 'https://cdn.example.com/async.mp4') return new Response(mp4, { headers: { 'content-type': 'video/mp4' } });
      throw new Error(`Unexpected URL ${url}`);
    });
    const asyncProvider = { ...provider, baseUrl: 'https://video.example/v1' };
    const task = await createMiniMaxV2Task(asyncProvider, { ...request, protocol: 'minimax-v2', duration: 10 }, fetchImpl);
    expect(task).toEqual({ taskId: 'async-1', model: 'MiniMax-H3', protocol: 'minimax-v2' });
    await expect(pollMiniMaxV2Task(asyncProvider, task, fetchImpl)).resolves.toEqual({ done: false });
    await expect(pollMiniMaxV2Task(asyncProvider, task, fetchImpl)).resolves.toEqual({ done: true, bytes: mp4 });
  });

  it('retries a sibling V2 model when the relay has no route for the configured id', async () => {
    const tried: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('cloudflare-dns.com')) return dns();
      if (url === 'https://video.example/v2/video_generation') {
        const body = JSON.parse(String(init?.body)) as { model: string };
        tried.push(body.model);
        if (body.model === 'MiniMax-H3') return Response.json({
          error: { http_code: '404', message: 'Model "MiniMax-H3" is not supported by any configured account in this group' },
        }, { status: 404 });
        return json({ task_id: 'routed-2' });
      }
      throw new Error(`Unexpected URL ${url}`);
    });
    const task = await createMiniMaxV2Task({ ...provider, baseUrl: 'https://video.example/v1', models: ['MiniMax-H3', 'H3-768P'] },
      { ...request, protocol: 'minimax-v2' }, fetchImpl);
    expect(task).toEqual({ taskId: 'routed-2', model: 'H3-768P', protocol: 'minimax-v2' });
    expect(tried).toEqual(['MiniMax-H3', 'H3-768P']);
  });

  it('prefers the official MiniMax-H3 id when the configured id is a relay alias', async () => {
    const tried: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('cloudflare-dns.com')) return dns();
      if (url === 'https://video.example/v2/video_generation') {
        const body = JSON.parse(String(init?.body)) as { model: string };
        tried.push(body.model);
        return json({ task_id: 'official-1' });
      }
      throw new Error(`Unexpected URL ${url}`);
    });
    const task = await createMiniMaxV2Task({ ...provider, baseUrl: 'https://video.example/v1', models: ['H3-768P', 'MiniMax-H3'] },
      { ...request, model: 'H3-768P', protocol: 'minimax-v2' }, fetchImpl);
    expect(task).toEqual({ taskId: 'official-1', model: 'MiniMax-H3', protocol: 'minimax-v2' });
    expect(tried).toEqual(['MiniMax-H3']);
  });

  it('retries the resolution the relay demands for the chosen V2 model', async () => {
    const resolutions: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('cloudflare-dns.com')) return dns();
      if (url === 'https://video.example/v2/video_generation') {
        const body = JSON.parse(String(init?.body)) as { resolution: string };
        resolutions.push(body.resolution);
        if (body.resolution !== '768P') return Response.json({ error: { message: 'resolution: MiniMax-H3 requires 768P' } }, { status: 400 });
        return json({ task_id: 'resolution-1' });
      }
      throw new Error(`Unexpected URL ${url}`);
    });
    const task = await createMiniMaxV2Task({ ...provider, baseUrl: 'https://video.example/v1', models: ['MiniMax-H3'] },
      { ...request, protocol: 'minimax-v2', resolution: '1080P' }, fetchImpl);
    expect(task).toEqual({ taskId: 'resolution-1', model: 'MiniMax-H3', protocol: 'minimax-v2' });
    expect(resolutions).toEqual(['2K', '768P']);
  });

  it('reports a failed MiniMax V2 task without downloading anything', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('cloudflare-dns.com')) return dns();
      if (url === 'https://video.example/v2/query/video_generation/bad-1') return json({ task: { status: 'failed', error: { message: 'content rejected' } } });
      throw new Error(`Unexpected URL ${url}`);
    });
    await expect(pollMiniMaxV2Task({ ...provider, baseUrl: 'https://video.example/v1' },
      { taskId: 'bad-1', model: 'MiniMax-H3', protocol: 'minimax-v2' }, fetchImpl))
      .resolves.toEqual({ done: true, error: 'content rejected' });
  });

  it('prices asynchronous tasks with the same per-second rules as the synchronous flow', () => {
    expect(videoCostFor(provider, request, { id: 'h3', videoCostPerSecond: 0.08, videoCostPerSecondHd: 0.13 }))
      .toEqual({ cost: 0.48, pricingSource: 'price', estimated: false, priceId: 'h3' });
    expect(videoCostFor(provider, request, null))
      .toMatchObject({ cost: expect.closeTo(1.2), pricingSource: 'per_second_fallback', estimated: true });
    expect(() => videoCostFor({ ...provider, priceMultiplier: 0 }, request, null)).toThrow();
  });

  it('supports OpenAI-style /videos tasks and falls back to the per-second price for HD', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('cloudflare-dns.com')) return dns();
      if (url === 'https://video.example/v1/videos') return json({ id: 'task-2', status: 'queued' });
      if (url === 'https://video.example/v1/videos/task-2') return json({ status: 'completed', url: 'https://cdn.example.com/openai.mp4' });
      if (url === 'https://cdn.example.com/openai.mp4') return new Response(mp4, { headers: { 'content-type': 'video/mp4' } });
      throw new Error(`Unexpected URL ${url}`);
    });
    const result = await generateVideo({ ...provider, baseUrl: 'https://video.example', models: ['sora-compatible'] },
      { ...request, model: 'sora-compatible', resolution: '1080P', protocol: 'openai' },
      { id: 'sora', videoCostPerSecond: 0.05 }, fetchImpl, { pollIntervalMs: 0, maxPolls: 2 });
    expect(result).toMatchObject({ cost: 0.05 * 6, pricingSource: 'price', resolution: '1080P' });
  });

  it('runs a Google Veo long-running operation and downloads the signed video', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url.includes('cloudflare-dns.com')) return dns();
      if (url === 'https://veo.example/v1beta/models/veo-3.1:predictLongRunning') return json({ name: 'models/veo-3.1/operations/op-1' });
      if (url === 'https://veo.example/v1beta/models/veo-3.1/operations/op-1') return json({
        done: true,
        response: { generateVideoResponse: { generatedVideos: [{ video: { uri: 'https://cdn.example.com/veo.mp4' } }] } },
      });
      if (url === 'https://cdn.example.com/veo.mp4') return new Response(mp4, { headers: { 'content-type': 'video/mp4' } });
      throw new Error(`Unexpected URL ${url}`);
    });
    const result = await generateVideo({ ...provider, baseUrl: 'https://veo.example/v1', models: ['veo-3.1'] },
      { ...request, model: 'veo-3.1', protocol: 'veo', resolution: '1080P', duration: 5 }, null, fetchImpl, { pollIntervalMs: 0, maxPolls: 2 });
    expect(result.bytes).toEqual(mp4);
    const create = fetchImpl.mock.calls.find(([url]) => String(url).includes(':predictLongRunning'));
    expect(JSON.parse(String(create?.[1]?.body))).toMatchObject({
      instances: [{ prompt: request.prompt }],
      parameters: { resolution: '1080p', durationSeconds: 6 },
    });
    const download = fetchImpl.mock.calls.find(([url]) => String(url) === 'https://cdn.example.com/veo.mp4');
    expect((download?.[1]?.headers as Record<string, string>)['x-goog-api-key']).toBe('private-key');
  });

  it('falls back to the OpenAI /videos route when the relay key is not a Gemini platform', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url.includes('cloudflare-dns.com')) return dns();
      if (url.includes(':predictLongRunning')) return new Response(JSON.stringify({ error: { code: 400, message: 'API key group platform is not gemini' } }), { status: 400, headers: { 'content-type': 'application/json' } });
      if (url === 'https://relay.example/v1/models') return json({ data: [{ id: 'gpt-6-astra' }, { id: 'sora-2' }] });
      if (url === 'https://relay.example/v1/videos') return json({ id: 'task-video-1' });
      if (url === 'https://relay.example/v1/videos/task-video-1') return json({ status: 'completed', url: 'https://cdn.example.com/fallback.mp4' });
      if (url === 'https://cdn.example.com/fallback.mp4') return new Response(mp4, { headers: { 'content-type': 'video/mp4' } });
      throw new Error(`Unexpected URL ${url}`);
    });
    const result = await generateVideo({ ...provider, baseUrl: 'https://relay.example/v1', models: ['veo-configured'] },
      { ...request, model: 'veo-configured', protocol: 'veo' }, null, fetchImpl, { pollIntervalMs: 0, maxPolls: 2 });
    expect(result).toMatchObject({ protocol: 'openai', model: 'sora-2', bytes: mp4 });
    const create = fetchImpl.mock.calls.find(([url]) => String(url) === 'https://relay.example/v1/videos');
    expect(JSON.parse(String(create?.[1]?.body))).toMatchObject({ model: 'sora-2', seconds: '8' });
  });

  it('charges the configured fallback and reports failures', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('cloudflare-dns.com')) return dns();
      if (url.endsWith('/v1/video_generation')) return json({ task_id: 'task-3' });
      return json({ status: 'Processing' });
    });
    const error = await generateVideo(provider, request, null, fetchImpl, { pollIntervalMs: 0, maxPolls: 1 }).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(VideoGenerationAttemptError);
    expect((error as VideoGenerationAttemptError).estimatedCost).toBeCloseTo(1.2);
    expect((error as VideoGenerationAttemptError).billable).toBe(true);
  });

  it('does not mark a 4xx provider rejection as billable', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('cloudflare-dns.com')) return dns();
      return new Response('404 page not found', { status: 404 });
    });
    const error = await generateVideo({ ...provider, baseUrl: 'https://video.example' },
      { ...request, protocol: 'openai' }, null, fetchImpl, { pollIntervalMs: 0, maxPolls: 1 })
      .catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(VideoGenerationAttemptError);
    expect((error as VideoGenerationAttemptError).billable).toBe(false);
  });

  it('fails closed for invalid video requests before fetching', async () => {
    for (const invalid of [
      { ...request, model: 'unconfigured' },
      { ...request, prompt: ' ' },
      { ...request, duration: 0 },
      { ...request, resolution: '4K' as VideoGenerationRequest['resolution'] },
      { ...request, protocol: 'custom' as VideoGenerationRequest['protocol'] },
      { ...request, fallbackCostPerSecond: 0 },
    ]) {
      const fetchImpl = vi.fn();
      await expect(generateVideo(provider, invalid, null, fetchImpl)).rejects.toThrow();
      expect(fetchImpl).not.toHaveBeenCalled();
    }
  });

  it('stops on a platform-level video rejection without charging the group', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('cloudflare-dns.com')) return dns();
      if (url.endsWith('/v1/models')) return json({ data: [] });
      return new Response(JSON.stringify({ error: { message: 'Videos API is not supported for this platform', type: 'invalid_request_error' } }),
        { status: 404, headers: { 'content-type': 'application/json' } });
    });
    const error = await generateVideo({ ...provider, baseUrl: 'https://relay.example' },
      { ...request, protocol: 'openai' }, null, fetchImpl, { pollIntervalMs: 0, maxPolls: 1 })
      .catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(VideoGenerationAttemptError);
    expect((error as Error).message).toMatch(/not allowed to use the video API/);
    expect((error as VideoGenerationAttemptError).billable).toBe(false);
  });

  it('reports every candidate the relay rejected', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('cloudflare-dns.com')) return dns();
      if (url.endsWith('/v1/models')) return json({ data: [{ id: 'sora-2' }, { id: 'chat-model' }] });
      return new Response(JSON.stringify({ error: { message: 'model not found' } }),
        { status: 404, headers: { 'content-type': 'application/json' } });
    });
    const error = await generateVideo({ ...provider, baseUrl: 'https://relay.example', models: ['sora-2'] },
      { ...request, model: 'sora-2', protocol: 'openai' }, null, fetchImpl, { pollIntervalMs: 0, maxPolls: 1 })
      .catch((reason: unknown) => reason);
    expect((error as Error).message).toMatch(/rejected every candidate \(sora-2, /);
  });

  it('normalizes versioned provider base URLs without duplicating /v1', () => {
    expect(videoApiUrl('https://api.minimax.io', 'video_generation')).toBe('https://api.minimax.io/v1/video_generation');
    expect(videoApiUrl('https://api.example.com/v1', 'videos')).toBe('https://api.example.com/v1/videos');
    expect(videoApiUrl('https://api.example.com/v1/video_generation', 'video_generation')).toBe('https://api.example.com/v1/video_generation');
    const query = new URL(videoApiUrl('https://api.example.com/v1', 'query/video_generation', { task_id: 'a b' }));
    expect(query.searchParams.get('task_id')).toBe('a b');
  });
});
