import { existsSync, mkdirSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { URL, fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { expect, test } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const agentDir = join(repoRoot, 'apps/api/src/agent');

// true = the agent zone must reject the import. Only assistant, schemas, errors, ai and zod are allowed.
const CASES: [string, boolean][] = [
  ['../domain/confirm', true],
  ['../http/routes/proposals', true],
  ['../app', true],
  ['../db/schema', true],
  ['../db/client', true],
  ['drizzle-orm', true],
  ['../domain/settings.read', true],
  ['../domain/propose', true],
  ['../domain/assistant', false],
  ['../domain/schemas', false],
  ['../domain/errors', false],
  ['ai', false],
  ['zod', false],
];

// lintText does not apply the path-scoped zone, so lint a real file inside src/agent/.
test('agent zone is an allow-list', { timeout: 120_000 }, async () => {
  const createdDir = !existsSync(agentDir);
  const probe = join(agentDir, `__boundary_probe_${String(process.pid)}.ts`);
  try {
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(probe, CASES.map(([source]) => `import '${source}';\n`).join(''));
    const [result] = await new ESLint({ cwd: repoRoot }).lintFiles([probe]);
    const restrictedLines = new Set(
      (result?.messages ?? []).filter((m) => m.ruleId === 'no-restricted-imports').map((m) => m.line),
    );
    const actual = CASES.map(([source], i) => [source, restrictedLines.has(i + 1)]);
    expect(actual).toEqual(CASES);
  } finally {
    rmSync(probe, { force: true });
    if (createdDir) rmdirSync(agentDir);
  }
});
