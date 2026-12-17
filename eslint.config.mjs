import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/node_modules/**', '**/dist/**', '**/.wrangler/**', 'apps/web/src/generated/**', 'apps/api/drizzle/**'] },
  eslint.configs.recommended,
  tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: { allowDefaultProject: ['eslint.config.mjs'] },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/consistent-type-assertions': ['error', { assertionStyle: 'never' }],
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
    },
  },
  {
    files: ['apps/api/src/**', 'apps/api/tests/**', 'apps/api/scripts/**', 'apps/web/src/**'],
    ignores: ['apps/web/src/generated/**'],
    linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: 'error' },
  },
  {
    files: ['**/*.mjs'],
    ...tseslint.configs.disableTypeChecked,
  },
  {
    // Restricted syntax, applied everywhere except the two files that read repo-owned JSON at build time and
    // narrow it field by field. Scoped by file (not by switching the rule off in an override) because an override
    // with an empty selector list would inherit this one's options; new selectors go in this block's list.
    files: ['**/*.{ts,tsx,mjs}'],
    ignores: ['apps/api/src/http/json.ts', 'apps/web/vite.config.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.object.name='JSON'][callee.property.name='parse']",
          message: 'JSON.parse is unchecked. Parse through a Zod schema (apps/api/src/http/json.ts).',
        },
      ],
    },
  },
  {
    files: ['apps/api/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [{ group: ['**/web/**', '**/apps/web/**'], message: 'api must never import from web.' }] },
      ],
    },
  },
  {
    files: ['apps/api/src/domain/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['**/web/**', '**/apps/web/**'], message: 'api must never import from web.' },
            { group: ['hono', 'hono/*', '@hono/*'], message: 'domain must not import hono.' },
            { group: ['ai', '@ai-sdk/*'], message: 'domain must not import the AI SDK.' },
            { group: ['**/http/**', '**/agent/**'], message: 'domain must not import http or agent.' },
          ],
        },
      ],
    },
  },
  {
    files: ['apps/api/src/db/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['**/web/**', '**/apps/web/**'], message: 'api must never import from web.' },
            {
              group: ['**/domain', '**/domain/**', '**/http', '**/http/**', '**/agent', '**/agent/**'],
              message: 'db sits below domain, http and agent; shared constants go in lib/.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['apps/api/src/agent/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              // Allow-list: anything not matched here is banned (db, drizzle, postgres, http, app, worker, every
              // other domain module). Sibling agent files are allowed only by ./ paths that never climb with "..".
              regex: '^(?!(?:ai|zod|@ai-sdk/[^/]+|(?:\\.\\./)+domain/(?:assistant|schemas|errors)|\\./(?!.*\\.\\.).+)$)',
              message: 'agent may import only ai, @ai-sdk/*, zod, domain/assistant, domain/schemas, domain/errors and its own files.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [{ group: ['**/api/src/**', '**/apps/api/**', '../../api/**'], message: 'web consumes only Orval output, never api TypeScript.' }] },
      ],
    },
  },
);
