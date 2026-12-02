import type { ProviderRecord } from '../../../shared/types';
import { boundedBytes, boundedText, geminiEndpoint, isMissingModelError, openAiEndpoint, publicHttpsUrl, safeFetch } from './network';

/** QQ rich-media upload rejects anything above 5 MiB, so larger videos fail before sending. */
export const MAX_VIDEO_BYTES = 5 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 512 * 1024;
const DEFAULT_POLL_INTERVAL_MS = 6_000;
const DEFAULT_MAX_POLLS = 30;
const VEO_FALLBACKS = ['veo-3.1-generate-preview', 'veo-3.1-fast-generate-preview', 'veo-3.0-generate-001', 'veo-2.0-generate-001'];
const OPENAI_VIDEO_FALLBACKS = ['sora-2', 'sora-2-pro', 'veo-3.1', 'veo-3.1-fast', 'kling-v2.5', 'kling-v2.1', 'seedance-2.5', 'runway-gen4-turbo'];

export type VideoProtocol = 'minimax' | 'minimax-v2' | 'openai' | 'veo';
export type VideoResolution = '768P' | '1080P';

export interface VideoGenerationRequest {
  model: string;
  prompt: string;
  duration: number;
  resolution: VideoResolution;
  protocol: VideoProtocol;
  /** Administrator-configured USD charge per second when no per-second price is configured. */
  fallbackCostPerSecond: number;
}

export interface VideoGenerationPrice {
  id: string;
  videoCostPerSecond?: number;
  videoCostPerSecondHd?: number;
}

export interface VideoGenerationResult {
  bytes: Uint8Array;
  contentType: 'video/mp4';
  filename: 'generated.mp4';
  duration: number;
  resolution: VideoResolution;
  cost: number;
  pricingSource: 'price' | 'per_second_fallback';
  estimated: boolean;
  priceId?: string;
  model: string;
  protocol: VideoProtocol;
}

export interface VideoPriceEstimate {
  cost: number;
  pricingSource: 'price' | 'per_second_fallback';
  estimated: boolean;
  priceId?: string;
}

export interface CreatedVideoTask {
  taskId: string;
  model: string;
  protocol: VideoProtocol;
}

export interface VideoTaskPollResult {
  done: boolean;
  bytes?: Uint8Array;
  error?: string;
}

export class VideoGenerationAttemptError extends Error {
  readonly estimatedCost: number;
  readonly pricingSource = 'per_second_fallback' as const;
  readonly estimated = true;
  /** 4xx responses never created a provider task, so they must not consume budget. */
  readonly billable: boolean;
  constructor(message: string, estimatedCost: number) {
    super(message);
    this.name = 'VideoGenerationAttemptError';
    this.estimatedCost = estimatedCost;
    this.billable = !/Remote request failed \(4\d{2}\)/i.test(message) && !videoCapabilityError(message);
  }
}

function validMoney(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1_000_000;
}

/** Shared by the synchronous flow and the asynchronous task flow so both charge the same amount. */
export function videoCostFor(
  provider: ProviderRecord,
  request: VideoGenerationRequest,
  price?: VideoGenerationPrice | null,
): VideoPriceEstimate {
  if (!validMoney(request.fallbackCostPerSecond) || request.fallbackCostPerSecond <= 0) throw new Error('A positive per-second fallback price is required.');
  const multiplier = provider.priceMultiplier ?? 1;
  if (!Number.isFinite(multiplier) || multiplier <= 0 || multiplier > 1_000) throw new Error('Invalid provider price multiplier.');
  for (const value of [price?.videoCostPerSecond, price?.videoCostPerSecondHd]) if (value !== undefined && !validMoney(value)) throw new Error('Invalid video model price.');
  const rate = request.resolution === '1080P'
    ? price?.videoCostPerSecondHd ?? price?.videoCostPerSecond
    : price?.videoCostPerSecond;
  const priced = rate !== undefined && rate > 0;
  const cost = (priced ? rate! : request.fallbackCostPerSecond) * request.duration * multiplier;
  if (!Number.isFinite(cost) || cost <= 0) throw new Error('Video generation price cannot be calculated.');
  return { cost, pricingSource: priced ? 'price' : 'per_second_fallback', estimated: !priced, ...(priced && price?.id ? { priceId: price.id } : {}) };
}

