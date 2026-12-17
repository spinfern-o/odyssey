import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAnthropic } from '@ai-sdk/anthropic';
import { DEFAULT_MODEL_ID } from '../src/agent/limits';
import { buildOpenApiDocument, createApp } from '../src/app';
import { createDb } from '../src/db/client';

// postgres.js connects lazily, so no database is needed to describe the API.
const { db, close } = createDb('postgres://unused:unused@localhost:1/unused', { max: 1 });
// The provider is never called while describing routes, so no key is needed.
const model = createAnthropic({ apiKey: 'unused' })(DEFAULT_MODEL_ID);
const doc = buildOpenApiDocument(createApp({ db, clock: () => new Date(), model }));
writeFileSync(join(import.meta.dirname, '..', 'openapi.json'), `${JSON.stringify(doc, null, 2)}\n`);
await close();
