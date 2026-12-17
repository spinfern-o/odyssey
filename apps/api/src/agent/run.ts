import { generateText, NoSuchToolError, stepCountIs } from 'ai';
import type { AssistantDeps } from '../domain/assistant';
import { assistantFor } from '../domain/assistant';
import type { ProposalView } from '../domain/schemas';
import { MAX_STEPS, REPLIES, TOOL_BUDGET, TURN_TIMEOUT_MS } from './limits';
import type { NamedModel } from './models';
import type { StopReason } from './limits';
import { SYSTEM_PROMPT } from './prompt';
import type { ChatMessage, TurnResult } from './schemas';
import { agentFailure, buildTools, newRecorder } from './tools';

export interface TurnDeps extends AssistantDeps {
  /** Ordered: the first is tried first. A later one runs only if every earlier call failed before anything ran. */
  models: readonly NamedModel[];
  /** Defaults to TURN_TIMEOUT_MS per attempt; tests inject a short one. */
  timeoutMs?: number;
  /**
   * Called with the raw error when a model call fails (not on a timeout), so a caller that asks (the eval) can print a scrubbed
   * diagnostic. It is never part of TurnResult or the HTTP response; callers must scrub it before showing it.
   */
  onProviderError?: (info: { modelId: string; error: unknown }) => void;
}

interface Attempt {
  reply: string;
  stoppedBy: StopReason;
  recorder: ReturnType<typeof newRecorder>;
  /** Tool executions that began, read from the budget the tools themselves decrement (not from what finished and was recorded). */
  toolsStarted: number;
}

/** One model, one full set of limits. Steps are recorded by the tools themselves, so they survive a model failure mid-turn. */
async function attempt(deps: TurnDeps, { id, model }: NamedModel, messages: ChatMessage[]): Promise<Attempt> {
  const budget = { remaining: TOOL_BUDGET };
  const recorder = newRecorder();
  const tools = buildTools(deps, budget, recorder);
  const signal = AbortSignal.timeout(deps.timeoutMs ?? TURN_TIMEOUT_MS);
  const finish = (reply: string, stoppedBy: StopReason): Attempt => ({ reply, stoppedBy, recorder, toolsStarted: TOOL_BUDGET - budget.remaining });
  try {
    const result = await generateText({
      model,
      instructions: SYSTEM_PROMPT,
      messages,
      tools,
      stopWhen: stepCountIs(MAX_STEPS),
      maxRetries: 0,
      abortSignal: signal,
      // Unknown tools and invalid inputs are not executed; record them and let the SDK report them to the model.
      repairToolCall: ({ toolCall, error }) => {
        const output = agentFailure(NoSuchToolError.isInstance(error) ? 'UNKNOWN_TOOL' : 'INVALID_TOOL_INPUT');
        recorder.record({ tool: toolCall.toolName, input: toolCall.input, output, ok: false });
        return Promise.resolve(null);
      },
    });
    const text = result.text.trim();
    const endedOnToolCalls = result.steps.at(-1)?.toolCalls.length !== 0;
    if (text !== '') return finish(text, 'model');
    if (endedOnToolCalls) {
      const stoppedBy = recorder.steps.some((s) => !s.output.ok && s.output.code === 'TOOL_LIMIT') ? 'tool_limit' : 'step_limit';
      return finish(REPLIES[stoppedBy], stoppedBy);
    }
    return finish(REPLIES.empty, 'empty');
  } catch (error) {
    const stoppedBy = signal.aborted ? 'timeout' : 'error';
    if (stoppedBy === 'error') deps.onProviderError?.({ modelId: id, error });
    return finish(REPLIES[stoppedBy], stoppedBy);
  }
}

/**
 * Safe to hand to the next model: the provider failed and nothing happened. "Nothing" is judged three ways, so it does
 * not depend on SDK timing: no recorded step, no proposal, and no tool execution even started (a tool still running
 * when the turn aborted has spent budget but recorded nothing yet).
 */
const failedBeforeAnything = (a: Attempt): boolean =>
  (a.stoppedBy === 'error' || a.stoppedBy === 'timeout') && a.recorder.steps.length === 0 && a.recorder.proposalIds.length === 0 && a.toolsStarted === 0;

/**
 * One bounded assistant turn. Models are tried in order, moving on only after a provider failure that happened before
 * any tool step or proposal; once anything ran, the turn stops and says so, so a retry cannot duplicate a proposal.
 * Proposals are re-read from the database. Nothing here can apply a change.
 */
export async function runTurn(deps: TurnDeps, messages: ChatMessage[]): Promise<TurnResult> {
  let used = 0;
  let last: Attempt | undefined;
  for (const [i, named] of deps.models.entries()) {
    used = i;
    last = await attempt(deps, named, messages);
    if (!failedBeforeAnything(last)) break;
  }
  const answered = deps.models[used];
  if (last === undefined || answered === undefined) throw new Error('runTurn needs at least one model');
  const { recorder } = last;
  let { reply } = last;

  // Each re-read on its own: one unreadable proposal must not drop the turn, its steps or the other proposals.
  const domain = assistantFor(deps);
  const reads = await Promise.allSettled(recorder.proposalIds.map((id) => domain.getProposal(id)));
  const proposals: ProposalView[] = reads.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
  if (proposals.length < reads.length) reply = `${reply}\n\n${REPLIES.proposals_unreadable}`;
  return { reply, stoppedBy: last.stoppedBy, model: answered.id, fallbackUsed: used > 0, steps: recorder.steps, proposals };
}
