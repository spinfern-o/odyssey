import type { LanguageModel } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';

type ScriptStep = { toolCalls?: { name: string; input: unknown }[]; text?: string } | 'throw' | 'hang';

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

/**
 * A deterministic model: each provider call consumes the next script step. `prompts` captures every
 * provider-bound prompt, so tests can assert what would have left the server. Running past the end throws;
 * 'hang' waits for the abort signal.
 */
export function scriptedModel(script: ScriptStep[]): { model: LanguageModel; prompts: unknown[] } {
  const prompts: unknown[] = [];
  let call = 0;
  const model = new MockLanguageModelV4({
    doGenerate: (options) => {
      prompts.push(options.prompt);
      const step = script[call];
      call += 1;
      if (step === undefined) return Promise.reject(new Error('scripted model: script exhausted'));
      if (step === 'throw') return Promise.reject(new Error('scripted model: provider failure'));
      // Never answers; settles only when the caller's abort signal fires, like a stalled provider.
      if (step === 'hang') {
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
      return Promise.resolve({
        content: [...text, ...toolCalls],
        finishReason: { unified: toolCalls.length > 0 ? ('tool-calls' as const) : ('stop' as const), raw: undefined },
        usage,
        warnings: [],
      });
    },
  });
  return { model, prompts };
}

/** For apps whose tests never reach the assistant: any model call fails loudly. */
export const noModel = (): LanguageModel => scriptedModel([]).model;
