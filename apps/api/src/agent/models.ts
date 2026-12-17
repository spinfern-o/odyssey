import { createGoogle } from '@ai-sdk/google';
import { createGroq } from '@ai-sdk/groq';
import type { LanguageModel } from 'ai';
import { DEFAULT_GEMINI_MODEL_ID, DEFAULT_GROQ_MODEL_ID, resolveModelId } from './limits';

/** A model and the id it was built with (from constants or env, never a secret); the id is what traces and the panel show. */
export interface NamedModel {
  id: string;
  model: LanguageModel;
}

/** The key variables, primary first. The one list for the builder, redaction in eval and every message that names them. */
export const MODEL_KEY_VARS = ['GROQ_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY'] as const;
export const NO_MODEL_MESSAGE = `No language model is configured; set ${MODEL_KEY_VARS.join(' or ')}`;

/** The variables the Worker binds (the Worker's Env extends this). */
export interface ModelEnv {
  /** Primary provider (Groq). */
  GROQ_API_KEY?: string | undefined;
  /** Fallback provider (Gemini free tier); this is the Google SDK's own default variable name. */
  GOOGLE_GENERATIVE_AI_API_KEY?: string | undefined;
  ODY_MODEL?: string | undefined;
  ODY_FALLBACK_MODEL?: string | undefined;
}

/** A trimmed, non-blank string value, or undefined for anything else (unset, blank, number, object). */
export function envText(env: object, name: string): string | undefined {
  const value: unknown = Reflect.get(env, name);
  const text = typeof value === 'string' ? value.trim() : '';
  return text === '' ? undefined : text;
}

/** The configured provider keys, trimmed, in order: what must be redacted from any trace. */
export const modelKeys = (env: object): string[] => MODEL_KEY_VARS.flatMap((name) => envText(env, name) ?? []);

/** Only the providers whose key is present, in order: Groq, then Gemini. Empty when no key is set. Accepts any env object. */
export function buildModels(env: object): NamedModel[] {
  const models: NamedModel[] = [];
  const groqKey = envText(env, 'GROQ_API_KEY');
  if (groqKey !== undefined) {
    const id = resolveModelId(envText(env, 'ODY_MODEL'), DEFAULT_GROQ_MODEL_ID);
    models.push({ id, model: createGroq({ apiKey: groqKey })(id) });
  }
  const googleKey = envText(env, 'GOOGLE_GENERATIVE_AI_API_KEY');
  if (googleKey !== undefined) {
    const id = resolveModelId(envText(env, 'ODY_FALLBACK_MODEL'), DEFAULT_GEMINI_MODEL_ID);
    models.push({ id, model: createGoogle({ apiKey: googleKey })(id) });
  }
  return models;
}
