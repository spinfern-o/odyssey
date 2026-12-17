import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { createDb } from '../src/db/client';
import { assertCurrentDatabase } from '../src/db/reset';
import { assertDevUrl, DEFAULT_DEV_URL, DEFAULT_TEST_URL, DEV_DB_NAME, LOCAL_DB_PORT, TEST_DB_NAME } from '../src/lib/local-db';
import { migrateAndReset } from '../scripts/dev-db';
import { testUrl } from './helpers';

const repoFile = (...parts: string[]): string => readFileSync(join(import.meta.dirname, '..', '..', '..', ...parts), 'utf8');

const withUrl = (base: string, edit: (u: URL) => void): string => {
  const u = new URL(base);
  edit(u);
  return u.toString();
};
const SECRET = 'hunter2';

const REFUSED: Record<string, string> = {
  'the test database': DEFAULT_TEST_URL,
  'the maintenance database': withUrl(DEFAULT_DEV_URL, (u) => void (u.pathname = '/postgres')),
  'a remote host': withUrl(DEFAULT_DEV_URL, (u) => void (u.hostname = 'db.staging')),
  'a private address': withUrl(DEFAULT_DEV_URL, (u) => void (u.hostname = '10.0.0.5')),
  'the default Postgres port': withUrl(DEFAULT_DEV_URL, (u) => void (u.port = '5432')),
  'no port': withUrl(DEFAULT_DEV_URL, (u) => void (u.port = '')).replace(`:${LOCAL_DB_PORT}`, ''),
  'a query override': `${DEFAULT_DEV_URL}?host=db.staging`,
  'a dbname override': `${DEFAULT_DEV_URL}?dbname=${TEST_DB_NAME}`,
  'a fragment': `${DEFAULT_DEV_URL}#prod`,
  'a tab in the host': DEFAULT_DEV_URL.replace('localhost', 'local\thost'),
  'a trailing newline': `${DEFAULT_DEV_URL}\n`,
  'text that is not a URL': 'not a url',
};

test.each(Object.entries(REFUSED))('dev guard refuses %s', (_, url) => {
  expect(() => assertDevUrl(url)).toThrow(/Refusing/);
});

test('dev guard refuses a port-less loopback URL', () => {
  expect(() => assertDevUrl(`postgres://ody:ody@127.0.0.1/${DEV_DB_NAME}`)).toThrow(/Refusing/);
  expect(() => assertDevUrl(`postgres://ody:ody@localhost:5432/${DEV_DB_NAME}`)).toThrow(/Refusing/);
});

test.each([DEFAULT_DEV_URL, withUrl(DEFAULT_DEV_URL, (u) => void (u.hostname = '127.0.0.1')), withUrl(DEFAULT_DEV_URL, (u) => void (u.hostname = '[::1]'))])('dev guard accepts %s', (url) => {
  expect(assertDevUrl(url)).toBe(url);
});

test.each([`${DEFAULT_DEV_URL}?password=${SECRET}`, `${DEFAULT_DEV_URL}?host=db.staging`, `${DEFAULT_DEV_URL}#${SECRET}`, `postgres://user:${SECRET}@db.staging:5432/ody`])(
  'a refusal prints only host:port/dbname: %s',
  (url) => {
    let message = '';
    try {
      assertDevUrl(url);
    } catch (e) {
      message = e instanceof Error ? e.message : '';
    }
    expect(message).toMatch(/Refusing/);
    expect(message).not.toContain(SECRET);
    expect(message).not.toContain('user');
    expect(message).not.toContain('ody:ody');
    if (url.includes('?host=')) expect(message).not.toContain('db.staging');
  },
);

test('the dev and test database names differ', () => {
  expect(DEV_DB_NAME).not.toBe(TEST_DB_NAME);
});

test('LOCAL_DB_PORT is the port compose.yaml publishes', () => {
  const compose = readFileSync(join(import.meta.dirname, '..', '..', '..', 'compose.yaml'), 'utf8');
  expect(/"127\.0\.0\.1:(\d+):5432"/.exec(compose)?.[1]).toBe(LOCAL_DB_PORT);
});

test('migrateAndReset on the wrong database throws before any migration runs, touching nothing real', async () => {
  // A real handle that never connects (postgres.js is lazy) wrapped so only the identity query is answered, as the
  // maintenance database. Any other use of the handle (migration, transaction, select) is recorded and fails the test.
  const { db, close } = createDb(testUrl(), { max: 1 });
  const used: string[] = [];
  const wrongDb = new Proxy(db, {
    get(target, prop) {
      used.push(String(prop));
      if (prop === 'execute') return () => Promise.resolve([{ name: 'postgres' }]);
      const value: unknown = Reflect.get(target, prop);
      return value;
    },
  });
  try {
    await expect(migrateAndReset(wrongDb)).rejects.toThrow(/Refusing to reset "postgres"/);
    expect(used).toEqual(['execute']);
  } finally {
    await close();
  }
});

test('assertCurrentDatabase accepts the named database', async () => {
  const { db, close } = createDb(testUrl(), { max: 1 });
  try {
    await expect(assertCurrentDatabase(db, TEST_DB_NAME)).resolves.toBeUndefined();
  } finally {
    await close();
  }
});

test('.dev.vars.example (the committed example) points at the default dev URL', () => {
  const example = readFileSync(join(import.meta.dirname, '..', '.dev.vars.example'), 'utf8');
  expect(/^DATABASE_URL=(.*)$/m.exec(example)?.[1]).toBe(DEFAULT_DEV_URL);
});

test('docker/init.sql creates the dev and the test database', () => {
  const init = repoFile('docker', 'init.sql');
  expect(init).toContain(`CREATE DATABASE ${DEV_DB_NAME};`);
  expect(init).toContain(`CREATE DATABASE ${TEST_DB_NAME};`);
});
