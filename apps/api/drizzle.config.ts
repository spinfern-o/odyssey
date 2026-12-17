import { defineConfig } from 'drizzle-kit';
import { assertDevUrl, DEFAULT_DEV_URL } from './src/lib/local-db';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
  dbCredentials: {
    url: assertDevUrl(process.env['DATABASE_URL'] ?? DEFAULT_DEV_URL),
  },
});
