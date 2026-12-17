import { expect, test } from 'vitest';
import { DEFAULT_DEV_URL, DEV_DB_NAME, TEST_DB_NAME, assertDevUrl } from '../src/lib/local-db';

const REFUSED = [
  // The test database is never a reset/eval target.
  `postgres://ody:ody@localhost:54329/${TEST_DB_NAME}`,
  'postgres://ody:ody@localhost:54329/postgres',
  'postgres://ody:ody@db.staging:5432/ody',
  'postgres://ody:ody@10.0.0.5:5432/ody',
  // The host may not look local while the connection goes elsewhere.
  'postgres://ody:ody@localhost:54329/ody?host=db.staging',
  'postgres://ody:ody@localhost:54329/ody?dbname=ody_test',
  'postgres://ody:ody@localhost:54329/ody#prod',
  'postgres://ody:ody@local\thost:54329/ody',
  'postgres://ody:ody@localhost:54329/ody\n',
  'not a url',
];

test.each(REFUSED)('dev guard refuses %j', (url) => {
  expect(() => assertDevUrl(url)).toThrow(/Refusing/);
});

test.each([DEFAULT_DEV_URL, 'postgres://ody:ody@127.0.0.1:54329/ody', 'postgres://ody:ody@[::1]:54329/ody'])('dev guard accepts %s', (url) => {
  expect(assertDevUrl(url)).toBe(url);
});

test('the dev and test database names differ', () => {
  expect(DEV_DB_NAME).not.toBe(TEST_DB_NAME);
});

test('a refusal never prints the credentials', () => {
  expect(() => assertDevUrl('postgres://user:hunter2@db.staging:5432/ody')).toThrow(/^(?!.*hunter2)/s);
});
