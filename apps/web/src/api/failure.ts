import type { ErrorEnvelope } from '../generated/model';

export interface Failure {
  code: string;
  message: string;
}

export function failureOfEnvelope(envelope: ErrorEnvelope): Failure {
  return { code: envelope.error.code, message: envelope.error.message };
}

// Thrown errors are network failures or non-JSON bodies; there is no API code for them.
export function failureOfThrown(e: unknown): Failure {
  return { code: 'NETWORK', message: e instanceof Error ? e.message : 'Request failed' };
}