function deepString(value: unknown, ...path: string[]): string | undefined {
  let current: unknown = value;
  for (const key of path) {
    if (!current || typeof current !== 'object') return undefined;
    if (Array.isArray(current) && !/^\d+$/.test(key)) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return typeof current === 'string' && current ? current : undefined;
}

function deepNumber(value: unknown, ...path: string[]): number | undefined {
  let current: unknown = value;
  for (const key of path) {
    if (!current || typeof current !== 'object') return undefined;
    if (Array.isArray(current) && !/^\d+$/.test(key)) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return typeof current === 'number' && Number.isFinite(current) ? current : undefined;
}

function apiEndpoint(baseUrl: string, path: string, query?: Record<string, string>): string {
  const url = publicHttpsUrl(baseUrl);
  if (url.search || url.hash) throw new Error('Video provider URL cannot contain query parameters or a fragment.');
  let pathname = url.pathname.replace(/\/+$/, '');
  const suffix = `/${path.replace(/^\/+/, '')}`;
  if (!pathname.toLowerCase().endsWith(suffix.toLowerCase())) {
    pathname = !pathname ? `/v1${suffix}` : /\/v\d+$/i.test(pathname) ? `${pathname}${suffix}` : `${pathname}/v1${suffix}`;
  }
  url.pathname = pathname;
  for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, value);
  return url.toString();
}

async function requestJson(response: Response, label: string): Promise<Record<string, unknown>> {
  if (response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    await response.body?.cancel();
    throw new Error(`${label} must return JSON.`);
  }
  let payload: unknown;
  try { payload = JSON.parse(await boundedText(response, MAX_RESPONSE_BYTES)); }
  catch { throw new Error(`${label} response is invalid or too large.`); }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error(`${label} response is invalid.`);
  return payload as Record<string, unknown>;
}

function remoteStatusError(payload: Record<string, unknown>): string | undefined {
  const code = deepNumber(payload, 'base_resp', 'status_code');
  if (code !== undefined && code !== 0) return deepString(payload, 'base_resp', 'status_msg') ?? `Provider error ${code}`;
  return undefined;
}

function assertMp4(bytes: Uint8Array): void {
  if (bytes.length < 12 || new TextDecoder().decode(bytes.subarray(4, 8)) !== 'ftyp') {
    throw new Error('Video provider returned an unsupported video format; MP4 is required.');
  }
}

async function downloadVideo(url: string, fetchImpl: typeof fetch, headers: Record<string, string> = {}): Promise<Uint8Array> {
  const response = await safeFetch(url, { headers: { accept: 'video/mp4,video/*;q=0.9,application/octet-stream;q=0.5', ...headers } }, fetchImpl, 120_000);
  const mime = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (mime && !mime.startsWith('video/') && mime !== 'application/octet-stream') {
    await response.body?.cancel();
    throw new Error('Video download did not return a video file.');
  }
  const bytes = await boundedBytes(response, MAX_VIDEO_BYTES);
  if (!bytes.length) throw new Error('Video download was empty.');
  assertMp4(bytes);
  return bytes;
}

/** MiniMax V2 lives under /v2 on the same host even when the configured base URL ends in /v1. */
function minimaxV2Endpoint(baseUrl: string, path: string): string {
  const url = publicHttpsUrl(baseUrl);
  if (url.search || url.hash) throw new Error('Video provider URL cannot contain query parameters or a fragment.');
  let pathname = url.pathname.replace(/\/+$/, '');
  pathname = pathname.replace(/\/v1$/i, '/v2');
  if (!/\/v2$/i.test(pathname)) pathname = `${pathname}/v2`;
  url.pathname = `${pathname}/${path.replace(/^\/+/, '')}`;
  return url.toString();
}

function minimaxV2Resolution(resolution: VideoResolution): '768P' | '2K' {
  return resolution === '1080P' ? '2K' : '768P';
}

async function downloadMiniMaxV2Content(provider: ProviderRecord, taskId: string, fetchImpl: typeof fetch): Promise<Uint8Array> {
  const response = await safeFetch(minimaxV2Endpoint(provider.baseUrl, `video_generation/${encodeURIComponent(taskId)}/content`), {
    headers: { authorization: `Bearer ${provider.apiKey}`, accept: 'video/mp4,video/*;q=0.9' },
  }, fetchImpl, 120_000);
  const mime = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (mime === 'application/json') {
    const payload = await requestJson(response, 'Video content');
    const url = deepString(payload, 'url') ?? deepString(payload, 'content', 'url') ?? deepString(payload, 'video', 'url');
    if (!url) throw new Error('Video provider did not return video data.');
    return downloadVideo(url, fetchImpl);
  }
  const bytes = await boundedBytes(response, MAX_VIDEO_BYTES);
  if (!bytes.length) throw new Error('Video download was empty.');
  assertMp4(bytes);
  return bytes;
}

/** 中转按分组路由模型：配置的 id 未开通时，同一供应商的兄弟 id 往往仍然可用。 */
function modelRoutingFailure(message: string): boolean {
  return /not supported by any configured account|no available (?:channel|account)|model[^,;]{0,80}(?:not found|not supported|unsupported)|upstream_video_failed|upstream video generation failed/i.test(message);
}

/** Creates a MiniMax V2 task and returns immediately so the caller can poll later. */
export async function createMiniMaxV2Task(
  provider: ProviderRecord,
  request: VideoGenerationRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<CreatedVideoTask> {
  if (!provider.enabled || !provider.apiKey) throw new Error('Video provider is unavailable.');
  if (!provider.models.includes(request.model)) throw new Error('Video model is not configured for this provider.');
  const minimum = /H3-(?:Max|Max-Turbo)/i.test(request.model) ? 5 : 4;
  const seconds = Math.min(15, Math.max(minimum, request.duration));
  // 中转对 H3-768P / minimax-h3-2K 之类的别名经常返回 upstream_video_failed，
  // 官方模型 id 才是真实路由；把它排到第一位，别名只留作兜底。
  const official = provider.models.find((model) => /^MiniMax-H3$/i.test(model));
  const candidates = [...new Set([
    ...(official ? [official] : []),
    request.model,
    ...provider.models.filter((model) => model !== request.model && /h3|hailuo|minimax|video/i.test(model)),
  ])].slice(0, 4);
  const failures: string[] = [];
  for (const model of candidates) {
    let resolution: string = /2k/i.test(model) ? '2K' : minimaxV2Resolution(request.resolution);
    const createTask = () => safeFetch(minimaxV2Endpoint(provider.baseUrl, 'video_generation'), {
      method: 'POST',
      headers: { authorization: `Bearer ${provider.apiKey}`, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        model,
        content: [{ type: 'text', text: request.prompt }],
        duration: seconds,
        resolution,
        ratio: '16:9',
      }),
    }, fetchImpl, 20_000).then((response) => requestJson(response, 'Video provider'));
    try {
      let created: Record<string, unknown>;
      try {
        created = await createTask();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // 上游分组可能只开放单一分辨率；按它回复的要求改一次即可。
        const required = /resolution[^;]{0,120}?\b(480P|768P|2K)\b/i.exec(message)?.[1]?.toUpperCase();
        if (!required || required === resolution) {
          // 中转偶发 502/503/504 时重试一次，避免把可恢复的上游抖动直接报成失败。
          if (!/Remote request failed \((?:502|503|504)\)/i.test(message)) throw error;
          await new Promise((resolve) => setTimeout(resolve, 1_000));
          created = await createTask();
        } else {
          resolution = required;
          created = await createTask();
        }
      }
      const statusError = remoteStatusError(created);
      if (statusError) throw new Error(statusError);
      const providerError = deepString(created, 'error', 'message');
      if (providerError) throw new Error(providerError);
      const taskId = deepString(created, 'task_id') ?? deepString(created, 'task', 'id') ?? deepString(created, 'id');
      if (!taskId || !/^[\w.:-]{1,256}$/.test(taskId)) throw new Error('Video provider did not return a task id.');
      return { taskId, model, protocol: 'minimax-v2' };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!modelRoutingFailure(message)) throw new Error(`${model} (${resolution}): ${message}`);
      failures.push(`${model}: ${message}`);
    }
  }
  throw new Error(failures.length ? failures.join(' | ') : 'Video provider did not accept any configured model.');
}

