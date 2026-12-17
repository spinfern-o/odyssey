// First: loading the app installs zod's .openapi() before any domain schema is created.
import '../src/app';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, expect, test } from 'vitest';
import { z } from 'zod';
import { createDb } from '../src/db/client';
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

async function run(s: Script) {
  const sm = scriptedModel(s);
  const verdicts = await runEval({
    db,
    closedDb: async () => {
      const closed = createDb(testUrl(), { max: 1 });
      await closed.close();
      return closed.db;
    },
    reset: () => resetDb(db),
    model: sm.model,
    modelId: 'scripted-model',
    clock: clock.now,
    outDir,
    secrets: DEMO_TOKENS,
  });
  return Object.fromEntries(verdicts.map((v) => [v.name, v.pass]));
}

const readTrace = async (file: string): Promise<unknown> => new Response(await readFile(join(outDir, file), 'utf8')).json();
const traceBase = z.object({ model: z.string(), startedAt: z.string(), durationMs: z.number(), messages: z.array(z.unknown()), result: z.object({ steps: z.array(z.unknown()) }) });

test('scripted run: all four cases pass and the three trace files are written', async () => {
  expect(await run(script())).toEqual({ diagnosis: true, 'confirmed mutation': true, clarification: true, 'tool failure': true });
  expect((await readdir(outDir)).sort()).toEqual(['clarification-or-failure.json', 'confirmed-mutation.json', 'diagnosis.json']);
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
