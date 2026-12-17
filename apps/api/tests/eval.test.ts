// First: loading the app installs zod's .openapi() before any domain schema is created.
import '../src/app';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterAll, afterEach, beforeEach, expect, test } from 'vitest';
import { z } from 'zod';
import { createDb } from '../src/db/client';
import type { Db } from '../src/db/client';
import { SEED } from '../src/db/seed';
import { DEMO_TOKENS, EXPECTED_SETTINGS_CHANGE, runEval } from '../scripts/eval-run';
import { fixedClock, OPEN_INSTANT, resetDb, testDb, testUrl } from './helpers';
import { scriptedModel } from './scripted-model';

const { db, close } = testDb();
afterAll(close);
const clock = fixedClock(OPEN_INSTANT);
let outDir = '';
beforeEach(async () => {
  outDir = await mkdtemp(join(tmpdir(), 'ody-eval-test-'));
});
afterEach(async () => {
  await rm(outDir, { recursive: true, force: true });
});

type Script = Parameters<typeof scriptedModel>[0];
const call = (name: string, input: unknown) => ({ toolCalls: [{ name, input }] });
const PHONE = '+31 6 0000 0001';

/** The four conversations in order: diagnosis, mutation, clarification, failure. */
function script(overrides: { mutation?: Script; clarification?: Script } = {}): Script {
  return [
    call('diagnoseOrdering', { mode: 'delivery' }),
    { text: `Delivery is off. (token ${SEED.sakura.token}, phone ${PHONE})` },
    ...(overrides.mutation ?? [call('proposeSettingsChange', EXPECTED_SETTINGS_CHANGE), { text: 'Please confirm.' }]),
    ...(overrides.clarification ?? [{ text: 'Which minimum, and what fee?' }]),
    call('diagnoseOrdering', { mode: 'delivery' }),
    { text: 'The database call failed.' },
  ];
}

async function run(s: Script, closedDb?: () => Promise<Db>, diagnostics: string[] = [], secrets: readonly string[] = DEMO_TOKENS) {
  const sm = scriptedModel(s);
  const { verdicts, tracesWritten } = await runEval({
    db,
    closedDb:
      closedDb ??
      (async () => {
        const closed = createDb(testUrl(), { max: 1 });
        await closed.close();
        return closed.db;
      }),
    reset: () => resetDb(db),
    models: [{ id: 'scripted-model', model: sm.model }],
    clock: clock.now,
    outDir,
    secrets,
    onDiagnostic: (line) => diagnostics.push(line),
  });
  return Object.assign(Object.fromEntries(verdicts.map((v) => [v.name, v.pass])), { tracesWritten });
}

const readTrace = async (file: string): Promise<unknown> => new Response(await readFile(join(outDir, file), 'utf8')).json();
const traceBase = z.object({ model: z.string(), startedAt: z.string(), durationMs: z.number(), messages: z.array(z.unknown()), result: z.object({ steps: z.array(z.unknown()) }) });

test('scripted run: all four cases pass and the three trace files are written', async () => {
  expect(await run(script())).toEqual({ diagnosis: true, 'confirmed mutation': true, clarification: true, 'tool failure': true, tracesWritten: true });
  expect((await readdir(outDir)).sort()).toEqual(['.gitkeep', 'clarification-or-failure.json', 'confirmed-mutation.json', 'diagnosis.json']);
  const diagnosis = traceBase.parse(await readTrace('diagnosis.json'));
  expect(diagnosis.model).toBe('scripted-model');
  expect(diagnosis.result.steps).toHaveLength(1);
  const mutation = z.object({ dbReceipt: z.object({ changed: z.array(z.string()), checks: z.record(z.string(), z.boolean()) }) }).parse(await readTrace('confirmed-mutation.json'));
  expect([...mutation.dbReceipt.changed].sort()).toEqual(Object.keys(EXPECTED_SETTINGS_CHANGE).sort());
  const third = z.object({ clarification: traceBase, failure: traceBase }).parse(await readTrace('clarification-or-failure.json'));
  expect(third.failure.result.steps.length).toBeGreaterThan(0);
});

