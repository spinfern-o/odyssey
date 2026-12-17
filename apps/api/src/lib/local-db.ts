import { URL } from 'node:url';

// The only databases scripts and tests may touch, and the one place that says where they live.
export const DEV_DB_NAME = 'ody';
export const TEST_DB_NAME = 'ody_test';
/** The one host port compose.yaml publishes; a test keeps them equal. */
export const LOCAL_DB_PORT = '54329';
const LOCAL_SERVER = `postgres://ody:ody@localhost:${LOCAL_DB_PORT}`;
export const DEFAULT_DEV_URL = `${LOCAL_SERVER}/${DEV_DB_NAME}`;
export const DEFAULT_TEST_URL = `${LOCAL_SERVER}/${TEST_DB_NAME}`;

export const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Exactly `dbName` on a loopback host at LOCAL_DB_PORT, with no query or fragment (postgres.js reads host/dbname
 * overrides from them). A refusal names host:port/dbname only, never the user, password, query or fragment.
 * Residual risk: an SSH tunnel or port forward bound to this local port would still look local.
 */
export function assertLocalDbUrl(url: string, dbName: string): string {
  // new URL() silently drops tab/CR/LF; postgres.js parses the raw string, so they must not exist at all.
  if (/[\t\r\n]/.test(url)) throw new Error('Refusing a database URL containing tab, CR or LF');
  if (!URL.canParse(url)) throw new Error('Refusing a database URL that does not parse');
  const parsed = new URL(url);
  const name = parsed.pathname.replace(/^\//, '');
  const overrides = parsed.search !== '' || parsed.hash !== '';
  if (name !== dbName || !LOOPBACK_HOSTS.has(parsed.hostname) || parsed.port !== LOCAL_DB_PORT || overrides) {
    throw new Error(`Refusing "${parsed.hostname}:${parsed.port}/${name}"${overrides ? ' (query or fragment present)' : ''}; only ${dbName} on a loopback host, port ${LOCAL_DB_PORT}, is allowed`);
  }
  return url;
}

/** The development database: the target of db:setup, db:reset and eval. */
export const assertDevUrl = (url: string): string => assertLocalDbUrl(url, DEV_DB_NAME);
