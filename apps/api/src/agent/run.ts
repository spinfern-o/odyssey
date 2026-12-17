import { generateText, NoSuchToolError, stepCountIs } from 'ai';
import type { LanguageModel } from 'ai';
import type { AssistantDeps } from '../domain/assistant';
import { assistantFor } from '../domain/assistant';
import type { ProposalView } from '../domain/schemas';
import { MAX_STEPS, REPLIES, TOOL_BUDGET, TURN_TIMEOUT_MS } from './limits';
import type { StopReason } from './limits';
import { SYSTEM_PROMPT } from './prompt';
import type { ChatMessage, TurnResult } from './schemas';
import { agentFailure, buildTools, newRecorder } from './tools';

export interface TurnDeps extends AssistantDeps {
  model: LanguageModel;
  /** Defaults to TURN_TIMEOUT_MS; tests inject a short one. */
  timeoutMs?: number;
}

/**
 * One bounded assistant turn. Steps are recorded by the tools themselves, so they survive a model
 * failure mid-turn. Proposals are re-read from the database. Nothing here can apply a change.
 */
export async function runTurn(deps: TurnDeps, messages: ChatMessage[]): Promise<TurnResult> {
  const budget = { remaining: TOOL_BUDGET };
  const recorder = newRecorder();
  const tools = buildTools(deps, budget, recorder);
  const signal = AbortSignal.timeout(deps.timeoutMs ?? TURN_TIMEOUT_MS);

  let reply: string;
  let stoppedBy: StopReason;
  try {
    const result = await generateText({
      model: deps.model,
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
    if (text !== '') {
      reply = text;
      stoppedBy = 'model';
    } else if (endedOnToolCalls) {
      stoppedBy = recorder.steps.some((s) => !s.output.ok && s.output.code === 'TOOL_LIMIT') ? 'tool_limit' : 'step_limit';
      reply = REPLIES[stoppedBy];
    } else {
      stoppedBy = 'empty';
      reply = REPLIES.empty;
    }
  } catch {
    stoppedBy = signal.aborted ? 'timeout' : 'error';
    reply = REPLIES[stoppedBy];
  }

  // Each re-read on its own: one unreadable proposal must not drop the turn, its steps or the other proposals.
  const domain = assistantFor(deps);
  const reads = await Promise.allSettled(recorder.proposalIds.map((id) => domain.getProposal(id)));
  const proposals: ProposalView[] = reads.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
  if (proposals.length < reads.length) reply = `${reply}\n\n${REPLIES.proposals_unreadable}`;
  return { reply, stoppedBy, steps: recorder.steps, proposals };
}
