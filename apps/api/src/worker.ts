import { buildModels } from './agent/models';
import type { ModelEnv } from './agent/models';
import { createApp } from './app';
import { createDb } from './db/client';

/** At least one model key enables the assistant (see MODEL_KEY_VARS); with none it answers 503. */
interface Env extends ModelEnv {
  DATABASE_URL: string;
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