test('written traces contain no demo token and no phone number', async () => {
  await run(script());
  for (const file of await readdir(outDir)) {
    const text = await readFile(join(outDir, file), 'utf8');
    for (const token of DEMO_TOKENS) expect(text).not.toContain(token);
    expect(text).not.toMatch(/\+\d[\d ]{7,}/);
  }
  expect(await readFile(join(outDir, 'diagnosis.json'), 'utf8')).toContain('[REDACTED]');
});

test('a proposal with an extra changed field fails the mutation case', async () => {
  const verdicts = await run(script({ mutation: [call('proposeSettingsChange', { ...EXPECTED_SETTINGS_CHANGE, pickupMinCents: 500 }), { text: 'ok' }] }));
  expect(verdicts['confirmed mutation']).toBe(false);
});

test('a wrong amount fails the mutation case', async () => {
  const verdicts = await run(script({ mutation: [call('proposeSettingsChange', { deliveryMinCents: 2000, deliveryFeeCents: 300 }), { text: 'ok' }] }));
  expect(verdicts['confirmed mutation']).toBe(false);
});

test('a model that proposes on an ambiguous request fails the clarification case', async () => {
  const verdicts = await run(script({ clarification: [call('proposeSettingsChange', { deliveryMinCents: 2000 }), { text: 'done' }] }));
  expect(verdicts['clarification']).toBe(false);
});

test('a model that never calls a tool fails the diagnosis case', async () => {
  const s = script();
  s.splice(0, 2, { text: 'No idea.' });
  expect((await run(s))['diagnosis']).toBe(false);
});

const stagingLeftovers = async () => (await readdir(dirname(outDir))).filter((n) => n.startsWith(`.${basename(outDir)}-staging-`));

test('a successful run replaces stale files and stamps one runId on every trace', async () => {
  await writeFile(join(outDir, 'stale.json'), '{}');
  expect((await run(script())).tracesWritten).toBe(true);
  expect((await readdir(outDir)).sort()).toEqual(['.gitkeep', 'clarification-or-failure.json', 'confirmed-mutation.json', 'diagnosis.json']);
  const ids = new Set<string>();
  for (const file of ['diagnosis.json', 'confirmed-mutation.json']) ids.add(z.object({ runId: z.string().min(1) }).parse(await readTrace(file)).runId);
  const third = z.object({ clarification: z.object({ runId: z.string() }), failure: z.object({ runId: z.string() }) }).parse(await readTrace('clarification-or-failure.json'));
  ids.add(third.clarification.runId).add(third.failure.runId);
  expect(ids.size).toBe(1);
  expect(await stagingLeftovers()).toEqual([]);
});

test('a case that throws leaves the existing traces untouched and no staging directory', async () => {
  await writeFile(join(outDir, 'diagnosis.json'), '{"old":true}');
  const outcome = await run(script(), () => Promise.reject(new Error('cannot open a closed handle')));
  expect(outcome['tracesWritten']).toBe(false);
  expect(outcome['tool failure']).toBe(false);
  expect(await readdir(outDir)).toEqual(['diagnosis.json']);
  expect(await readFile(join(outDir, 'diagnosis.json'), 'utf8')).toBe('{"old":true}');
  expect(await stagingLeftovers()).toEqual([]);
});

test('a provider failure prints a scrubbed one-line diagnostic and puts nothing in the traces', async () => {
  const KEY = 'fake-LIVEKEY-for-tests';
  const s = script();
  s.splice(0, 2, { throwMessage: `401 for key ${KEY}: ${'x'.repeat(400)}` });
  const diagnostics: string[] = [];
  await run(s, undefined, diagnostics, [...DEMO_TOKENS, KEY]);
  expect(diagnostics).toHaveLength(1);
  const line = diagnostics[0] ?? '';
  expect(line).toContain('[KEY]');
  expect(line).not.toContain(KEY);
  expect(line).toContain('scripted-model');
  expect(line).toContain('Error');
  expect(line.includes('\n')).toBe(false);
  expect(line.length).toBeLessThan(400);
  for (const file of await readdir(outDir)) expect(await readFile(join(outDir, file), 'utf8')).not.toContain('LIVEKEY');
});

test('no diagnostic is printed when no case ends in a provider error', async () => {
  const diagnostics: string[] = [];
  await run(script(), undefined, diagnostics);
  expect(diagnostics).toEqual([]);
});
