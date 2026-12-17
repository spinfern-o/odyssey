import { defineConfig } from 'orval';

export default defineConfig({
  ody: {
    input: '../api/openapi.json',
    output: {
      target: 'src/generated/api.ts',
      schemas: 'src/generated/model',
      client: 'fetch',
      // Delete stale files so removed schemas show up in the contracts drift check.
      clean: true,
      // Same-origin: Vite proxies /api to the Worker (see vite.config.ts), so the API needs no CORS.
      baseUrl: '/api',
    },
  },
});
