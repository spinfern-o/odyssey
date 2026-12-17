import { expect, test } from 'vitest';
import { DEFAULT_GEMINI_MODEL_ID, DEFAULT_GROQ_MODEL_ID } from '../src/agent/limits';
import { buildModels, MODEL_KEY_VARS, modelKeys } from '../src/agent/models';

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

const env = (values: Record<string, unknown>): Record<string, unknown> => values;
const idsFor = (odyModel: unknown) => buildModels(env({ GROQ_API_KEY: 'k', ODY_MODEL: odyModel })).map((m) => m.id);

test.each(['../x?alt=1', 'a b', ' ', 'x'.repeat(101), 'gsk_abcdefghijklmnop', 'AIzaSyAbcdef', 'a/../b', 'a//b', '/abs', 'id\nnext'])('an unsafe model id %j falls back to the default', (bad) => {
  expect(idsFor(bad)).toEqual([DEFAULT_GROQ_MODEL_ID]);
});

test.each(['openai/gpt-oss-120b', 'llama-3.3-70b-versatile', 'gemini-3.6-flash', 'meta-llama/llama-4-scout-17b-16e-instruct', 'x'.repeat(100)])('a normal model id %j is kept', (good) => {
  expect(idsFor(good)).toEqual([good]);
});

test('non-string env values are treated as unset, never thrown on', () => {
  const weird = env({ GROQ_API_KEY: 42, GOOGLE_GENERATIVE_AI_API_KEY: { key: 'x' }, ODY_MODEL: ['a'], ODY_FALLBACK_MODEL: 7 });
  expect(buildModels(weird)).toEqual([]);
  expect(buildModels(env({ GROQ_API_KEY: 'k', ODY_MODEL: 12, ODY_FALLBACK_MODEL: null })).map((m) => m.id)).toEqual([DEFAULT_GROQ_MODEL_ID]);
  expect(modelKeys(weird)).toEqual([]);
});

test('keys are trimmed once and listed for redaction', () => {
  expect(modelKeys(env({ GROQ_API_KEY: '  gsk_one  ', GOOGLE_GENERATIVE_AI_API_KEY: ' g2 ' }))).toEqual(['gsk_one', 'g2']);
  expect(modelKeys(env({ GROQ_API_KEY: '   ' }))).toEqual([]);
  expect(MODEL_KEY_VARS).toEqual(['GROQ_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY']);
});