/** Polls one MiniMax V2 task; download happens only once the provider reports success. */
export async function pollMiniMaxV2Task(
  provider: ProviderRecord,
  task: CreatedVideoTask,
  fetchImpl: typeof fetch = fetch,
): Promise<VideoTaskPollResult> {
  const status = await requestJson(await safeFetch(minimaxV2Endpoint(provider.baseUrl, `query/video_generation/${encodeURIComponent(task.taskId)}`), {
    headers: { authorization: `Bearer ${provider.apiKey}`, accept: 'application/json' },
  }, fetchImpl, 30_000), 'Video status');
  const body = status.task && typeof status.task === 'object' && !Array.isArray(status.task)
    ? status.task as Record<string, unknown> : status;
  const statusError = remoteStatusError(body) ?? remoteStatusError(status);
  if (statusError) return { done: true, error: statusError };
  const state = (deepString(body, 'status') ?? deepString(status, 'status') ?? '').toLowerCase();
  const failure = deepString(body, 'error', 'message') ?? deepString(status, 'error', 'message');
  if (failure) return { done: true, error: failure };
  if (['failed', 'cancelled', 'canceled', 'error'].includes(state)) return { done: true, error: 'Video generation failed.' };
  const downloadUrl = deepString(body, 'content', 'url') ?? deepString(status, 'content', 'url')
    ?? deepString(body, 'video_url') ?? deepString(status, 'video_url');
  if (downloadUrl) {
    try { return { done: true, bytes: await downloadVideo(downloadUrl, fetchImpl) }; }
    catch (reason) {
      // Relayed result URLs can be private; fall back to the authenticated content endpoint.
      if (!/Remote request failed \(401\)|unauthor/i.test(reason instanceof Error ? reason.message : String(reason))) throw reason;
    }
  }
  if (['succeeded', 'success', 'completed', 'done'].includes(state)) {
    return { done: true, bytes: await downloadMiniMaxV2Content(provider, task.taskId, fetchImpl) };
  }
  return { done: false };
}

