import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createAnthropic } from '@ai-sdk/anthropic';
import { resolveModelId } from '../src/agent/limits';
import { createDb } from '../src/db/client';
import { DEV_DB_NAME } from '../src/lib/local-db';
import { devDbUrl, migrateAndReset } from './dev-db';
import { DEMO_TOKENS, runEval } from './eval-run';

// Real-model evaluation: `pnpm eval`. It resets the dev database, so it only runs against `ody` on a loopback host.
// The key comes from the process environment or from apps/api/.dev.vars (the file wrangler also reads). Neither the key
// nor the file's contents are ever printed or written.
const apiRoot = join(import.meta.dirname, '..');
const devVars = join(apiRoot, '.dev.vars');
if (existsSync(devVars)) process.loadEnvFile(devVars); // never overrides variables already set

const apiKey = process.env['ANTHROPIC_API_KEY'];
if (apiKey === undefined || apiKey.trim() === '') {
  console.error('Refusing to run: ANTHROPIC_API_KEY is not set. Put it in apps/api/.dev.vars or export it; see README.');
  process.exit(1);
}

const url = devDbUrl();
const modelId = resolveModelId(process.env['ODY_MODEL']);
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
    model: createAnthropic({ apiKey })(modelId),
    modelId,
    clock: () => new Date(),
    outDir: join(apiRoot, '..', '..', 'traces'),
    secrets: [...DEMO_TOKENS, apiKey],
  });
  for (const v of verdicts) console.log(`${v.pass ? 'PASS' : 'FAIL'}  ${v.name}: ${v.detail}`);
  console.log(`model ${modelId}; database ${DEV_DB_NAME}; ${tracesWritten ? 'traces written to traces/' : 'traces/ left untouched: not every trace was produced'}`);
  if (!tracesWritten || verdicts.some((v) => !v.pass)) process.exitCode = 1;
} finally {
  await close();
}
