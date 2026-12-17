import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildOpenApiDocument, createApp } from '../src/app';
import { createDb } from '../src/db/client';

// postgres.js connects lazily, so no database is needed to describe the API.
const { db, close } = createDb('postgres://unused:unused@localhost:1/unused', { max: 1 });
const doc = buildOpenApiDocument(createApp({ db, clock: () => new Date(), models: [] }));
writeFileSync(join(import.meta.dirname, '..', 'openapi.json'), `${JSON.stringify(doc, null, 2)}\n`);
await close();