async function generateMiniMaxV2(
  provider: ProviderRecord,
  request: VideoGenerationRequest,
  fetchImpl: typeof fetch,
  pollIntervalMs: number,
  maxPolls: number,
): Promise<Uint8Array> {
  const task = await createMiniMaxV2Task(provider, request, fetchImpl);
  for (let poll = 0; poll < maxPolls; poll += 1) {
    if (poll > 0) await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    const result = await pollMiniMaxV2Task(provider, task, fetchImpl);
    if (result.bytes) return result.bytes;
    if (result.error) throw new Error(result.error);
  }
  throw new Error('Video generation timed out before the provider returned a file.');
}

async function generateMiniMax(
  provider: ProviderRecord,
  request: VideoGenerationRequest,
  fetchImpl: typeof fetch,
  pollIntervalMs: number,
  maxPolls: number,
): Promise<Uint8Array> {
  const created = await requestJson(await safeFetch(apiEndpoint(provider.baseUrl, 'video_generation'), {
    method: 'POST',
    headers: { authorization: `Bearer ${provider.apiKey}`, 'content-type': 'application/json', accept: 'application/json' },
    // H3 exposes 768P/2K while Hailuo exposes 768P/1080P; the conversation tier stays 1080P.
    body: JSON.stringify({
      model: request.model, prompt: request.prompt, duration: request.duration,
      resolution: request.resolution === '1080P' && /(?:^|[-_])H3(?:[-_]|$)/i.test(request.model) ? '2K' : request.resolution,
    }),
  }, fetchImpl, 60_000), 'Video provider');
  const statusError = remoteStatusError(created);
  if (statusError) throw new Error(statusError);
  const taskId = deepString(created, 'task_id') ?? deepString(created, 'task', 'id');
  if (!taskId || !/^[\w.:-]{1,256}$/.test(taskId)) throw new Error('Video provider did not return a task id.');

  let fileId: string | undefined;
  for (let poll = 0; poll < maxPolls; poll += 1) {
    if (poll > 0) await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    const status = await requestJson(await safeFetch(apiEndpoint(provider.baseUrl, 'query/video_generation', { task_id: taskId }), {
      headers: { authorization: `Bearer ${provider.apiKey}`, accept: 'application/json' },
    }, fetchImpl, 30_000), 'Video status');
    const error = remoteStatusError(status);
    if (error) throw new Error(error);
    const state = (deepString(status, 'status') ?? deepString(status, 'task', 'status') ?? '').toLowerCase();
    if (['fail', 'failed', 'error', 'cancelled', 'canceled'].includes(state)) {
      throw new Error(deepString(status, 'base_resp', 'status_msg') ?? 'Video generation failed.');
    }
    if (['success', 'succeeded', 'completed', 'done'].includes(state)) {
      fileId = deepString(status, 'file_id') ?? deepString(status, 'task', 'file_id');
      break;
    }
  }
  if (!fileId) throw new Error('Video generation timed out before the provider returned a file.');

  const file = await requestJson(await safeFetch(apiEndpoint(provider.baseUrl, 'files/retrieve', { file_id: fileId }), {
    headers: { authorization: `Bearer ${provider.apiKey}`, accept: 'application/json' },
  }, fetchImpl, 30_000), 'Video file');
  const error = remoteStatusError(file);
  if (error) throw new Error(error);
  const downloadUrl = deepString(file, 'file', 'download_url') ?? deepString(file, 'download_url');
  if (!downloadUrl) throw new Error('Video provider did not return a download URL.');
  return downloadVideo(downloadUrl, fetchImpl);
}

