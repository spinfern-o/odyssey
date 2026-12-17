import { createAnthropic } from '@ai-sdk/anthropic';
import { resolveModelId } from './agent/limits';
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
    const model = createAnthropic({ apiKey: env.ANTHROPIC_API_KEY })(resolveModelId(env.ODY_MODEL));
    try {
      return await createApp({ db, clock: () => new Date(), model }).fetch(request);
    } finally {
      ctx.waitUntil(close());
    }
  },
} satisfies ExportedHandler<Env>;
