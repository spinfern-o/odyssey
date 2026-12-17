# Engineering note

Sections: Decisions, The advanced challenge, Assumptions, Tested model, Verification, Known limitations, Time spent,
Directing and verifying coding agents. The guardrail proof and the agent log are appendices. The decision list comes from
the spec's "Calls made by Claude" and from the design questions the decision agent answered during Tasks 2 to 9.

## Decisions

- **One-way type pipeline.** Drizzle tables are the source of persisted types; `drizzle-zod` derives the row schemas;
  strict domain schemas (extra keys refused) feed `@hono/zod-openapi` routes; `openapi.json` is emitted from the app;
  Orval generates the web client. `pnpm contracts` regenerates and fails on any diff, so the contract cannot drift.
  The web app imports only Orval output, the API never imports the web app, and ESLint plus a boundary test enforce it.
- **Money is integer cents** in the database, domain, API and tool inputs; euros appear only in previews and the UI.
- **Tenant isolation is structural.** The bearer token resolves server-side (hashed in the database) to one
  `TenantContext`; every domain function takes it and filters on it. Child tables carry `restaurant_id` in composite
  foreign keys (11 in `db/schema.ts`), so a row cannot reference another tenant's parent even by
  mistake. A restaurant id supplied by a client or the model is never read.
- **Business rules live in one place.** `domain/**` has no HTTP, Hono or AI imports. Eligibility (`evaluate`) is the
  same pure function behind quotes, submit and the assistant's diagnosis, so the agent explains blockers with the
  rules that actually reject orders.
- **Submit exactly once, in one transaction.** `Idempotency-Key` insert with `ON CONFLICT DO NOTHING`; a matching
  fingerprint replays the order, a different body is 409 `IDEMPOTENCY_CONFLICT`; a unique `(restaurant, quote)` blocks a
  second order from one quote; revalidation with live menu and settings; a changed total is 409 `QUOTE_CHANGED`.
  Failure rolls the key back too, so a retry re-evaluates.
- **Lock order.** Submit takes `FOR SHARE` on the settings row, then reads hours, then `FOR SHARE` on the cart's menu
  rows by id. Settings writes take the settings row lock first, then replace hours. Same order everywhere, so no
  deadlock, and a settings change waits for an in-flight submit. The one exception, locking the proposal row first in
  confirm, is documented in code because no other path locks proposals.
- **Lifecycle is a table, clients send actions.** `pending: accept, reject, cancel`; `accepted: complete, cancel`;
  terminal states have none. `UPDATE ... WHERE version = expected` plus an event row in one transaction. Order detail
  carries `allowedActions` from the same table, so the UI keeps no copy.
- **Agent boundary.** `agent/**` may import `domain/assistant.ts` for behaviour (a facade bound to one tenant that
  exposes reads and proposals only) and `domain/schemas.ts` and `domain/errors.ts` for types and constants only. ESLint
  allow-lists exactly these (plus `ai`, `@ai-sdk/*`, `zod` and its own files) and a test lints in memory to prove it. No
  quote, submit, write or confirm function is reachable. The model never supplies a version
  or a restaurant id. Customer notes and item descriptions go to the model only under an `untrusted` key.
- **Proposals and confirm.** A proposal stores the normalized change, the observed version (read by the server) and an
  expiry. `POST /proposals/{id}/confirm` is the only route that writes one, takes no body, locks the proposal row and
  calls the same domain write inside a savepoint. A stale version or invalid transition rolls the savepoint back, the
  proposal is marked `conflicted`, and the outer transaction commits; confirm therefore returns a result union and the
  HTTP layer maps it to 200, 409 or 410. Replaying a confirm returns the stored receipt and applies nothing.
- **Bounded assistant.** At most 4 model steps, 4 tool executions, a 20 s timeout, no provider retries, identical calls
  in a turn run once, recorded steps are capped; every stop reason and failure message is a named constant in
  `agent/limits.ts`. Driver errors never reach the model (a generic `Tool failed`).
