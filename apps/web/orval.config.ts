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
      baseUrl: { runtime: "(import.meta.env.VITE_API_URL ?? 'http://localhost:8787')" },
    },
  },
});
