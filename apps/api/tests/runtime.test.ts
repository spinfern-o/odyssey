import { URL } from 'node:url';
import { expect, test } from 'vitest';
import { buildOpenApiDocument, createApp } from '../src/app';
import { createDb } from '../src/db/client';
import { DEFAULT_DEV_URL, DEV_DB_NAME } from '../src/lib/local-db';
import { assertTestUrl, call, DEFAULT_TEST_URL, fixedClock, OPEN_INSTANT, resetDb, testDb, testUrl } from './helpers';
import { noModels } from './scripted-model';

test('ready reports database ok', async () => {
  const { db, close } = testDb();
  const app = createApp({ db, clock: fixedClock(OPEN_INSTANT).now, models: noModels() });
  try {
    const res = await call(app, null, 'GET', '/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ database: 'ok' });
  } finally {
    await close();
  }
});

const variant = (base: string, edit: (u: URL) => void): string => {
  const u = new URL(base);
  edit(u);
  return u.toString();
};
const REFUSED_URLS = [
  DEFAULT_DEV_URL,
  // Another project's test database is still the wrong target.
  variant(DEFAULT_TEST_URL, (u) => void (u.pathname = '/billing_test')),
  variant(DEFAULT_TEST_URL, (u) => void (u.hostname = 'db.staging')),
  variant(DEFAULT_TEST_URL, (u) => void (u.port = '5432')),
  // libpq-style parameters can redirect the connection after the path check.
  `${DEFAULT_TEST_URL}?host=db.staging`,
  `${DEFAULT_TEST_URL}?dbname=prod`,
  `${DEFAULT_TEST_URL}?dbname=${DEV_DB_NAME}`,
  `${DEFAULT_TEST_URL}#prod`,
  // WHATWG URL strips tab/CR/LF, so the parsed host looks local while postgres.js sees the raw string.
  DEFAULT_TEST_URL.replace('localhost', 'local\thost'),
  `${DEFAULT_TEST_URL}\n`,
];

test.each(REFUSED_URLS)('test helper refuses %j', (url) => {
  expect(() => assertTestUrl(url)).toThrow(/Refusing/);
});

test.each(['127.0.0.1', '[::1]'])('test helper accepts loopback %s', (host) => {
  const url = variant(DEFAULT_TEST_URL, (u) => void (u.hostname = host));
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
    const doc = buildOpenApiDocument(createApp({ db, clock: fixedClock(OPEN_INSTANT).now, models: noModels() }));
    expect(doc.paths?.['/ready']?.get).toMatchObject({ responses: { '200': expect.anything() } });
  } finally {
    await close();
  }
});
