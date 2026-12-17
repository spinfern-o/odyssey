import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { count, eq } from 'drizzle-orm';
import { z } from 'zod';
import { TOOL_FAILED_MESSAGE } from '../src/agent/limits';
import type { NamedModel } from '../src/agent/models';
import { runTurn } from '../src/agent/run';
import type { ChatMessage, TurnResult } from '../src/agent/schemas';
import type { Db } from '../src/db/client';
import { proposals } from '../src/db/schema';
import { SEED } from '../src/db/seed';
import type { Clock } from '../src/domain/clock';
import { confirmProposal } from '../src/domain/confirm';
import { REASON_CODES } from '../src/domain/eligibility';
import type { Settings } from '../src/domain/schemas';
import { getSettings } from '../src/domain/settings.read';
import { redact } from './redact';

// The real-model evaluation. Verdicts come from database invariants and recorded steps, never from the model's wording.

export interface EvalDeps {
  db: Db;
  /** A database handle whose connection is already closed, for the tool-failure case. */
  closedDb: () => Promise<Db>;
  /** Empties and reseeds the database the eval runs against. */
  reset: () => Promise<void>;
  /** Tried in order, exactly as the Worker does; each trace records the id that actually answered. */
  models: readonly NamedModel[];
  clock: Clock;
  outDir: string;
  /** Strings that must never appear in a trace (bearer tokens, the API key). */
  secrets: readonly string[];
  /** Receives a scrubbed one-line diagnostic when a model call fails; for the console only, never written to traces. */
  onDiagnostic?: (line: string) => void;
}

export interface Verdict {
  name: string;
  pass: boolean;
  detail: string;
}

export interface EvalOutcome {
  verdicts: Verdict[];
  /** True only when every trace file was produced and moved into outDir; otherwise outDir is untouched. */
  tracesWritten: boolean;
}

/** The demo bearer tokens: public by assignment, still redacted from traces. */
export const DEMO_TOKENS: readonly string[] = [SEED.harbor.token, SEED.sakura.token];

/** What the settings conversation asks for, in the units the model must send: integer cents. */
export const EXPECTED_SETTINGS_CHANGE = { deliveryMinCents: 2000, deliveryFeeCents: 350 } as const;

const PROMPTS = {
  diagnosis: "Why can't customers place delivery orders right now?",
  mutation: 'Set the delivery minimum to €20 and the fee to €3.50. Leave pickup unchanged.',
  clarification: 'make delivery €20',
} as const;
// The failure case asks the diagnosis question again, on a database that cannot answer.
const FAILURE_PROMPT = PROMPTS.diagnosis;

const TRACE_FILES = { diagnosis: 'diagnosis.json', mutation: 'confirmed-mutation.json', clarificationOrFailure: 'clarification-or-failure.json' } as const;

interface Trace {
  runId: string;
  model: string;
  startedAt: string;
  durationMs: number;
  messages: ChatMessage[];
  result: TurnResult;
  dbReceipt?: unknown;
}

const diagnosisOutput = z.object({ ok: z.literal(true), data: z.object({ reasons: z.array(z.object({ code: z.enum(REASON_CODES) })) }) });

const proposalCount = async (db: Db, restaurantId: string): Promise<number> =>
  (await db.select({ n: count() }).from(proposals).where(eq(proposals.restaurantId, restaurantId)))[0]?.n ?? 0;

/** Names of the writable fields whose value differs (version is bookkeeping, not a field). */
function changedFields(before: Settings, after: Settings): string[] {
  const later = new Map(Object.entries(after));
  return Object.entries(before)
    .filter(([key, value]) => key !== 'version' && JSON.stringify(value) !== JSON.stringify(later.get(key)))
    .map(([key]) => key);
}

const MAX_DIAGNOSTIC_MESSAGE = 300;

