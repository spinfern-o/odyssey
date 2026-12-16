import { expect, test } from 'vitest';
import { buildOpenApiDocument, createApp } from '../src/app';
import { assertTestUrl, call, fixedClock, OPEN_INSTANT, testDb } from './helpers';

test('ready reports database ok', async () => {
  const { db, close } = testDb();
  const app = createApp({ db, clock: fixedClock(OPEN_INSTANT).now });
  try {
    const res = await call(app, null, 'GET', '/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ database: 'ok' });
  } finally {
    await close();
  }
});

test('test helper refuses a non-test database', () => {
  expect(() => assertTestUrl('postgres://ody:ody@localhost:54329/ody')).toThrow();
});

test('openapi document lists /ready', async () => {
  const { db, close } = testDb();
  try {
    const doc = buildOpenApiDocument(createApp({ db, clock: fixedClock(OPEN_INSTANT).now }));
    expect(doc.paths?.['/ready']).toBeDefined();
  } finally {
    await close();
  }
});
