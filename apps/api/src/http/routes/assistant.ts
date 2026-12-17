import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { runTurn } from '../../agent/run';
import { turnInputSchema, turnResultSchema } from '../../agent/schemas';
import type { AppDeps, AppEnv } from '../../app';
import { DomainError } from '../../domain/errors';
import { requireTenant } from '../auth';
import { errorEnvelope } from '../errors';
import { proposalView } from './proposals';

const json = <T extends z.ZodType>(description: string, schema: T) => ({ description, content: { 'application/json': { schema } } });

/** One assistant turn. The tenant comes only from the bearer token; tools are built per request for it. */
export function registerAssistant(app: OpenAPIHono<AppEnv>, deps: AppDeps): void {
  app.openapi(
    createRoute({
      method: 'post',
      path: '/assistant/turn',
      security: [{ bearerAuth: [] }],
      middleware: [requireTenant(deps.db)] as const,
      request: { body: { required: true, content: { 'application/json': { schema: turnInputSchema.openapi('TurnInput') } } } },
      responses: {
        200: json('The turn: reply, every tool call with its result, and proposals read from the database', turnResultSchema.extend({ proposals: z.array(proposalView) }).openapi('TurnResult')),
        401: json('Missing or invalid bearer token', errorEnvelope),
        413: json('Request body too large', errorEnvelope),
        503: json('No language model is configured', errorEnvelope),
        422: json('Validation failed', errorEnvelope),
      },
    }),
    async (c) => {
      if (deps.models.length === 0) throw new DomainError('ASSISTANT_UNAVAILABLE', 'No language model is configured; set GROQ_API_KEY or GOOGLE_GENERATIVE_AI_API_KEY');
      const { messages } = c.req.valid('json');
      return c.json(await runTurn({ db: deps.db, ctx: c.var.tenant, clock: deps.clock, models: deps.models }, messages), 200);
    },
  );
}
