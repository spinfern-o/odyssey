import type { LanguageModel } from 'ai';
import type { NamedModel } from '../src/agent/models';
import { MockLanguageModelV4 } from 'ai/test';

type Reply = { toolCalls?: { name: string; input: unknown }[]; text?: string };
/** `before` runs when the model is called for this step, before it answers (to change the DB mid-turn). */
type ScriptStep = ((Reply & { hang?: false }) | { hang: true }) & { before?: () => Promise<void> } | { throwMessage: string } | 'throw' | 'hang';

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

/**
 * A deterministic model: each provider call consumes the next script step. `prompts` captures every
 * provider-bound prompt, so tests can assert what would have left the server. Running past the end throws;
 * a hang waits for the abort signal.
 */
export function scriptedModel(script: ScriptStep[]): { model: LanguageModel; prompts: unknown[] } {
  const prompts: unknown[] = [];
  let call = 0;
  const model = new MockLanguageModelV4({
    doGenerate: async (options) => {
      prompts.push(options.prompt);
      const step = script[call];
      call += 1;
      if (step === undefined) throw new Error('scripted model: script exhausted');
      if (step === 'throw') throw new Error('scripted model: provider failure');
      if (step !== 'hang' && 'throwMessage' in step) throw new Error(step.throwMessage);
      if (step !== 'hang' && !('throwMessage' in step)) await step.before?.();
      // Never answers; settles only when the caller's abort signal fires, like a stalled provider.
      if (step === 'hang' || step.hang === true) {
        return new Promise((_, reject) => {
          options.abortSignal?.addEventListener('abort', () => {
            reject(new Error('scripted model: aborted'));
          });
        });
      }
      const toolCalls = (step.toolCalls ?? []).map((tc, i) => ({
        type: 'tool-call' as const,
        toolCallId: `call-${String(call)}-${String(i)}`,
        toolName: tc.name,
        input: JSON.stringify(tc.input),
      }));
      const text = step.text === undefined ? [] : [{ type: 'text' as const, text: step.text }];
      return {
        content: [...text, ...toolCalls],
        finishReason: { unified: toolCalls.length > 0 ? ('tool-calls' as const) : ('stop' as const), raw: undefined },
        usage,
        warnings: [],
      };
    },
  });
  return { model, prompts };
}

/** For apps whose tests never reach the assistant: any model call fails loudly. */
export const noModels = (): NamedModel[] => [{ id: 'none', model: scriptedModel([]).model }];
