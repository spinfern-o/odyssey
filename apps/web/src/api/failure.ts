import type { ErrorEnvelope, ErrorEnvelopeErrorCode } from '../generated/model';

export interface Failure {
  code: ErrorEnvelopeErrorCode | 'NETWORK';
  message: string;
}

export function failureOfEnvelope(envelope: ErrorEnvelope): Failure {
  const reasons = issueLines(envelope.error.details);
  return { code: envelope.error.code, message: [envelope.error.message, ...reasons].join('; ') };
}

// Validation details are the API's Zod issues ({ path, message }); anything else is ignored, never shown raw.
function issueLines(details: unknown): string[] {
  if (!Array.isArray(details)) return [];
  const items: unknown[] = details;
  return items.flatMap((d) => {
    if (typeof d !== 'object' || d === null || !('message' in d) || typeof d.message !== 'string') return [];
    const path = 'path' in d && Array.isArray(d.path) ? d.path.filter((p) => typeof p === 'string' || typeof p === 'number').join('.') : '';
    return [path === '' ? d.message : `${path}: ${d.message}`];
  });
}

// Thrown errors are network failures or non-JSON bodies; there is no API code for them, and their text is not shown.
export function failureOfThrown(): Failure {
  return { code: 'NETWORK', message: 'Network or server error' };
}