/** Lists the video-capable ids the relay advertises, with the configured model kept first. */
async function discoverOpenAiVideoModels(provider: ProviderRecord, configured: string, fetchImpl: typeof fetch): Promise<string[]> {
  const fallback = OPENAI_VIDEO_FALLBACKS.filter((entry) => entry !== configured);
  try {
    const response = await safeFetch(openAiEndpoint(provider.baseUrl, 'models'), {
      headers: { authorization: `Bearer ${provider.apiKey}`, accept: 'application/json' },
    }, fetchImpl, 20_000);
    const payload = JSON.parse(await boundedText(response, 1_000_000)) as { data?: Array<{ id?: unknown }> };
    const ids = (payload.data ?? []).flatMap((entry) => typeof entry?.id === 'string' ? [entry.id] : []);
    const videoIds = ids.filter((id) => /sora|veo|kling|seedance|hailuo|video|runway|jimeng|vidu|pika/i.test(id));
    const ordered = videoIds.includes(configured)
      ? [configured, ...videoIds.filter((id) => id !== configured)]
      : [...videoIds, configured];
    return [...new Set([...ordered, ...fallback])].slice(0, 5);
  } catch {
    // Model listing is optional; the configured id remains the first candidate.
    return [configured, ...fallback].slice(0, 5);
  }
}