- **Model providers and fallback.** The owner has no Anthropic funds, so the assistant runs on free tiers: Groq is
  primary (`@ai-sdk/groq` 4.0.97, default `openai/gpt-oss-120b`) and Gemini free tier is the runtime fallback
  (`@ai-sdk/google` 4.0.143, default `gemini-3.6-flash`); ids are constants in `agent/limits.ts` and chosen from each
  provider's docs (tool calling supported). The first Groq default, `llama-3.3-70b-versatile`, came from the docs lookup
  and answered 404 for the owner's account on 2026-12-16; listing the models that key can use gave `openai/gpt-oss-120b`,
  `openai/gpt-oss-20b` and `qwen/qwen3.8-27b` as chat-capable, so the 120b is the default and the other two are the
  alternatives (`ODY_MODEL`). A stale `ODY_MODEL` from an older example (an Anthropic id) also 404s on Groq. `buildModels` builds only providers whose key is present; with none, the
  assistant answers 503 `ASSISTANT_UNAVAILABLE`. `runTurn` takes an ordered list and moves to the next model only when
  the current call failed before any tool step was recorded and no proposal exists; after that it stops with
  `stoppedBy: 'error'`, because retrying a turn that already ran could duplicate a proposal. Each attempt has the full
  step and tool limits, so a fallback after a first-call timeout can take up to twice the timeout. The result records
  `model` and `fallbackUsed`; prompts to both providers are identical, so the redaction and untrusted-text rules hold
  for both (a test captures both mocks' prompts).
- **Other calls.** Opening hours in their own table; quote TTL 15 min and proposal TTL 10 min; quantity 1 to 99 and 1
  to 50 lines; no chat persistence, no proposal reject route (unconfirmed proposals expire); one order per quote; a small
  `PATCH /menu-items/{id}` so "menu changed after a quote" runs through the API (not available to the assistant).
- **Scripts cannot hit the wrong database.** One guard (`src/lib/local-db.ts`) allows only a named database on a
  loopback host with no query or fragment and no tab, CR or LF; `db:reset` and `eval` accept only `ody`, tests only
  `ody_test`, and the reset code re-checks `current_database()` on its own connection before truncating.

## The advanced challenge: concurrent updates

Two operators change the same observed order, settings or menu item.

- **Policy.** Optimistic version checks. Every operator write (`POST /orders/{id}/actions`, `PATCH /settings`,
  `PATCH /menu-items/{id}`) carries `expectedVersion`; the write is a conditional `UPDATE ... WHERE version = expected`.
  A lost race is 409 `STALE_VERSION` whose details carry the current state, so the client reloads and shows what
  changed. An action that the current status no longer allows is 409 `INVALID_TRANSITION`.
- **Assistant path.** A proposal records the version it observed. If the order or settings moved before the operator
  confirms, confirm rolls its savepoint back and marks the proposal `conflicted` (409 `PROPOSAL_CONFLICT`). The
  proposal is never rebased onto newer state.
- **Evidence.** `concurrency.test.ts` and `confirmation.test.ts` fire the same write twice through separate database
  clients with `Promise.all` and expect exactly one effect; the in-flight submit test drives real `POST /orders` against
  `PATCH /settings` and fails if submit's `FOR SHARE` is removed.
- **Trade-offs.** No automatic merge: the loser reloads and decides again, and after a conflicted proposal the operator
  asks the assistant again. That costs a retry but a silent overwrite is impossible, and the behaviour stays easy to
  explain. A last-writer-wins or merge policy was rejected because a settings change made on stale numbers can silently
  turn delivery on or move a minimum.

## Assumptions

- ASAP only: fulfillment is now plus preparation time and must fall in the opening window of the restaurant's local
  day; one window per day, windows may cross midnight; a closed day has no row.
- A restaurant that has `accepting_orders` false still lets operators manage existing orders.
- Quotes expire after 15 minutes and are single use; an idempotent replay returns the order as it is now, not a stored
  response snapshot.
- Demo tokens are public seed data; they are stored hashed and mapped to one restaurant each. No login flow.
- Customers are created by the operator route or the seed; the assistant never sees customer phone numbers.
- Eval verdicts are database invariants, not wording, so a different model should pass without script changes.

## Tested model

Defaults: Groq `openai/gpt-oss-120b` (`DEFAULT_GROQ_MODEL_ID`, override `ODY_MODEL`) and Gemini `gemini-3.6-flash`
(`DEFAULT_GEMINI_MODEL_ID`, override `ODY_FALLBACK_MODEL`). **Run live on 2026-12-16** (traces in
`traces/`, `startedAt` 2026-12-17T02:11Z UTC): `openai/gpt-oss-120b` via Groq answered the diagnosis, the confirmed mutation
and the failure case, which verified tool calling, proposal creation and confirm with that id; `gemini-3.6-flash` via
Google answered the clarification case after Groq hit its free-tier token limit (`fallbackUsed: true`), which verified the
Gemini id and the fallback with a real answer. 4 of 4 cases PASS (database invariants only). The first default,
`llama-3.3-70b-versatile`, answered 404, and the first run also carried a stale Anthropic `ODY_MODEL` in the owner's local
env file (documented in the README). The traces record the model id that answered and whether a fallback was used. The ordinary suite and the eval plumbing run on a scripted
mock model and need no credentials.

## Verification

- `pnpm test`: 299 tests in 17 files on real PostgreSQL 17 in `ody_test`, deterministic clock, scripted model.
- Clean-checkout run (2026-12-16, clone of commit f514aa8, fresh Docker volume): `pnpm install --frozen-lockfile` ok;
  `pnpm db:setup` ok ("Migrated and seeded"); `pnpm check` ok (typecheck, lint, contracts, 16 test files, 202 tests at that commit; now 17 files, 299 tests);
  `pnpm smoke` printed `smoke ok` after `cp apps/api/.dev.vars.example apps/api/.dev.vars`, which the README tells a new
  user to do. **Failures met on the way, honestly:** (1) the first clone under `/private/tmp` could not start Postgres:
  Colima does not share that path with its VM, so the bind-mounted `docker/init.sql` became an empty directory
  ("could not read from input file: Is a directory") and the container exited. It is an environment limit, not a repo
  bug; the clone was repeated under the home directory. (2) `pnpm smoke` without `.dev.vars` returns 500 on `/ready`
  (no `DATABASE_URL` for the Worker); with the example copied it passes.
- Not done: see Open items.

## Open items

- **Groq free tier.** 8000 tokens per minute for `openai/gpt-oss-120b` means long or repeated turns can answer 429 (twice in the live run, both recovered). The fallback only helps before a tool ran; after that the turn stops with `stoppedBy: 'error'`. Gemini's free-tier limits were not exercised beyond one answer.
- **Browser smoke of the panel.** Done 2026-12-16 at 1280 px, both restaurants: settings load, save, invalid timezone and
  empty hours refused, two-operator `STALE_VERSION` with reload; accept, complete, cancel and filter on orders; assistant
  clarification, proposal and confirm, a stale proposal shown as `PROPOSAL_CONFLICT`, and the injected customer note refused.
  It found four panel bugs, fixed in the same change: validation errors hid the field-level reason the API sends; seeded order
  ids all showed as `00000005` (the list showed the shared prefix, now the tail); a closed day pre-filled invented 09:00-17:00
  hours (now blank, so ticking a day needs real times); the assistant answered in Markdown that the plain-text panel showed
  raw (the prompt now asks for plain text, keeping the no-HTML rule).

- **Smaller duplicates left on purpose.** Money, HH:MM and weekday formatting exist in `apps/web/src/format.ts` and in `apps/api`
  (cross-referenced by comments); the default model ids are repeated in prose in the README and this note (the code constants
  in `agent/limits.ts` are the only copies that matter).
- **`redact` errs toward redacting.** `0.12345678`, zero-padded ids such as `000123456789` and dotted IPv4 addresses are redacted as phone-shaped; the cost is some unreadable ids in traces, the gain is that a number never leaks.
- **No per-tenant rate limiting.** One tenant can use up the shared free-tier quota of both providers; a turn that hits a
  429 first falls back, then ends honestly.
- **Fallback latency.** A fallback after a first-call timeout can take up to twice the turn timeout, because each attempt has the full limits.
- **A hung tool is abandoned, not cancelled.** A turn stops waiting for a tool that is still running when its timeout fires
  (the step is recorded as `ABORTED` and the fallback is blocked), but the database work continues and may still commit one
  proposal; the test shows it is never two.

## Known limitations

Tooling and supply chain

- Orval's generated client (`apps/web/src/generated`) contains its own `as` and `JSON.parse` and its own copy of the
  error-code union. It is regenerated, never edited; it is lint-ignored but typechecked, and no handwritten file has an
  assertion (`noInlineConfig` stops disable comments in app source).
- TypeScript is pinned at 6.0.3 because typescript-eslint 8.76 supports `<6.1.0`.
- `minimumReleaseAgeExclude` in `pnpm-workspace.yaml` lists 8 packages (ai, @ai-sdk/*, wrangler, miniflare,
  @cloudflare/workers-utils) because those releases are newer than pnpm's minimum release age. Remove it once they age
  past it. `ai` has a pnpm build/skill approval pending (`pnpm approve`); it is intentionally not approved.
- `.openapi()` is installed on zod when `@hono/zod-openapi` first loads, so a test that imports agent or domain schemas
  before `src/app` gets `errorEnvelopeSchema.openapi is not a function` (`agent.test.ts` and `eval.test.ts` import the
  app first).
- The `JSON.parse` lint ban is scoped by file (`**/*.{ts,tsx,mjs}` minus `apps/web/vite.config.ts`); a new restricted
  syntax must be added to that block's list, and the exempt file is exempt from it too.
- There is no Postgres role confined to `ody_test`; the guard is the URL check (exact name, loopback host, port 54329, no
  query or fragment) plus `current_database()` on the connection before any migration or truncate. An SSH tunnel or port
  forward bound to the local port would still look local.
- The local database address is written in `compose.yaml`, `docker/init.sql` and `.dev.vars.example`, and once in code
  (`src/lib/local-db.ts`); the README, not code, ties them together.
- `db:reset` empties tables (`TRUNCATE ... RESTART IDENTITY CASCADE`) and reseeds rather than dropping the database.
- `eval` reads `apps/api/.dev.vars` through `process.loadEnvFile` and never overrides variables already set; it prints
  neither the key nor the file. `redact`'s phone pattern also swallows a space that follows the number.
- The panel's proxy (`apps/web/vite.config.ts`) reads the Worker port from `wrangler.jsonc` and request limits from
  `openapi.json` at build time; both must be positive integers (port at most 65535) or the build fails.

Agent

- A proposal persisted as `conflicted` because its payload is corrupt reads as 409 `PROPOSAL_CONFLICT` on GET (there is
  no trustworthy preview). An applied proposal whose stored outcome no longer parses returns 409 on confirm while GET
  still shows `applied`, and nothing is logged. The panel treats 409 on read as "conflicted, ask again".
- Assistant steps record invalid tool calls (unknown tool, bad input) with the model's raw input string, and within one
  model step they are listed before that step's executed calls.
- A turn that times out while a propose tool is mid-insert can leave a pending proposal committed after the response.
  Calls that start after the abort are refused (`ABORTED`), but an in-flight insert is not cancelled. The reply "nothing
  was applied" stays true: a proposal changes nothing until an operator confirms it, and it expires after `PROPOSAL_TTL_MS`.
- `agent/**` receives the raw `Db` handle in its deps (to call `assistantFor`). Lint blocks importing tables, drizzle and
  every non-facade domain module, but not a raw `db.execute` written in `agent/`; review guards that.
- Menu item `name` and order line `itemName` reach the model outside `untrusted`. No customer route sets them; only the
  seed and operators do.
- Agent tests drive `runTurn` directly where they need an injected timeout or a closed database client; the HTTP route is
  exercised for auth, validation, 413, unknown tools, model failure and unreadable proposals.
- Order-action proposals carry no server `display` line; the panel composes one from the preview fields.

Tests and duplication

- Seed values and test instants (prices, fees, minimums, hours, prep time) are retyped as literals in about 34 test
  assertions across the agent, eligibility, tenants and quotes tests instead of being imported from the seed.
- Route OpenAPI response keys (401, 404, 409, 410, 422) are typed by hand in each route rather than derived from the
  status table in `http/errors.ts`.
- Money, HH:MM and weekday formatting exist separately in `apps/web/src/format.ts` and in `apps/api` (`hours.ts`,
  `propose.ts`); each carries a cross-reference comment. CSS status classes (`.s-*`, `.p-*`) re-list order and proposal
  statuses.
- `apps/web/src/tokens.ts` bundles the demo tokens (demo-only by assignment); `web-tokens.test.ts` keeps them in step with
  the seed.

Panel

- The order list load is not cancellable; a slow response after a tenant switch is dropped only because the panel remounts.
- Server error messages are rendered verbatim by the panel (as text, never HTML).

## Time spent

About 5 hours of wall-clock for agent-assisted work: the first commit is at 16:27 and the last at 21:40
the same day (UTC-5), from `git log` timestamps. It includes planning, ten implementation tasks, spec, security and SSOT review rounds, and the clean-checkout run. It is an approximation, not measured effort, and includes time waiting for agents.

## Directing and verifying coding agents

**1. A security check that passed for the wrong reason (Task 8, commit 1fb25dc).** The test for "database errors never
reach the model" was green on first run. Mutating the code (leaking the driver error) is how it was checked rather than
trusting the pass; the first leak check passed by mistake, because the text that leaked was the SQL query text, not a
connection message, and the test pattern looked only for the latter. The defect was in the test, not the code. Regression: `tool failure is reported, not hidden` in `apps/api/tests/agent.test.ts` now asserts the exact
generic message (`{ ok: false, code: 'INTERNAL', message: TOOL_FAILED_MESSAGE }`) and that no provider-bound prompt
matches `/Failed query|restaurant_settings|CONNECTION|ECONN/i`; with the leak reintroduced it fails. Two further
mutations (dropping the `untrusted` wrapper, raising the step limit) each failed the suite.

**2. A review finding turned into a failing test first (Task 8 fix round, commit ae518cd).** The Task 8 review found that a model can emit the same tool call three times in one step and get three proposals. I had the new test
written and run before any fix: `identical calls in one step run once` failed with 3 proposal rows. Only then was the
in-flight dedupe added (the shared promise per identical call). Regression: that test plus
`a retried failing call returns the cached failure and does not run again`; removing the cache fails both. The same
round did this for four other findings (unreadable proposal, step cap, empty reply, oversized body), each with a test
that failed before the fix.


## Appendix: guardrail proof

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

## Appendix: agent log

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
