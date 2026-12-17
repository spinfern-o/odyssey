import '@hono/zod-openapi'; // installs .openapi() on zod schemas before errorEnvelope below
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { errorEnvelopeSchema } from '../domain/errors';
import type { DomainErrorCode, ErrorEnvelope } from '../domain/errors';

// The only place that knows HTTP statuses.
const STATUS: Record<DomainErrorCode, ContentfulStatusCode> = {
  UNAUTHORIZED: 401,
  NOT_FOUND: 404,
  VALIDATION_FAILED: 422,
  INELIGIBLE: 422,
  QUOTE_EXPIRED: 410,
  QUOTE_CHANGED: 409,
  IDEMPOTENCY_CONFLICT: 409,
  QUOTE_ALREADY_USED: 409,
  STALE_VERSION: 409,
  INVALID_TRANSITION: 409,
  PROPOSAL_EXPIRED: 410,
  PROPOSAL_CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  ASSISTANT_UNAVAILABLE: 503,
  INTERNAL: 500,
};

export function statusFor(code: DomainErrorCode): ContentfulStatusCode {
  return STATUS[code];
}

/** Hono HTTPExceptions (malformed JSON, wrong content type) are client errors, never INTERNAL. */
export function codeForHttpException(status: number): DomainErrorCode {
  if (status === 413) return 'PAYLOAD_TOO_LARGE';
  return status >= 400 && status < 500 ? 'VALIDATION_FAILED' : 'INTERNAL';
}

export function envelope(code: DomainErrorCode, message: string, details?: unknown): ErrorEnvelope {
  return { error: { code, message, ...(details !== undefined ? { details } : {}) } };
}

/** Routes declare errors with this, so OpenAPI has one ErrorEnvelope component and clients one type. */
export const errorEnvelope = errorEnvelopeSchema.openapi('ErrorEnvelope');
