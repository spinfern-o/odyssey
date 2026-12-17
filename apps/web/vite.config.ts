import { readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

function field(v: unknown, key: string): unknown {
  if (!isRecord(v)) throw new Error(`expected an object with "${key}"`);
  return v[key];
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
}

function num(v: unknown, what: string): number {
  if (typeof v !== 'number') throw new Error(`${what} is not a number`);
  return v;
}

// The Worker's dev port is written once, in apps/api/wrangler.jsonc.
const port = num(field(field(readJson('../api/wrangler.jsonc'), 'dev'), 'port'), 'wrangler dev.port');
const proxy = {
  '/api': { target: `http://localhost:${String(port)}`, rewrite: (path: string) => path.replace(/^\/api/, '') },
};

// Request limits come from the API contract, never retyped in the UI.
const turnInput = field(field(field(readJson('../api/openapi.json'), 'components'), 'schemas'), 'TurnInput');
const messages = field(field(turnInput, 'properties'), 'messages');
const content = field(field(field(messages, 'items'), 'properties'), 'content');

export default defineConfig({
  plugins: [react()],
  define: {
    __TURN_MAX_MESSAGES__: JSON.stringify(num(field(messages, 'maxItems'), 'messages.maxItems')),
    __TURN_MAX_CONTENT__: JSON.stringify(num(field(content, 'maxLength'), 'content.maxLength')),
  },
  server: { proxy },
  preview: { proxy },
});