/**
 * Relays reject the whole Videos API (not one model) when the key's group has no video access.
 * Retrying other model ids cannot help, so this must surface to the administrator instead.
 */
export function videoCapabilityError(message: string): string | undefined {
  if (/videos? api is not supported|not supported for this platform|platform is not gemini|no available (?:video )?channel|not allowed to use the video api|视频.*(?:不可用|不支持)/i.test(message)) {
    return 'The provider key is not allowed to use the video API. Use a key/group with video access or switch the video provider.';
  }
  return undefined;
}

interface OpenAiVideoResult {
  bytes: Uint8Array;
  model: string;
}

/** Snaps a requested duration to the values video models actually accept. */
function openAiSeconds(model: string, duration: number): number {
  if (/sora/i.test(model)) return duration <= 4 ? 4 : duration <= 8 ? 8 : 12;
  if (/veo/i.test(model)) return duration <= 4 ? 4 : duration <= 6 ? 6 : 8;
  if (/kling/i.test(model)) return duration <= 5 ? 5 : 10;
  return duration;
}

async function generateOpenAiStyle(
  provider: ProviderRecord,
  request: VideoGenerationRequest,
  fetchImpl: typeof fetch,
  pollIntervalMs: number,
  maxPolls: number,
): Promise<OpenAiVideoResult> {
  const candidates = await discoverOpenAiVideoModels(provider, request.model, fetchImpl);
  let taskId: string | undefined;
  let usedModel = candidates[0] ?? request.model;
  let lastError: unknown;
  const tried: string[] = [];
  for (const candidate of candidates) {
    const seconds = openAiSeconds(candidate, request.duration);
    tried.push(candidate);
    try {
      const created = await requestJson(await safeFetch(apiEndpoint(provider.baseUrl, 'videos'), {
        method: 'POST',
        headers: { authorization: `Bearer ${provider.apiKey}`, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          model: candidate,
          prompt: request.prompt,
          seconds: String(seconds),
          size: request.resolution === '1080P' ? '1920x1080' : '1280x720',
        }),
      }, fetchImpl, 60_000), 'Video provider');
      const id = deepString(created, 'id') ?? deepString(created, 'task_id')
        ?? deepString(created, 'data', 'task_id') ?? deepString(created, 'data', 'id') ?? deepString(created, 'task', 'id');
      if (!id || !/^[\w.:-]{1,256}$/.test(id)) throw new Error('Video provider did not return a task id.');
      taskId = id;
      usedModel = candidate;
      break;
    } catch (error) {
      lastError = error;
      const message = error instanceof Error ? error.message : String(error);
      const capability = videoCapabilityError(message);
      if (capability) throw new Error(capability);
      if (!isMissingModelError(error)) throw error;
    }
  }
  if (!taskId) {
    const detail = lastError instanceof Error ? lastError.message : '';
    throw new Error(`Video API /videos rejected every candidate (${tried.join(', ')}).${detail ? ` Last error: ${detail}` : ''}`);
  }

  for (let poll = 0; poll < maxPolls; poll += 1) {
    if (poll > 0) await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    const status = await requestJson(await safeFetch(apiEndpoint(provider.baseUrl, `videos/${encodeURIComponent(taskId)}`), {
      headers: { authorization: `Bearer ${provider.apiKey}`, accept: 'application/json' },
    }, fetchImpl, 30_000), 'Video status');
    const state = (deepString(status, 'status') ?? '').toLowerCase();
    const error = deepString(status, 'error', 'message');
    if (state === 'failed' || error) throw new Error(error ?? 'Video generation failed.');
    const directUrl = deepString(status, 'url') ?? deepString(status, 'video', 'url');
    if (['completed', 'succeeded', 'success'].includes(state)) {
      if (directUrl) return { bytes: await downloadVideo(directUrl, fetchImpl), model: usedModel };
      const content = await safeFetch(apiEndpoint(provider.baseUrl, `videos/${encodeURIComponent(taskId)}/content`), {
        headers: { authorization: `Bearer ${provider.apiKey}`, accept: 'video/mp4,video/*;q=0.9' },
      }, fetchImpl, 120_000);
      const mime = (content.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
      if (mime === 'application/json') {
        const payload = await requestJson(content, 'Video content');
        const url = deepString(payload, 'url') ?? deepString(payload, 'video', 'url');
        if (!url) throw new Error('Video provider did not return video data.');
        return { bytes: await downloadVideo(url, fetchImpl), model: usedModel };
      }
      const bytes = await boundedBytes(content, MAX_VIDEO_BYTES);
      assertMp4(bytes);
      return { bytes, model: usedModel };
    }
  }
  throw new Error('Video generation timed out before the provider returned a file.');
}

