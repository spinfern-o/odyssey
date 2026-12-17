import { URL } from 'node:url';
import { expect, test } from 'vitest';
import { buildOpenApiDocument, createApp } from '../src/app';
import { createDb } from '../src/db/client';
import { assertTestUrl, call, DEFAULT_TEST_URL, fixedClock, OPEN_INSTANT, resetDb, testDb, testUrl } from './helpers';
import { noModel } from './scripted-model';

test('ready reports database ok', async () => {
  const { db, close } = testDb();
  const app = createApp({ db, clock: fixedClock(OPEN_INSTANT).now, model: noModel() });
  try {
    const res = await call(app, null, 'GET', '/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ database: 'ok' });
  } finally {
    await close();
  }
});

const REFUSED_URLS = [
  'postgres://ody:ody@localhost:54329/ody',
  // Another project's test database is still the wrong target.
  'postgres://ody:ody@localhost:54329/billing_test',
  'postgres://ody:ody@db.staging:5432/ody_test',
  // libpq-style parameters can redirect the connection after the path check.
  'postgres://ody:ody@localhost:54329/ody_test?host=db.staging',
  'postgres://ody:ody@localhost:54329/ody_test?dbname=prod',
  'postgres://ody:ody@localhost:54329/ody_test?dbname=ody',
  'postgres://ody:ody@localhost:54329/ody_test#prod',
  // WHATWG URL strips tab/CR/LF, so the parsed host looks local while postgres.js sees the raw string.
  'postgres://ody:ody@local\thost:54329/ody_test',
  'postgres://ody:ody@localhost:54329/ody_test\n',
];

test.each(REFUSED_URLS)('test helper refuses %s', (url) => {
  expect(() => assertTestUrl(url)).toThrow(/Refusing/);
});

test.each(['postgres://ody:ody@127.0.0.1:54329/ody_test', 'postgres://ody:ody@[::1]:54329/ody_test'])('test helper accepts loopback %s', (url) => {
  expect(assertTestUrl(url)).toBe(url);
});

test('test helper accepts the default test URL', () => {
  expect(assertTestUrl(DEFAULT_TEST_URL)).toBe(DEFAULT_TEST_URL);
});

test('reset refuses a connection to an unexpected database before any destructive SQL', async () => {
  // A connection that skipped the URL guard: the maintenance database has none of our tables, so
  // reaching TRUNCATE would fail with a different error than the identity check.
  const url = new URL(testUrl());
  url.pathname = '/postgres';
  const { db, close } = createDb(url.toString(), { max: 1 });
  try {
    await expect(resetDb(db)).rejects.toThrow(/Refusing to reset "postgres"/);
  } finally {
    await close();
  }
});

test('openapi document lists /ready', async () => {
  const { db, close } = testDb();
  try {
    const doc = buildOpenApiDocument(createApp({ db, clock: fixedClock(OPEN_INSTANT).now, model: noModel() }));
    expect(doc.paths?.['/ready']).toBeDefined();
  } finally {
    await close();
  }
});
