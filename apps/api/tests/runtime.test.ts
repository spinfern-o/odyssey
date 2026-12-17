import { count } from 'drizzle-orm';
import { expect, test } from 'vitest';
import { buildOpenApiDocument, createApp } from '../src/app';
import { restaurants } from '../src/db/schema';
import { assertTestUrl, call, fixedClock, OPEN_INSTANT, resetDb, testDb } from './helpers';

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
  // Another project's test database is still the wrong target.
  expect(() => assertTestUrl('postgres://ody:ody@localhost:54329/billing_test')).toThrow();
});

test('reset refuses a connection to an unexpected database before any destructive SQL', async () => {
  const { db, close } = testDb();
  try {
    await resetDb(db);
    const rows = async () => (await db.select({ n: count() }).from(restaurants))[0]?.n;
    const before = await rows();
    expect(before).toBeGreaterThan(0);
    await expect(resetDb(db, 'billing_test')).rejects.toThrow(/Refusing to reset/);
    expect(await rows()).toBe(before);
  } finally {
    await close();
  }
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
