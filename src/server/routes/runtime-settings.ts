import { Hono } from 'hono';
import type { RuntimeBindings } from '../../shared/types';
import { readRuntimeSettings, resolveApiMethod, writeRuntimeSettings } from '../runtime-settings';
import { ApiError } from './management';

export function registerRuntimeSettingRoutes(api: Hono<{ Bindings: RuntimeBindings }>): void {
  api.get('/settings/runtime', async (context) => {
    const stored = await readRuntimeSettings(context.env);
    return context.json({
      data: {
        apiMethod: await resolveApiMethod(context.env),
        source: stored.apiMethod ? 'setting' : 'env',
        envMethod: context.env.API_METHOD === 'websocket' ? 'websocket' : 'webhook',
      },
    });
  });

  api.put('/settings/runtime', async (context) => {
    let body: { apiMethod?: unknown };
    try {
      body = await context.req.json() as { apiMethod?: unknown };
    } catch {
      throw new ApiError(400, 'invalid_json');
    }
    if (body.apiMethod !== 'webhook' && body.apiMethod !== 'websocket') throw new ApiError(400, 'invalid_api_method');
    await writeRuntimeSettings(context.env, { apiMethod: body.apiMethod });
    return context.json({ data: { apiMethod: body.apiMethod } });
  });
}
