import { URL } from 'node:url';

// The only databases scripts and tests may touch, and the one place that says where they live.
export const DEV_DB_NAME = 'ody';
export const TEST_DB_NAME = 'ody_test';
const LOCAL_SERVER = 'postgres://ody:ody@localhost:54329';
export const DEFAULT_DEV_URL = `${LOCAL_SERVER}/${DEV_DB_NAME}`;
export const DEFAULT_TEST_URL = `${LOCAL_SERVER}/${TEST_DB_NAME}`;

export const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Exactly `dbName` on this machine. Query and fragment are refused: postgres.js reads host/dbname overrides from
 * them. Messages name the host and database only, never the credentials.
 */
export function assertLocalDbUrl(url: string, dbName: string): string {
  // new URL() silently drops tab/CR/LF; postgres.js parses the raw string, so they must not exist at all.
  if (/[\t\r\n]/.test(url)) throw new Error('Refusing a database URL containing tab, CR or LF');
  if (!URL.canParse(url)) throw new Error('Refusing a database URL that does not parse');
  const parsed = new URL(url);
  const name = parsed.pathname.replace(/^\//, '');
  if (name !== dbName || !LOOPBACK_HOSTS.has(parsed.hostname) || parsed.search !== '' || parsed.hash !== '') {
    throw new Error(`Refusing "${parsed.hostname}/${name}${parsed.search}${parsed.hash}"; only ${dbName} on a loopback host is allowed`);
  }
  return url;
}

/** The development database: the target of db:setup, db:reset and eval. */
export const assertDevUrl = (url: string): string => assertLocalDbUrl(url, DEV_DB_NAME);
