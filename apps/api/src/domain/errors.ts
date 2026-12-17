import { z } from 'zod';

export const DOMAIN_ERROR_CODES = [
  'UNAUTHORIZED',
  'NOT_FOUND',
  'VALIDATION_FAILED',
  'INELIGIBLE',
  'QUOTE_EXPIRED',
  'QUOTE_CHANGED',
  'IDEMPOTENCY_CONFLICT',
  'QUOTE_ALREADY_USED',
  'STALE_VERSION',
  'INVALID_TRANSITION',
  'PROPOSAL_EXPIRED',
  'PROPOSAL_CONFLICT',
  'PAYLOAD_TOO_LARGE',
  'ASSISTANT_UNAVAILABLE',
  'INTERNAL',
] as const;

export type DomainErrorCode = (typeof DOMAIN_ERROR_CODES)[number];

export class DomainError extends Error {
  readonly code: DomainErrorCode;
  readonly details?: unknown;

  constructor(code: DomainErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export const errorEnvelopeSchema = z.object({
  error: z.object({
    code: z.enum(DOMAIN_ERROR_CODES),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});

export type ErrorEnvelope = z.infer<typeof errorEnvelopeSchema>;
