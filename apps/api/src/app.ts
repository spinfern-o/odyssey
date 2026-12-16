import { OpenAPIHono } from '@hono/zod-openapi';
import { bodyLimit } from 'hono/body-limit';
import type { Db } from './db/client';
import type { Clock } from './domain/clock';
import { DomainError } from './domain/errors';
import { envelope, statusFor } from './http/errors';
import { registerCatalog } from './http/routes/catalog';
import { registerReady } from './http/routes/ready';

export interface AppDeps {
  db: Db;
  clock: Clock;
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
      maxSize: 64 * 1024,
      onError: () => {
        throw new DomainError('PAYLOAD_TOO_LARGE', 'Request body too large');
      },
    }),
  );

  app.onError((err, c) => {
    if (err instanceof DomainError) {
      return c.json(envelope(err.code, err.message, err.details), statusFor(err.code));
    }
    console.error('unhandled error', err);
    return c.json(envelope('INTERNAL', 'Internal server error'), statusFor('INTERNAL'));
  });

  app.openAPIRegistry.registerComponent('securitySchemes', 'bearerAuth', { type: 'http', scheme: 'bearer' });
  registerReady(app, deps);
  registerCatalog(app, deps);
  return app;
}

export function buildOpenApiDocument(app: OpenAPIHono<AppEnv>) {
  return app.getOpenAPI31Document({
    openapi: '3.1.0',
    info: { title: 'Ody ordering API', version: '0.1.0' },
  });
}
