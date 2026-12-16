import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../app';
import { createQuote } from '../../domain/quotes';
import { quoteInputSchema, quoteViewSchema } from '../../domain/schemas';
import { requireTenant } from '../auth';
import { errorEnvelope } from '../errors';

const json = <T extends z.ZodType>(description: string, schema: T) => ({
  description,
  content: { 'application/json': { schema } },
});

export function registerQuotes(app: OpenAPIHono<AppEnv>, deps: AppDeps): void {
  app.openapi(
    createRoute({
      method: 'post',
      path: '/quotes',
      security: [{ bearerAuth: [] }],
      middleware: [requireTenant(deps.db)] as const,
      request: {
        body: { required: true, content: { 'application/json': { schema: quoteInputSchema.openapi('QuoteInput') } } },
      },
      responses: {
        201: json('Priced and persisted quote', quoteViewSchema.openapi('Quote')),
        401: json('Missing or invalid bearer token', errorEnvelope),
        404: json('Customer not found', errorEnvelope),
        422: json('Validation failed or cart ineligible', errorEnvelope),
      },
    }),
    async (c) => c.json(await createQuote(deps.db, c.var.tenant, deps.clock, c.req.valid('json')), 201),
  );
}
