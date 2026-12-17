import { createRoute, z } from '@hono/zod-openapi';
import { afterAll, expect, test } from 'vitest';
import { createApp, MAX_BODY_BYTES } from '../src/app';
import { DomainError, errorEnvelopeSchema } from '../src/domain/errors';
import { call, fixedClock, OPEN_INSTANT, testDb } from './helpers';
import { noModels } from './scripted-model';

const { db, close } = testDb();
afterAll(close);

const app = createApp({ db, clock: fixedClock(OPEN_INSTANT).now, models: noModels() });

const strictRoute = createRoute({
  method: 'post',
  path: '/_strict',
  request: {
    body: { content: { 'application/json': { schema: z.object({ name: z.string() }).strict() } } },
  },
  responses: { 200: { description: 'ok', content: { 'application/json': { schema: z.object({}) } } } },
});
app.openapi(strictRoute, (c) => c.json({}, 200));
app.get('/_boom', () => {
  throw new Error('secret-sql-detail');
});
app.get('/_missing', () => {
  throw new DomainError('NOT_FOUND', 'no such thing');
});

// Parsing proves the body is exactly the envelope shape.
const errorCode = (body: unknown) => errorEnvelopeSchema.parse(body).error.code;

test('unknown body key gives VALIDATION_FAILED envelope', async () => {
  const res = await call(app, null, 'POST', '/_strict', { name: 'a', extra: 1 });
  expect(res.status).toBe(422);
  expect(errorCode(res.body)).toBe('VALIDATION_FAILED');
});

test('body over 64 KB gives 413 PAYLOAD_TOO_LARGE', async () => {
  const res = await call(app, null, 'POST', '/_strict', { name: 'x'.repeat(MAX_BODY_BYTES + 1) });
  expect(res.status).toBe(413);
  expect(errorCode(res.body)).toBe('PAYLOAD_TOO_LARGE');
});

test('unexpected error gives generic 500 without leaking detail', async () => {
  const res = await call(app, null, 'GET', '/_boom');
  expect(res.status).toBe(500);
  expect(errorCode(res.body)).toBe('INTERNAL');
  expect(JSON.stringify(res.body)).not.toContain('secret-sql-detail');
});

test('DomainError maps through the status table', async () => {
  const res = await call(app, null, 'GET', '/_missing');
  expect(res.status).toBe(404);
  expect(errorCode(res.body)).toBe('NOT_FOUND');
});