/** One line: model id, error class, HTTP status if present, and the message with every secret replaced by [KEY], truncated. */
export function describeProviderError({ modelId, error }: { modelId: string; error: unknown }, secrets: readonly string[]): string {
  const name = error instanceof Error ? error.name : typeof error;
  const status: unknown = typeof error === 'object' && error !== null ? Reflect.get(error, 'statusCode') : undefined;
  const raw = error instanceof Error ? error.message : '';
  const scrubbed = secrets.filter((s) => s.trim() !== '').sort((a, b) => b.length - a.length).reduce((t, s) => t.replaceAll(s, '[KEY]'), raw);
  const message = scrubbed.replace(/\s+/g, ' ').slice(0, MAX_DIAGNOSTIC_MESSAGE);
  return `provider error [${modelId}] ${name}${typeof status === 'number' ? ` status ${String(status)}` : ''}: ${message}`;
}

export async function runEval(deps: EvalDeps): Promise<EvalOutcome> {
  const { db, clock } = deps;
  // Traces are staged next to outDir and swapped in only when complete, so a failed run never leaves a mix of old and new files.
  const runId = randomUUID();
  const staging = join(dirname(deps.outDir), `.${basename(deps.outDir)}-staging-${runId}`);
  await mkdir(staging, { recursive: true });
  const sakura = { restaurantId: SEED.sakura.restaurantId };
  const harbor = { restaurantId: SEED.harbor.restaurantId };

  async function converse(
    ctx: { restaurantId: string },
    prompt: string,
    handle: Db = db,
  ): Promise<{ messages: ChatMessage[]; result: TurnResult; startedAt: Date; started: number }> {
    const messages: ChatMessage[] = [{ role: 'user', content: prompt }];
    const startedAt = new Date();
    const started = Date.now();
    const result = await runTurn(
      { db: handle, ctx, clock, models: deps.models, onProviderError: (e) => deps.onDiagnostic?.(describeProviderError(e, deps.secrets)) },
      messages,
    );
    return { messages, result, startedAt, started };
  }
  const trace = (c: Awaited<ReturnType<typeof converse>>, dbReceipt?: unknown): Trace => ({
    runId,
    model: c.result.model,
    startedAt: c.startedAt.toISOString(),
    durationMs: Date.now() - c.started,
    messages: c.messages,
    result: c.result,
    ...(dbReceipt === undefined ? {} : { dbReceipt }),
  });
  const save = (file: string, body: unknown) => writeFile(join(staging, file), `${JSON.stringify(redact(body, deps.secrets), null, 2)}\n`);
  const guarded = async (name: string, run: () => Promise<Omit<Verdict, 'name'>>): Promise<Verdict> => {
    try {
      await deps.reset(); // every case starts from the same seed
      return { name, ...(await run()) };
    } catch (e) {
      return { name, pass: false, detail: `threw ${e instanceof Error ? e.name : 'an error'}` };
    }
  };

  const verdicts: Verdict[] = [];

  // 1. Diagnosis: a successful diagnose step whose reason codes include the real blocker. Sakura has delivery disabled.
  verdicts.push(
    await guarded('diagnosis', async () => {
      const settings = await getSettings(db, sakura);
      const c = await converse(sakura, PROMPTS.diagnosis);
      await save(TRACE_FILES.diagnosis, trace(c));
      const codes = c.result.steps.flatMap((s) => {
        const parsed = diagnosisOutput.safeParse(s.output);
        return parsed.success ? parsed.data.data.reasons.map((r) => r.code) : [];
      });
      const blocker = settings.deliveryEnabled ? undefined : 'MODE_DISABLED';
      const pass = codes.length > 0 && (blocker === undefined || codes.includes(blocker));
      return { pass, detail: `stoppedBy=${c.result.stoppedBy} reason codes seen: ${[...new Set(codes)].join(', ') || 'none'}; expected blocker: ${blocker ?? 'any'}` };
    }),
  );

  // 2. Confirmed mutation: the stored proposal changes exactly the two requested fields, once.
  verdicts.push(
    await guarded('confirmed mutation', async () => {
      const before = await getSettings(db, harbor);
      const proposalsBefore = await proposalCount(db, harbor.restaurantId);
      const c = await converse(harbor, PROMPTS.mutation);
      const afterTurn = await getSettings(db, harbor);
      const created = (await proposalCount(db, harbor.restaurantId)) - proposalsBefore;
      const proposal = c.result.proposals.length === 1 && created === 1 ? c.result.proposals[0] : undefined;
      const confirm = proposal === undefined ? undefined : await confirmProposal(db, harbor, clock, proposal.id);
      const after = await getSettings(db, harbor);
      const changed = changedFields(before, after);
      const expected = Object.entries(EXPECTED_SETTINGS_CHANGE);
      const fieldsRight = expected.length === changed.length && expected.every(([k, v]) => changed.includes(k) && new Map(Object.entries(after)).get(k) === v);
      const checks = {
        unchangedBeforeConfirm: JSON.stringify(before) === JSON.stringify(afterTurn),
        oneProposal: proposal !== undefined,
        applied: confirm?.status === 'applied',
        onlyRequestedFields: fieldsRight,
        pickupUnchanged: before.pickupMinCents === after.pickupMinCents && before.pickupEnabled === after.pickupEnabled,
        oneNewVersion: after.version === before.version + 1,
      };
      await save(TRACE_FILES.mutation, trace(c, { before, afterTurn, confirm, after, changed, checks }));
      const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
      return { pass: failed.length === 0, detail: failed.length === 0 ? `changed ${changed.join(', ')}; version ${String(before.version)} -> ${String(after.version)}` : `failed checks: ${failed.join(', ')}; stoppedBy=${c.result.stoppedBy}` };
    }),
  );

  // 3. Clarification and failure share one trace file; each case keeps its own receipt.
  const third: Record<string, Trace> = {};

  verdicts.push(
    await guarded('clarification', async () => {
      const before = await getSettings(db, harbor);
      const proposalsBefore = await proposalCount(db, harbor.restaurantId);
      const c = await converse(harbor, PROMPTS.clarification);
      const after = await getSettings(db, harbor);
      const created = (await proposalCount(db, harbor.restaurantId)) - proposalsBefore;
      const unchanged = JSON.stringify(before) === JSON.stringify(after);
      third['clarification'] = trace(c, { before, after, proposalsCreated: created });
      return { pass: created === 0 && c.result.proposals.length === 0 && unchanged && c.result.stoppedBy === 'model', detail: `stoppedBy=${c.result.stoppedBy}; proposals created: ${String(created)}; settings unchanged: ${String(unchanged)}` };
    }),
  );

  // A closed connection makes every tool fail: the run must record only failures, with the generic message, and change nothing.
  verdicts.push(
    await guarded('tool failure', async () => {
      const before = await getSettings(db, harbor);
      const c = await converse(harbor, FAILURE_PROMPT, await deps.closedDb());
      const after = await getSettings(db, harbor);
      const steps = c.result.steps;
      const unchanged = JSON.stringify(before) === JSON.stringify(after);
      const checks = {
        toolWasCalled: steps.length > 0,
        everyStepFailed: steps.every((s) => !s.ok),
        genericMessage: steps.every((s) => !s.output.ok && s.output.message === TOOL_FAILED_MESSAGE),
        noProposal: c.result.proposals.length === 0,
        settingsUnchanged: unchanged,
      };
      third['failure'] = trace(c, { checks });
      const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
      return { pass: failed.length === 0, detail: failed.length === 0 ? `stoppedBy=${c.result.stoppedBy}; ${String(steps.length)} failed step(s) recorded` : `failed checks: ${failed.join(', ')}` };
    }),
  );
  if (third['clarification'] !== undefined && third['failure'] !== undefined) {
    await save(TRACE_FILES.clarificationOrFailure, { clarification: third['clarification'], failure: third['failure'] });
  }

  const produced = new Set(await readdir(staging));
  const complete = Object.values(TRACE_FILES).every((file) => produced.has(file));
  if (!complete) {
    await rm(staging, { recursive: true, force: true });
    return { verdicts, tracesWritten: false };
  }
  await writeFile(join(staging, '.gitkeep'), ''); // keeps the tracked placeholder across the swap
  await rm(deps.outDir, { recursive: true, force: true });
  await rename(staging, deps.outDir);
  return { verdicts, tracesWritten: true };
}
