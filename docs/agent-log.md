# Agent log and guardrail proof

Evidence behind [`engineering-note.md`](engineering-note.md): the lint and typecheck probe run in Task 1, and one entry per task
from the agent workflow (findings by severity, what was fixed, commits).

## Guardrail proof

Throwaway probes were added, `pnpm lint && pnpm typecheck` run (failing), probes deleted, rerun (clean).

Probe files:
- `apps/api/src/domain/_probe.ts`: `import { Hono } from 'hono'; const x = {} as { a: number }; JSON.parse('1');`
- `apps/api/src/_probe2.ts`: `import '../../web/src/App';`

Failing run:

```
$ eslint .

apps/api/src/_probe2.ts
  1:1  error  '../../web/src/App' import is restricted from being used by a pattern. api must never import from web  no-restricted-imports

apps/api/src/domain/_probe.ts
  1:1   error  'hono' import is restricted from being used by a pattern. domain must not import hono  no-restricted-imports
  1:10  error  'Hono' is defined but never used                                                       @typescript-eslint/no-unused-vars
  2:7   error  'x' is assigned a value but never used                                                 @typescript-eslint/no-unused-vars
  2:11  error  Do not use any type assertions                                                         @typescript-eslint/consistent-type-assertions
  3:1   error  JSON.parse is unchecked. Parse through a Zod schema (apps/api/src/http/json.ts)        no-restricted-syntax

✖ 6 problems (6 errors, 0 warnings)

[ELIFECYCLE] Command failed with exit code 1.
lint exit 1
$ pnpm -r typecheck
apps/web typecheck$ tsc -p tsconfig.json
apps/api typecheck$ tsc -p tsconfig.json
apps/web typecheck: Done
apps/api typecheck: src/_probe2.ts(1,8): error TS6142: Module '../../web/src/App' was resolved to 'apps/web/src/App.tsx', but '--jsx' is not set.
apps/api typecheck: Failed
[ELIFECYCLE] Command failed with exit code 2.
Error: ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL

  × "pnpm recursive run" failed in apps/api

[ELIFECYCLE] Command failed with exit code 1.
typecheck exit 1
```

With a plain `.ts` target in web (`import '../../web/src/api/auth';`) typecheck reports
`TS6059: File ... is not under 'rootDir'` (rootDir in `apps/api/tsconfig.json` keeps the program to api only).

Clean run after deleting both probes: `pnpm lint` exit 0, `pnpm typecheck` exit 0.

## Agent log

- AI SDK 7.1.9 with `@ai-sdk/anthropic` 4.0.122 (replaced in Task 10 by `@ai-sdk/groq` and `@ai-sdk/google`, same V4 spec). `ai/test` exports `MockLanguageModelV4` (and `MockLanguageModelV3`).
  The Anthropic provider 4.x implements the V4 model spec, so Task 8 should use `MockLanguageModelV4`.
