import { join } from 'node:path';
import { count } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { createDb } from '../src/db/client';
import { restaurants } from '../src/db/schema';
import { seed } from '../src/db/seed';

// Migrates and seeds DATABASE_URL (dev database by default). Safe to re-run: it seeds only an empty database.
const url = process.env['DATABASE_URL'] ?? 'postgres://ody:ody@localhost:54329/ody';
const { db, close } = createDb(url, { max: 1 });
try {
  await migrate(db, { migrationsFolder: join(import.meta.dirname, '..', 'drizzle') });
  const [row] = await db.select({ n: count() }).from(restaurants);
  if ((row?.n ?? 0) > 0) {
    console.log('Already seeded; skipping seed.');
  } else {
    await seed(db);
    console.log('Migrated and seeded.');
  }
} finally {
  await close();
}
