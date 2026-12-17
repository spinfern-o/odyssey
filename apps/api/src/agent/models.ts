import { createGoogle } from '@ai-sdk/google';
import { createGroq } from '@ai-sdk/groq';
import type { LanguageModel } from 'ai';
import { DEFAULT_GEMINI_MODEL_ID, DEFAULT_GROQ_MODEL_ID, resolveModelId } from './limits';

/** A model and the id it was built with (from constants or env, never a secret); the id is what traces and the panel show. */
export interface NamedModel {
  id: string;
  model: LanguageModel;
}

export interface ModelEnv {
  /** Primary provider (Groq). */
  GROQ_API_KEY?: string | undefined;
  /** Fallback provider (Gemini free tier); this is the Google SDK's own default variable name. */
  GOOGLE_GENERATIVE_AI_API_KEY?: string | undefined;
  ODY_MODEL?: string | undefined;
  ODY_FALLBACK_MODEL?: string | undefined;
}

const present = (key: string | undefined): key is string => key !== undefined && key.trim() !== '';

/** Only the providers whose key is present, in order: Groq, then Gemini. Empty when no key is set. */
export function buildModels(env: ModelEnv): NamedModel[] {
  const models: NamedModel[] = [];
  if (present(env.GROQ_API_KEY)) {
    const id = resolveModelId(env.ODY_MODEL, DEFAULT_GROQ_MODEL_ID);
    models.push({ id, model: createGroq({ apiKey: env.GROQ_API_KEY })(id) });
  }
  if (present(env.GOOGLE_GENERATIVE_AI_API_KEY)) {
    const id = resolveModelId(env.ODY_FALLBACK_MODEL, DEFAULT_GEMINI_MODEL_ID);
    models.push({ id, model: createGoogle({ apiKey: env.GOOGLE_GENERATIVE_AI_API_KEY })(id) });
  }
  return models;
}
