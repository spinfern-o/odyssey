import { join } from 'node:path';
import { URL, fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { expect, test } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const agentDir = join(repoRoot, 'apps/api/src/agent');

// true = the agent zone must reject the import. The allow-list itself lives in eslint.config.mjs.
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

// Linted in memory under a path inside src/agent/, so the path-scoped zone applies and nothing is written to src/.
test('agent zone is an allow-list', { timeout: 120_000 }, async () => {
  const eslint = new ESLint({
    cwd: repoRoot,
    ruleFilter: ({ ruleId }) => ruleId === 'no-restricted-imports',
    // The file does not exist, so the type-aware project service cannot load it; this rule needs no types.
    overrideConfig: { languageOptions: { parserOptions: { projectService: false, project: null } } },
  });
  const source = CASES.map(([s]) => `import '${s}';\n`).join('');
  const [result] = await eslint.lintText(source, { filePath: join(agentDir, '__boundary_probe.ts') });
  // A parse error or an ignored path would report nothing restricted and pass silently.
  expect(result?.messages.filter((m) => m.fatal === true)).toEqual([]);
  expect(result?.messages.every((m) => m.ruleId === 'no-restricted-imports')).toBe(true);
  const restrictedLines = new Set((result?.messages ?? []).map((m) => m.line));
  const actual = CASES.map(([s], i) => [s, restrictedLines.has(i + 1)]);
  expect(actual).toEqual(CASES);
});

// true = the db zone must reject the import: db/ sits below domain/, http/ and agent/.
const DB_CASES: [string, boolean][] = [
  ['../domain/quotes', true],
  ['../domain', true],
  ['../../src/domain/schemas', true],
  ['../http/errors', true],
  ['../agent/tools', true],
  ['../lib/ttl', false],
  ['./schema', false],
  ['drizzle-orm', false],
];

test('db zone cannot import domain, http or agent', { timeout: 120_000 }, async () => {
  const eslint = new ESLint({
    cwd: repoRoot,
    ruleFilter: ({ ruleId }) => ruleId === 'no-restricted-imports',
    overrideConfig: { languageOptions: { parserOptions: { projectService: false, project: null } } },
  });
  const source = DB_CASES.map(([s]) => `import '${s}';\n`).join('');
  const [result] = await eslint.lintText(source, { filePath: join(repoRoot, 'apps/api/src/db/__boundary_probe.ts') });
  expect(result?.messages.filter((m) => m.fatal === true)).toEqual([]);
  expect(result?.messages.every((m) => m.ruleId === 'no-restricted-imports')).toBe(true);
  const restrictedLines = new Set((result?.messages ?? []).map((m) => m.line));
  expect(DB_CASES.map(([s], i) => [s, restrictedLines.has(i + 1)])).toEqual(DB_CASES);
});
