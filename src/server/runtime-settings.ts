import type { RuntimeBindings } from '../shared/types';

export type ApiMethod = 'webhook' | 'websocket';

export interface RuntimeSettings {
  /** 在设置页选择的接入方式；未设置时回退到部署变量 API_METHOD。 */
  apiMethod?: ApiMethod;
  /** 是否开放无需登录的公开监控面板；默认关闭。 */
  statusPage?: boolean;
}

const CACHE_MS = 10_000;
let cache: { at: number; value: RuntimeSettings } | undefined;

function normalize(value: unknown): RuntimeSettings {
  const raw = value as { apiMethod?: unknown; statusPage?: unknown } | null | undefined;
  return {
    ...(raw?.apiMethod === 'webhook' || raw?.apiMethod === 'websocket' ? { apiMethod: raw.apiMethod } : {}),
    ...(raw?.statusPage === true ? { statusPage: true } : {}),
  };
}

export function invalidateRuntimeSettings(): void {
  cache = undefined;
}

/** 读取运行期设置；失败时沿用进程内缓存，再失败按空设置处理。 */
export async function readRuntimeSettings(bindings: RuntimeBindings): Promise<RuntimeSettings> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  const db = bindings.DB;
  if (!db) return cache?.value ?? {};
  try {
    const row = await db.prepare('SELECT value FROM records WHERE kind = ? AND id = ?').bind('settings', 'runtime').first<{ value?: string }>();
    const value = row?.value ? normalize(JSON.parse(row.value)) : {};
    cache = { at: Date.now(), value };
    return value;
  } catch {
    return cache?.value ?? {};
  }
}

export async function writeRuntimeSettings(bindings: RuntimeBindings, patch: RuntimeSettings): Promise<RuntimeSettings> {
  const db = bindings.DB;
  if (!db) throw new Error('Runtime settings storage is unavailable.');
  const current = await readRuntimeSettings(bindings);
  const next = { ...current, ...patch };
  const at = new Date().toISOString();
  await db.prepare('INSERT INTO records (kind, id, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(kind, id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
    .bind('settings', 'runtime', JSON.stringify(next), at).run();
  cache = { at: Date.now(), value: next };
  return next;
}

/** 设置页的值优先，其次部署变量，最后默认 webhook。 */
export async function resolveApiMethod(bindings: RuntimeBindings): Promise<ApiMethod> {
  const settings = await readRuntimeSettings(bindings);
  if (settings.apiMethod) return settings.apiMethod;
  return bindings.API_METHOD === 'websocket' ? 'websocket' : 'webhook';
}
