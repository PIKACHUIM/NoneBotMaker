import { Hono } from 'hono';
import type { RuntimeBindings } from '../../shared/types';
import { readRuntimeSettings, resolveApiMethod, writeRuntimeSettings, type RuntimeSettings } from '../runtime-settings';
import { resetPublicStatusCache } from './public-status';
import { ApiError } from './management';

export function registerRuntimeSettingRoutes(api: Hono<{ Bindings: RuntimeBindings }>): void {
  api.get('/settings/runtime', async (context) => {
    const stored = await readRuntimeSettings(context.env);
    return context.json({
      data: {
        apiMethod: await resolveApiMethod(context.env),
        source: stored.apiMethod ? 'setting' : 'env',
        envMethod: context.env.API_METHOD === 'websocket' ? 'websocket' : 'webhook',
        statusPage: stored.statusPage === true,
      },
    });
  });

  api.put('/settings/runtime', async (context) => {
    let body: { apiMethod?: unknown; statusPage?: unknown };
    try {
      body = await context.req.json() as { apiMethod?: unknown; statusPage?: unknown };
    } catch {
      throw new ApiError(400, 'invalid_json');
    }
    const patch: RuntimeSettings = {};
    if (body.apiMethod !== undefined) {
      if (body.apiMethod !== 'webhook' && body.apiMethod !== 'websocket') throw new ApiError(400, 'invalid_api_method');
      patch.apiMethod = body.apiMethod;
    }
    if (body.statusPage !== undefined) {
      if (typeof body.statusPage !== 'boolean') throw new ApiError(400, 'invalid_status_page');
      patch.statusPage = body.statusPage;
    }
    if (!Object.keys(patch).length) throw new ApiError(400, 'invalid_api_method');
    const next = await writeRuntimeSettings(context.env, patch);
    resetPublicStatusCache();
    return context.json({ data: { apiMethod: next.apiMethod ?? await resolveApiMethod(context.env), statusPage: next.statusPage === true } });
  });
}
