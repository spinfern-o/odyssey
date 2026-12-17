import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { buildModels, modelKeys, NO_MODEL_MESSAGE } from '../src/agent/models';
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
  console.error(`Refusing to run: ${NO_MODEL_MESSAGE} in the process environment or apps/api/.dev.vars; see README.`);
  process.exit(1);
}

// Startup check: which providers are configured and which model ids they resolved to (ids only, never keys).
const providerOf = (m: (typeof models)[number]): string => (typeof m.model === 'string' ? 'unknown' : m.model.provider);
console.log(`providers in order: ${models.map((m, i) => `${i === 0 ? 'primary' : 'fallback'} ${providerOf(m)} ${m.id}`).join('; ')}`);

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
    secrets: [...DEMO_TOKENS, ...modelKeys(process.env)],
    onDiagnostic: (line) => { console.log(`DIAG  ${line}`); },
  });
  for (const v of verdicts) console.log(`${v.pass ? 'PASS' : 'FAIL'}  ${v.name}: ${v.detail}`);
  console.log(`models in order: ${models.map((m) => m.id).join(', ')}; database ${DEV_DB_NAME}; ${tracesWritten ? 'traces written to traces/' : 'traces/ left untouched: not every trace was produced'}`);
  if (!tracesWritten || verdicts.some((v) => !v.pass)) process.exitCode = 1;
} finally {
  await close();
}
