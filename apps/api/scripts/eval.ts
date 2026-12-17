import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { buildModels } from '../src/agent/models';
import { createDb } from '../src/db/client';
import { DEV_DB_NAME } from '../src/lib/local-db';
import { devDbUrl, migrateAndReset } from './dev-db';
import { DEMO_TOKENS, runEval } from './eval-run';

// Real-model evaluation: `pnpm eval`. It resets the dev database, so it only runs against `ody` on a loopback host.
// Keys come from the process environment or from apps/api/.dev.vars (the file wrangler also reads). No key and no
// content of that file is ever printed or written. It uses the same provider builder as the Worker: Groq first,
// then Gemini as the fallback, and at least one key is required.
const apiRoot = join(import.meta.dirname, '..');
const devVars = join(apiRoot, '.dev.vars');
if (existsSync(devVars)) process.loadEnvFile(devVars); // never overrides variables already set

const models = buildModels(process.env);
if (models.length === 0) {
  console.error('Refusing to run: set GROQ_API_KEY and/or GOOGLE_GENERATIVE_AI_API_KEY (process environment or apps/api/.dev.vars); see README.');
  process.exit(1);
}
const secrets = [process.env['GROQ_API_KEY'], process.env['GOOGLE_GENERATIVE_AI_API_KEY']].filter((k): k is string => k !== undefined && k.trim() !== '');

const url = devDbUrl();
const { db, close } = createDb(url, { max: 4 });
try {
  const { verdicts, tracesWritten } = await runEval({
    db,
    closedDb: async () => {
      const closed = createDb(url, { max: 1 });
      await closed.close();
      return closed.db;
    },
    reset: () => migrateAndReset(db),
    models,
    clock: () => new Date(),
    outDir: join(apiRoot, '..', '..', 'traces'),
    secrets: [...DEMO_TOKENS, ...secrets],
  });
  for (const v of verdicts) console.log(`${v.pass ? 'PASS' : 'FAIL'}  ${v.name}: ${v.detail}`);
  console.log(`models in order: ${models.map((m) => m.id).join(', ')}; database ${DEV_DB_NAME}; ${tracesWritten ? 'traces written to traces/' : 'traces/ left untouched: not every trace was produced'}`);
  if (!tracesWritten || verdicts.some((v) => !v.pass)) process.exitCode = 1;
} finally {
  await close();
}
