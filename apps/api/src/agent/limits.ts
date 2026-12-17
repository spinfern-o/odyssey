// Every bound and fixed message of the assistant, in one place. Code, schemas and tests import these.

/** Model calls per turn (AI SDK steps). */
export const MAX_STEPS = 4;
/** Tool executions per turn; the next call gets TOOL_LIMIT without running. */
export const TOOL_BUDGET = 4;
/** Tool calls recorded per turn, including the truncation marker: the full budget in every step; more is a misbehaving model. */
export const MAX_RECORDED_STEPS = TOOL_BUDGET * MAX_STEPS;
export const TURN_TIMEOUT_MS = 20_000;
export const MAX_MESSAGE_CHARS = 2000;
export const MAX_MESSAGES = 20;
// The only copies of the default model ids. Both support tool calling per the providers' docs. The Groq id comes from
// listing the models a real key can use (2026-12-16): the docs also listed llama-3.3-70b-versatile, which answered 404 for
// that account. Alternatives that key could use: openai/gpt-oss-20b and qwen/qwen3.8-27b. Google's model page lists
// gemini-3.6-flash with function calling and a free tier (not yet called with a real key).
/** Primary: used when ODY_MODEL is unset or blank. */
export const DEFAULT_GROQ_MODEL_ID = 'openai/gpt-oss-120b';
/** Fallback: used when ODY_FALLBACK_MODEL is unset or blank. */
export const DEFAULT_GEMINI_MODEL_ID = 'gemini-3.6-flash';
/** A provider model id: letters, digits and . _ : -, optionally one "org/name" slash; no "..", at most 100 characters. */
const MODEL_ID = /^[A-Za-z0-9._:-]+(?:\/[A-Za-z0-9._:-]+)?$/;
/**
 * Secret shapes: provider key prefixes (gsk_, AIza, sk-, sk_) and any 24+ run of letters and digits with no separator
 * (long hex or base64-looking tokens). Real ids are words joined by - . _ and stay below that run length. A key pasted
 * into the wrong variable must not reach a URL, a trace or TurnResult.model. ("=" and whitespace fail MODEL_ID anyway.)
 */
const KEY_SHAPED = /^(gsk_|AIza|sk[-_])|[A-Za-z0-9]{24,}/i;
export const isSafeModelId = (id: string): boolean => id.length <= 100 && MODEL_ID.test(id) && !id.includes('..') && !KEY_SHAPED.test(id);
/** The configured id when it is safe, otherwise the default (never an error: a bad env value must not take the assistant down). */
export const resolveModelId = (configured: unknown, defaultId: string): string => {
  const id = typeof configured === 'string' ? configured.trim() : '';
  return isSafeModelId(id) ? id : defaultId;
};

export const STOP_REASONS = ['model', 'empty', 'step_limit', 'tool_limit', 'timeout', 'error'] as const;
export type StopReason = (typeof STOP_REASONS)[number];

/** Failure codes the agent layer adds on top of the domain's error codes. */
export const AGENT_ERROR_CODES = ['TOOL_LIMIT', 'UNKNOWN_TOOL', 'INVALID_TOOL_INPUT', 'STEPS_TRUNCATED', 'ABORTED'] as const;
export type AgentErrorCode = (typeof AGENT_ERROR_CODES)[number];

export const AGENT_ERROR_MESSAGES: Record<AgentErrorCode, string> = {
  TOOL_LIMIT: 'Tool-call limit for this turn reached; nothing was run',
  UNKNOWN_TOOL: 'No such tool; nothing was run',
  INVALID_TOOL_INPUT: 'Tool input did not match the schema; nothing was run',
  STEPS_TRUNCATED: 'Further tool calls in this turn were not recorded',
  ABORTED: 'The turn was stopped before this call ran; nothing was run',
};

/** Generic message for a tool failure that is not a domain error; the cause never reaches the model. */
export const TOOL_FAILED_MESSAGE = 'Tool failed';
/** Tool name on the marker step that ends a truncated record. */
export const TRUNCATED_STEP_TOOL = '(truncated)';

/** Server-written replies and notes. Each names what happened. */
export const REPLIES: Record<Exclude<StopReason, 'model'> | 'proposals_unreadable', string> = {
  empty: 'The assistant returned no reply. Review the steps above.',
  step_limit: 'Stopped: reached the step limit before finishing. Review the steps above.',
  tool_limit: 'Stopped: reached the tool-call limit before finishing. Review the steps above.',
  timeout: 'Stopped: the assistant timed out. Review the steps above; nothing was applied.',
  error: 'Stopped: the language model call failed. Review the steps above; nothing was applied.',
  proposals_unreadable: 'Note: a proposal from this turn could not be re-read and is not shown. Ask again before confirming anything.',
};