/** Google Veo long-running operation: create, poll the operation, then fetch the signed video URI. */
async function generateVeo(
  provider: ProviderRecord,
  request: VideoGenerationRequest,
  fetchImpl: typeof fetch,
  pollIntervalMs: number,
  maxPolls: number,
): Promise<Uint8Array> {
  const headers = {
    'x-goog-api-key': provider.apiKey,
    'content-type': 'application/json',
    accept: 'application/json',
  };
  // Veo only accepts 4/6/8-second clips; snap the configured duration instead of failing.
  const seconds = request.duration <= 4 ? 4 : request.duration <= 6 ? 6 : 8;
  const created = await requestJson(await safeFetch(geminiEndpoint(provider.baseUrl, `models/${request.model.replace(/^models\//i, '')}:predictLongRunning`), {
    method: 'POST',
    headers,
    body: JSON.stringify({
      instances: [{ prompt: request.prompt }],
      parameters: { aspectRatio: '16:9', resolution: request.resolution === '1080P' ? '1080p' : '720p', durationSeconds: seconds },
    }),
  }, fetchImpl, 60_000), 'Video provider');
  const operation = deepString(created, 'name');
  if (!operation || !/^[\w./:-]{1,512}$/.test(operation)) throw new Error('Video provider did not return an operation name.');

  let downloadUrl: string | undefined;
  for (let poll = 0; poll < maxPolls; poll += 1) {
    if (poll > 0) await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    const status = await requestJson(await safeFetch(geminiEndpoint(provider.baseUrl, operation), { headers }, fetchImpl, 30_000), 'Video status');
    if (status.error && typeof status.error === 'object') {
      throw new Error(deepString(status, 'error', 'message') ?? 'Video generation failed.');
    }
    if (status.done === true) {
      downloadUrl = deepString(status, 'response', 'generateVideoResponse', 'generatedVideos', '0', 'video', 'uri')
        ?? deepString(status, 'response', 'generatedVideos', '0', 'video', 'uri')
        ?? deepString(status, 'response', 'predictions', '0', 'video', 'uri')
        ?? deepString(status, 'response', 'videos', '0', 'uri');
      break;
    }
  }
  if (!downloadUrl) throw new Error('Video generation timed out before the provider returned a file.');
  return downloadVideo(downloadUrl, fetchImpl, { 'x-goog-api-key': provider.apiKey });
}

/** Prefer the configured Veo id, but fall back when the provider says that model does not exist. */
async function resolveVeoModel(provider: ProviderRecord, configured: string, fetchImpl: typeof fetch): Promise<string> {
  const headers = { 'x-goog-api-key': provider.apiKey, accept: 'application/json' };
  for (const candidate of [configured, ...VEO_FALLBACKS.filter((entry) => entry !== configured)]) {
    try {
      const response = await safeFetch(geminiEndpoint(provider.baseUrl, `models/${candidate}`), { headers }, fetchImpl, 15_000);
      await response.body?.cancel();
      return candidate;
    } catch (error) {
      // A missing model returns 404; auth or gateway failures must not be masked by switching models.
      if (!isMissingModelError(error)) return configured;
    }
  }
  return configured;
}

