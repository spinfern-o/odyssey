import { buildModels } from './agent/models';
import { createApp } from './app';
import { createDb } from './db/client';

interface Env {
  DATABASE_URL: string;
  /** Primary provider. At least one of the two keys enables the assistant; with neither it answers 503. */
  GROQ_API_KEY?: string;
  /** Fallback provider (Gemini free tier). */
  GOOGLE_GENERATIVE_AI_API_KEY?: string;
  ODY_MODEL?: string;
  ODY_FALLBACK_MODEL?: string;
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const { db, close } = createDb(env.DATABASE_URL, { max: 1 });
    try {
      return await createApp({ db, clock: () => new Date(), models: buildModels(env) }).fetch(request);
    } finally {
      ctx.waitUntil(close());
    }
  },
} satisfies ExportedHandler<Env>;
