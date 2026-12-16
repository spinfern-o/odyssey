import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { sql } from 'drizzle-orm';
import { errorEnvelopeSchema } from '../../domain/errors';
import type { AppDeps, AppEnv } from '../../app';

const readyRoute = createRoute({
  method: 'get',
  path: '/ready',
  responses: {
    200: {
      description: 'Database reachable',
      content: { 'application/json': { schema: z.object({ database: z.literal('ok') }) } },
    },
    500: {
      description: 'Database unreachable',
      content: { 'application/json': { schema: errorEnvelopeSchema } },
    },
  },
});

export function registerReady(app: OpenAPIHono<AppEnv>, deps: AppDeps): void {
  app.openapi(readyRoute, async (c) => {
    await deps.db.execute(sql`select 1`);
    return c.json({ database: 'ok' as const }, 200);
  });
}
