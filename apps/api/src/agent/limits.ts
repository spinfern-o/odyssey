// Every bound and fixed reply of the assistant, in one place. Code, schemas and tests import these.

/** Model calls per turn (AI SDK steps). */
export const MAX_STEPS = 4;
/** Tool executions per turn; the next call gets TOOL_LIMIT without running. */
export const TOOL_BUDGET = 4;
export const TURN_TIMEOUT_MS = 20_000;
export const MAX_MESSAGE_CHARS = 2000;
export const MAX_MESSAGES = 20;
/** Used when ODY_MODEL is unset. */
export const DEFAULT_MODEL_ID = 'claude-sonnet-5-5';

export const STOP_REASONS = ['model', 'step_limit', 'tool_limit', 'timeout', 'error'] as const;
export type StopReason = (typeof STOP_REASONS)[number];

/** Failure codes the agent layer adds on top of the domain's error codes. */
export const AGENT_ERROR_CODES = ['TOOL_LIMIT', 'UNKNOWN_TOOL', 'INVALID_TOOL_INPUT'] as const;
export type AgentErrorCode = (typeof AGENT_ERROR_CODES)[number];

/** Generic message for a tool failure that is not a domain error; the cause never reaches the model. */
export const TOOL_FAILED_MESSAGE = 'Tool failed';

/** Server-written replies for turns that end without model text. Each names what happened. */
export const REPLIES: Record<Exclude<StopReason, 'model'> | 'empty', string> = {
  step_limit: 'Stopped: reached the step limit before finishing. Review the steps above.',
  tool_limit: 'Stopped: reached the tool-call limit before finishing. Review the steps above.',
  timeout: 'Stopped: the assistant timed out. Review the steps above; nothing was applied.',
  error: 'Stopped: the language model call failed. Review the steps above; nothing was applied.',
  empty: 'The assistant returned no reply. Review the steps above.',
};
