import { z } from 'zod';
import { DOMAIN_ERROR_CODES } from '../domain/errors';
import { proposalViewSchema } from '../domain/schemas';
import { AGENT_ERROR_CODES, MAX_MESSAGE_CHARS, MAX_MESSAGES, STOP_REASONS } from './limits';

/** Clients send only plain user/assistant text: no tool calls or results, so history cannot fake an outcome. */
export const chatMessageSchema = z
  .object({ role: z.enum(['user', 'assistant']), content: z.string().min(1).max(MAX_MESSAGE_CHARS) })
  .strict();

export const turnInputSchema = z
  .object({
    messages: z
      .array(chatMessageSchema)
      .min(1)
      .max(MAX_MESSAGES)
      .refine((ms) => ms.at(-1)?.role === 'user', { error: 'The last message must be from the user' }),
  })
  .strict();

export const toolFailureCodeSchema = z.enum([...DOMAIN_ERROR_CODES, ...AGENT_ERROR_CODES]);

/** Exactly what a tool returned to the model. */
export const toolOutputSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), data: z.unknown() }),
  z.object({ ok: z.literal(false), code: toolFailureCodeSchema, message: z.string(), details: z.unknown().optional() }),
]);

export const turnStepSchema = z.object({ tool: z.string(), input: z.unknown(), output: toolOutputSchema, ok: z.boolean() });

export const turnResultSchema = z.object({
  reply: z.string(),
  stoppedBy: z.enum(STOP_REASONS),
  /** The id of the model that produced this turn (the last one tried if every model failed); never a secret. */
  model: z.string(),
  /** True when an earlier model failed before any tool ran and a later one took over. */
  fallbackUsed: z.boolean(),
  steps: z.array(turnStepSchema),
  // Re-read from the database, never taken from model text.
  proposals: z.array(proposalViewSchema),
});

export type ChatMessage = z.infer<typeof chatMessageSchema>;
export type TurnInput = z.infer<typeof turnInputSchema>;
export type ToolOutput = z.infer<typeof toolOutputSchema>;
export type TurnStep = z.infer<typeof turnStepSchema>;
export type TurnResult = z.infer<typeof turnResultSchema>;