/** Performs one video generation. Caller must gate tool enablement, approval, budget and media sending. */
export async function generateVideo(
  provider: ProviderRecord,
  request: VideoGenerationRequest,
  price?: VideoGenerationPrice | null,
  fetchImpl: typeof fetch = fetch,
  options: { pollIntervalMs?: number; maxPolls?: number } = {},
): Promise<VideoGenerationResult> {
  if (!provider.enabled || !provider.apiKey) throw new Error('Video provider is unavailable.');
  const model = request.model.trim();
  const prompt = request.prompt.trim();
  if (!model || model.length > 256 || !/^[\w./:-]+$/.test(model) || !provider.models.includes(model)) throw new Error('Video model is not configured for this provider.');
  if (!prompt || Array.from(prompt).length > 4096 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(prompt)) throw new Error('Invalid video prompt.');
  if (!Number.isSafeInteger(request.duration) || request.duration < 1 || request.duration > 30) throw new Error('Video duration must be 1–30 seconds.');
  if (!['768P', '1080P'].includes(request.resolution)) throw new Error('Invalid video resolution.');
  if (!['minimax', 'minimax-v2', 'openai', 'veo'].includes(request.protocol)) throw new Error('Invalid video protocol.');
  const estimate = videoCostFor(provider, request, price);
  const estimatedCost = estimate.cost;

  const pollIntervalMs = Number.isSafeInteger(options.pollIntervalMs) && options.pollIntervalMs! >= 0 ? options.pollIntervalMs! : DEFAULT_POLL_INTERVAL_MS;
  const maxPolls = Number.isSafeInteger(options.maxPolls) && options.maxPolls! > 0 ? options.maxPolls! : DEFAULT_MAX_POLLS;
  try {
    const effectiveModel = request.protocol === 'veo' ? await resolveVeoModel(provider, model, fetchImpl) : model;
    let bytes: Uint8Array;
    let usedModel = effectiveModel;
    let usedProtocol = request.protocol;
    if (request.protocol === 'minimax-v2') {
      bytes = await generateMiniMaxV2(provider, request, fetchImpl, pollIntervalMs, maxPolls);
    } else if (request.protocol === 'minimax') {
      bytes = await generateMiniMax(provider, request, fetchImpl, pollIntervalMs, maxPolls);
    } else if (request.protocol === 'veo') {
      try {
        bytes = await generateVeo(provider, { ...request, model: effectiveModel }, fetchImpl, pollIntervalMs, maxPolls);
      } catch (error) {
        // A relay key issued for the OpenAI platform cannot call native Gemini/Veo.
        // The same relay may still expose the OpenAI-compatible /videos route.
        if (!videoCapabilityError(error instanceof Error ? error.message : String(error))) throw error;
        const fallback = await generateOpenAiStyle(provider, { ...request, model }, fetchImpl, pollIntervalMs, maxPolls);
        bytes = fallback.bytes;
        usedModel = fallback.model;
        usedProtocol = 'openai';
      }
    } else {
      const fallback = await generateOpenAiStyle(provider, request, fetchImpl, pollIntervalMs, maxPolls);
      bytes = fallback.bytes;
      usedModel = fallback.model;
    }
    return {
      bytes,
      contentType: 'video/mp4',
      filename: 'generated.mp4',
      duration: request.duration,
      resolution: request.resolution,
      cost: estimatedCost,
      pricingSource: estimate.pricingSource,
      estimated: estimate.estimated,
      model: usedModel,
      protocol: usedProtocol,
      ...(estimate.priceId ? { priceId: estimate.priceId } : {}),
    };
  } catch (error) {
    throw new VideoGenerationAttemptError(error instanceof Error ? error.message : 'Video generation failed.', estimatedCost);
  }
}

/** Exposed for unit tests. */
export function videoApiUrl(baseUrl: string, path: string, query?: Record<string, string>): string {
  return apiEndpoint(baseUrl, path, query);
}
