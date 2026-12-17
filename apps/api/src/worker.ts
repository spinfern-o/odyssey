import { createAnthropic } from '@ai-sdk/anthropic';
import { DEFAULT_MODEL_ID } from './agent/limits';
import { createApp } from './app';
import { createDb } from './db/client';

interface Env {
  DATABASE_URL: string;
  ANTHROPIC_API_KEY: string;
  ODY_MODEL?: string;
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const { db, close } = createDb(env.DATABASE_URL, { max: 1 });
    const model = createAnthropic({ apiKey: env.ANTHROPIC_API_KEY })(env.ODY_MODEL ?? DEFAULT_MODEL_ID);
    try {
      return await createApp({ db, clock: () => new Date(), model }).fetch(request);
    } finally {
      ctx.waitUntil(close());
    }
  },
} satisfies ExportedHandler<Env>;
