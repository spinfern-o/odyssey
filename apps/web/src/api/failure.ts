import type { ErrorEnvelope, ErrorEnvelopeErrorCode } from '../generated/model';

export interface Failure {
  code: ErrorEnvelopeErrorCode | 'NETWORK';
  message: string;
}

export function failureOfEnvelope(envelope: ErrorEnvelope): Failure {
  return { code: envelope.error.code, message: envelope.error.message };
}

// Thrown errors are network failures or non-JSON bodies; there is no API code for them, and their text is not shown.
export function failureOfThrown(): Failure {
  return { code: 'NETWORK', message: 'Network or server error' };
}
