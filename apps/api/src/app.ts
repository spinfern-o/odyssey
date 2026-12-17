import { OpenAPIHono, z } from '@hono/zod-openapi';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
import type { NamedModel } from './agent/models';
import type { Db } from './db/client';
import type { Clock } from './domain/clock';
import { DomainError } from './domain/errors';
import { codeForHttpException, envelope, statusFor } from './http/errors';
import { registerAssistant } from './http/routes/assistant';
import { registerCatalog } from './http/routes/catalog';
import { registerOrders } from './http/routes/orders';
import { registerProposals } from './http/routes/proposals';
import { registerQuotes } from './http/routes/quotes';
import { registerReady } from './http/routes/ready';
import { registerWrites } from './http/routes/writes';

/** Request body cap for every route; larger bodies get 413 PAYLOAD_TOO_LARGE. */
export const MAX_BODY_BYTES = 64 * 1024;

export interface AppDeps {
  db: Db;
  clock: Clock;
  /** The assistant's models in fallback order (empty: the assistant answers 503); tests pass scripted mocks. */
  models: readonly NamedModel[];
}

export interface AppEnv {
  Variables: Record<string, never>;
}

export function createApp(deps: AppDeps): OpenAPIHono<AppEnv> {
  const app = new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (!result.success) {
        return c.json(
          envelope('VALIDATION_FAILED', 'Request validation failed', result.error.issues),
          statusFor('VALIDATION_FAILED'),
        );
      }
      return undefined;
    },
  });

  app.use(
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: () => {
        throw new DomainError('PAYLOAD_TOO_LARGE', 'Request body too large');
      },
    }),
  );

  app.onError((err, c) => {
    if (err instanceof DomainError) {
      return c.json(envelope(err.code, err.message, err.details), statusFor(err.code));
    }
    if (err instanceof HTTPException) {
      const code = codeForHttpException(err.status);
      if (code !== 'INTERNAL') return c.json(envelope(code, 'Request could not be read'), statusFor(code));
    }
    // Log only the error class and SQLSTATE: messages and query params can carry PII.
    console.error('unhandled error', err.name, pgCode(err.cause) ?? pgCode(err) ?? '');
    return c.json(envelope('INTERNAL', 'Internal server error'), statusFor('INTERNAL'));
  });

  app.openAPIRegistry.registerComponent('securitySchemes', 'bearerAuth', { type: 'http', scheme: 'bearer' });
  registerReady(app, deps);
  registerCatalog(app, deps);
  registerQuotes(app, deps);
  registerOrders(app, deps);
  registerWrites(app, deps);
  registerProposals(app, deps);
  registerAssistant(app, deps);
  return app;
}

const pgCodeSchema = z.object({ code: z.string() });
function pgCode(value: unknown): string | undefined {
  const parsed = pgCodeSchema.safeParse(value);
  return parsed.success ? parsed.data.code : undefined;
}

export function buildOpenApiDocument(app: OpenAPIHono<AppEnv>) {
  return app.getOpenAPI31Document({
    openapi: '3.1.0',
    info: { title: 'Ody ordering API', version: '0.1.0' },
  });
}
