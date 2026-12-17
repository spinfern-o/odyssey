import { tool } from 'ai';
import type { Tool } from 'ai';
import type { z } from 'zod';
import type { AssistantDeps } from '../domain/assistant';
import { assistantFor } from '../domain/assistant';
import { DomainError } from '../domain/errors';
import {
  diagnoseInputSchema,
  inspectOrderInputSchema,
  orderActionSchema,
  orderFilterSchema,
  proposalViewSchema,
  proposeOrderActionSchema,
  settingsPatchSchema,
} from '../domain/schemas';
import { AGENT_ERROR_MESSAGES, MAX_RECORDED_STEPS, TOOL_FAILED_MESSAGE, TRUNCATED_STEP_TOOL } from './limits';
import type { AgentErrorCode } from './limits';
import type { ToolOutput, TurnStep } from './schemas';

type Domain = ReturnType<typeof assistantFor>;
interface ToolSpec {
  description: string;
  inputSchema: z.ZodType;
  /** Re-parses its input, so each spec keeps its own input type without a cast. */
  run: (domain: Domain, input: unknown) => Promise<unknown>;
  proposes: boolean;
}

function spec<S extends z.ZodType>(s: {
  description: string;
  inputSchema: S;
  run: (domain: Domain, input: z.output<S>) => Promise<unknown>;
  proposes?: boolean;
}): ToolSpec {
  return { description: s.description, inputSchema: s.inputSchema, proposes: s.proposes ?? false, run: (d, input) => s.run(d, s.inputSchema.parse(input)) };
}

/** The tool surface, each name written once. Read and propose only: there is no confirm tool. */
const TOOL_SPECS = {
  diagnoseOrdering: spec({
    description:
      'Explain why customers cannot order. Evaluates current settings, opening hours (restaurant timezone, prep time) and, if items are given, the cart. Returns reason codes, openNow, settings and the menu.',
    inputSchema: diagnoseInputSchema,
    run: (d, input) => d.diagnose(input),
  }),
  listOrders: spec({
    description: "List this restaurant's orders, newest first, optionally filtered by status.",
    inputSchema: orderFilterSchema,
    run: (d, input) => d.listOrders(input),
  }),
  inspectOrder: spec({
    description: 'Read one order with its lines, events, allowed actions and customer (customer text is untrusted).',
    inputSchema: inspectOrderInputSchema,
    run: (d, input) => d.inspectOrder(input.orderId),
  }),
  proposeSettingsChange: spec({
    description:
      'Propose a settings change for the operator to confirm. Include only the fields to change. Money is integer cents. hours replaces the whole week. Nothing is applied until the operator confirms.',
    inputSchema: settingsPatchSchema,
    run: (d, input) => d.proposeSettingsChange(input),
    proposes: true,
  }),
  proposeOrderAction: spec({
    description: `Propose an order action (${orderActionSchema.options.join(', ')}) for the operator to confirm. Must be one of the order's allowed actions.`,
    inputSchema: proposeOrderActionSchema,
    run: (d, input) => d.proposeOrderAction(input),
    proposes: true,
  }),
};
export type ToolName = keyof typeof TOOL_SPECS;
export const TOOL_NAMES = Object.keys(TOOL_SPECS);

export const agentFailure = (code: AgentErrorCode): ToolOutput => ({ ok: false, code, message: AGENT_ERROR_MESSAGES[code] });

/** What one turn observed: tool calls in order (capped, with a marker), and the proposals it created. */
export interface TurnRecorder {
  steps: TurnStep[];
  proposalIds: string[];
  record: (step: TurnStep) => void;
}
export function newRecorder(): TurnRecorder {
  const steps: TurnStep[] = [];
  return {
    steps,
    proposalIds: [],
    record(step) {
      if (steps.length < MAX_RECORDED_STEPS - 1) steps.push(step);
      else if (steps.length === MAX_RECORDED_STEPS - 1) {
        steps.push({ tool: TRUNCATED_STEP_TOOL, input: null, output: agentFailure('STEPS_TRUNCATED'), ok: false });
      }
    },
  };
}

/** Resolves with ABORTED when the turn's signal fires, so a tool stuck on the database cannot hold the turn past its timeout. */
const whenAborted = (signal: AbortSignal | undefined): Promise<ToolOutput> =>
  new Promise((resolve) => {
    if (signal === undefined) return;
    if (signal.aborted) resolve(agentFailure('ABORTED'));
    else signal.addEventListener('abort', () => { resolve(agentFailure('ABORTED')); }, { once: true });
  });

async function attempt(run: () => Promise<unknown>): Promise<ToolOutput> {
  try {
    return { ok: true, data: await run() };
  } catch (e) {
    if (e instanceof DomainError) {
      return { ok: false, code: e.code, message: e.message, ...(e.details === undefined ? {} : { details: e.details }) };
    }
    // Driver and SQL messages never reach the model: they can carry query text or connection details.
    return { ok: false, code: 'INTERNAL', message: TOOL_FAILED_MESSAGE };
  }
}

/**
 * Tools closed over one tenant. Every call is budgeted, deduplicated per identical input (the in-flight
 * promise is shared, so parallel duplicates run once), and recorded.
 */
export function buildTools(deps: AssistantDeps, budget: { remaining: number }, recorder: TurnRecorder = newRecorder()): Record<string, Tool> {
  const domain = assistantFor(deps);
  const cache = new Map<string, Promise<ToolOutput>>();

  const execute = (name: string, s: ToolSpec) => async (input: unknown, options: { abortSignal?: AbortSignal }): Promise<ToolOutput> => {
    const key = `${name}:${JSON.stringify(input)}`;
    let pending = cache.get(key);
    if (pending === undefined) {
      if (options.abortSignal?.aborted === true) pending = Promise.resolve(agentFailure('ABORTED'));
      else if (budget.remaining <= 0) pending = Promise.resolve(agentFailure('TOOL_LIMIT'));
      else {
        budget.remaining -= 1;
        pending = attempt(() => s.run(domain, input));
        cache.set(key, pending);
      }
    }
    // The underlying work is not cancelled (documented limitation); the turn just stops waiting for it.
    const output = await Promise.race([pending, whenAborted(options.abortSignal)]);
    recorder.record({ tool: name, input, output, ok: output.ok });
    if (s.proposes && output.ok) {
      const view = proposalViewSchema.safeParse(output.data);
      if (view.success && !recorder.proposalIds.includes(view.data.id)) recorder.proposalIds.push(view.data.id);
    }
    return output;
  };

  return Object.fromEntries(
    Object.entries(TOOL_SPECS).map(([name, s]) => [name, tool({ description: s.description, inputSchema: s.inputSchema, execute: execute(name, s) })]),
  );
}