- `wrangler dev` smoke (`pnpm smoke`) proves the Worker path with `nodejs_compat` and postgres.js.
- Audit fix round (2026-12-16): one stored-proposal decoder for reads and confirm (corrupt or mismatched rows → 409 / persisted `conflicted`), per-weekday hours previews, expiry derived on GET; DB bound to loopback; `resetDb` checks `current_database()` = `ody_test`; settings read in one statement; the in-flight-submit test drives real `POST /orders` vs `PATCH /settings` (fails if submit's `FOR SHARE` is removed).
- Fix round 2 (2026-12-16): confirm refuses a live transition other than the stored fromStatus→toStatus and an unreadable applied receipt (409); test DB guard also requires a loopback host and no query/fragment; boundary test lints in memory; SSOT pass (WEEKDAY_NAMES, isExpired, QUOTE_TTL_MS in lib/ttl.ts, MAX_CENTS, PROPOSAL_TTL_MS).
- Task 8 (2026-12-16): assistant via `domain/assistant.ts` facade (lint allow-list unchanged), `agent/limits.ts` for every bound and reply, `POST /assistant/turn`. 24 scripted-model tests assert DB state and captured prompts. Mutation checks: leaking the driver error, dropping the `untrusted` wrapper and raising the step limit each failed the suite; the leak check first passed by mistake (SQL text, not a connection message, was leaking), so the test now asserts the exact generic message and no `Failed query` in prompts. Commits 86cbeef, 1fb25dc, 9fe2255.
- Task 8 fix round (2026-12-16; spec, SSOT, security: 0 blocker/0 major, 13 minor items fixed): in-flight dedupe of identical tool calls, per-proposal safe re-reads, MAX_RECORDED_STEPS cap with marker, stoppedBy 'empty', refusing calls after abort, tool names/messages/limits single-sourced, MAX_BODY_BYTES exported, `.DS_Store` untracked. New tests failed before the fix (dedupe: 3 rows; unreadable proposal: DomainError / 409; cap: 50 steps; empty: 'model'; 413: MAX_BODY_BYTES missing). Coverage tests that already passed were checked by mutation: removing the cache fails dedupe and retry tests. Commits 29ff080, ae518cd, 568be66, 6e222bf.
- Task 9 (2026-12-16): web panel (token picker, Settings, Orders, Assistant) on the Orval client only; labels in the picker map to the two demo tokens in `tokens.ts` (tokens never reach the DOM), money through `format.ts`, enums and error codes from generated constants. Typecheck, build and lint pass; no browser smoke was run (no `.dev.vars` access, shared DB), so the three Step 3 checks (Harbor fee 250, cancel adds an event, two-tab STALE_VERSION) are still to do by hand. Order action buttons were first rendered from every generated action; commit 8b6259d added `allowedActions` to order detail, so the buttons now follow the server's list (INVALID_TRANSITION is still shown if a click races a change).
- Task 10 (2026-12-16): `redact`, `db:reset` and one shared loopback/database-name guard (`src/lib/local-db.ts`, used by `db:setup`, `db:reset`, `eval`, `drizzle.config.ts` and the test helper), `eval` split into a tested library (`scripts/eval-run.ts`, scripted-model plumbing tests with negative cases) and a thin real-model entry (`scripts/eval.ts`, not run), README, this note. Carry-overs from the Task 9 re-review: proxy key `^/api/(?!/)`, port and limits must be positive integers (port at most 65535), and the `JSON.parse` ban is now scoped by file instead of switching `no-restricted-syntax` off. Found while testing: the clean clone could not start Postgres under `/private/tmp` (Colima does not share it); the clone check was repeated under the home directory. Mutation checks: removing `redact` from the trace writer fails the token/phone test; a no-op proposal made the first clarification test pass vacuously (the mutation had already set the delivery minimum to 20), so every eval case now starts from a fresh reseed.
- Task 10 provider switch (2026-12-16): Anthropic replaced by Groq (primary) and Gemini free tier (fallback), no paid or live call made. Fallback only before any tool step or proposal; `TurnResult` gained `model` and `fallbackUsed`; new `ASSISTANT_UNAVAILABLE` (503). Mutation check: dropping the "no tool step, no proposal" condition from the fallback test fails `a failure after a proposal is not retried on the next model` and `a failure after a read-only tool step is not retried either`. Part A of the batch: pinned local port, `assertCurrentDatabase` before any migration (a test shows no `drizzle` schema is created on the wrong database; running it earlier had migrated the maintenance database, which was cleaned up by hand), phone-aware `redact`, staged traces, pickup-minimum/quote-change/timezone/double-confirm tests (removing the pickup branch's minimum fails the quote and diagnosis tests), `MAX_QUANTITY`/`MAX_LINES` single sources.
- Task 10 last round (2026-12-16): fallback guard also reads the tools' own budget (`toolsStarted`) and a tool stuck on the database no longer holds the turn past its timeout (race against the abort signal; before it, the turn waited for the lock and the new test deadlocked); model ids validated (an org/name slash is allowed because Groq ids such as `openai/gpt-oss-120b` need it, which the suggested pattern would reject); non-string env values and blank keys treated as unset; `redact` handles 0-led digit runs, dotted phones, cycles, key collisions and Map keys; `MODEL_KEY_VARS`, `NO_MODEL_MESSAGE` and `modelKeys` are single sources; drift tests for `.dev.vars.example` and `docker/init.sql`. Nested `hours` entries were already strict (`dayWindowSchema.strict()`), so that test passed on arrival.
- Task 10 final round (2026-12-16): `redact` keeps an own `__proto__` key as an own property (defineProperty) and loops the collision suffix until the name is free; model ids also reject `sk-`/`sk_` prefixes and any 24+ run of letters and digits (long hex or base64 tokens), so a pasted key can never be echoed in `TurnResult.model`. The "safe direction" redaction note is in `redact.ts` and Open items.
- Task 10 live-eval fix (2026-12-16): the first live run showed Groq answering 404 for the docs-listed llama id; default is now `openai/gpt-oss-120b` (validator accepts its one slash, by test). `runTurn` takes an optional `onProviderError` callback (raw error, only for callers that ask); the eval turns it into one scrubbed console line (`[KEY]`, 300 characters) and prints the providers and resolved ids at startup. `TurnResult` and the HTTP body are unchanged (tests: key set of the result, and no error text in the route output).
- Task 10 live evidence (2026-12-16, 02:11Z on the 17th): `pnpm eval` 4/4 PASS with real models; traces committed. Diagnosis: one `diagnoseOrdering`, reasons `MODE_DISABLED` and `CLOSED_AT_FULFILLMENT`. Mutation: `{deliveryMinCents: 2000, deliveryFeeCents: 350}` applied, version 1 to 2, only those fields, pickup unchanged. Clarification: Groq free-tier token limit triggered the fallback, Gemini asked a clarifying question, 0 proposals. Failure: tool step failed, `stoppedBy: 'error'`, nothing applied (the trace does not record why the later model call failed; a Groq limit is likely, unconfirmed). Groq answered 429 twice during the run and the turns recovered. Open: browser smoke only.
- Test review round (2026-12-16): fixed findings from a senior review of the suite. New tests, each shown to fail under its mutation: settings writes leave other tenants alone (drop the restaurant filter in the settings UPDATE), overnight windows do not open the early hours of their own day (`|| minute < today.closesMin` in `hours.ts`), expiry is inclusive for quotes and proposals (`>=` to `>`), the stored fulfillment time is now plus preparation time (submit stores `now`). Also: exact assertions instead of `arrayContaining` and `toContain`, auto-accept toggle, pickup disabled over HTTP, hours change after a quote, a longer timeout in a timing-sensitive test, polling `pg_stat_activity` instead of a fixed sleep, the wrong-database migration test uses a proxy so it never touches the local `postgres` database, and the compose healthcheck probes TCP (`-h 127.0.0.1`).
