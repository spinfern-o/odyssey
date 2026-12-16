import { defineConfig } from 'orval';

export default defineConfig({
  ody: {
    input: '../api/openapi.json',
    output: {
      target: 'src/generated/api.ts',
      schemas: 'src/generated/model',
      client: 'fetch',
      baseUrl: { runtime: "(import.meta.env.VITE_API_URL ?? 'http://localhost:8787')" },
    },
  },
});
