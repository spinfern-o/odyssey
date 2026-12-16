import { createApp } from './app';
import { createDb } from './db/client';

interface Env {
  DATABASE_URL: string;
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const { db, close } = createDb(env.DATABASE_URL, { max: 1 });
    try {
      return await createApp({ db, clock: () => new Date() }).fetch(request);
    } finally {
      ctx.waitUntil(close());
    }
  },
} satisfies ExportedHandler<Env>;
