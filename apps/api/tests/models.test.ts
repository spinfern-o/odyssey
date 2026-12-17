import { expect, test } from 'vitest';
import { DEFAULT_GEMINI_MODEL_ID, DEFAULT_GROQ_MODEL_ID } from '../src/agent/limits';
import { buildModels } from '../src/agent/models';

// Fake keys: building a model makes no network call.
const GROQ = { GROQ_API_KEY: 'fake-groq-key' };
const GEMINI = { GOOGLE_GENERATIVE_AI_API_KEY: 'fake-google-key' };
const providerOf = (m: { model: unknown }): string => (typeof m.model === 'object' && m.model !== null && 'provider' in m.model ? String(m.model.provider) : '');

test('no key builds no model', () => {
  expect(buildModels({})).toEqual([]);
  expect(buildModels({ GROQ_API_KEY: '  ', GOOGLE_GENERATIVE_AI_API_KEY: '' })).toEqual([]);
});

test('Groq only, Gemini only, and both in order (Groq first)', () => {
  expect(buildModels(GROQ).map((m) => m.id)).toEqual([DEFAULT_GROQ_MODEL_ID]);
  expect(buildModels(GEMINI).map((m) => m.id)).toEqual([DEFAULT_GEMINI_MODEL_ID]);
  const both = buildModels({ ...GEMINI, ...GROQ });
  expect(both.map((m) => m.id)).toEqual([DEFAULT_GROQ_MODEL_ID, DEFAULT_GEMINI_MODEL_ID]);
  expect(providerOf(both[0] ?? { model: null })).toMatch(/groq/i);
  expect(providerOf(both[1] ?? { model: null })).toMatch(/google/i);
});

test('ODY_MODEL and ODY_FALLBACK_MODEL override their own provider only; blank keeps the default', () => {
  expect(buildModels({ ...GROQ, ...GEMINI, ODY_MODEL: ' g-custom ', ODY_FALLBACK_MODEL: 'f-custom' }).map((m) => m.id)).toEqual(['g-custom', 'f-custom']);
  expect(buildModels({ ...GROQ, ...GEMINI, ODY_MODEL: '', ODY_FALLBACK_MODEL: '  ' }).map((m) => m.id)).toEqual([DEFAULT_GROQ_MODEL_ID, DEFAULT_GEMINI_MODEL_ID]);
});

test('the default ids are distinct and no key ever appears in a model id', () => {
  expect(DEFAULT_GROQ_MODEL_ID).not.toBe(DEFAULT_GEMINI_MODEL_ID);
  for (const m of buildModels({ ...GROQ, ...GEMINI })) expect(m.id).not.toMatch(/fake/);
});
