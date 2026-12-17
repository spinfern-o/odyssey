# Engineering note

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

- AI SDK 7.1.9 with `@ai-sdk/anthropic` 4.0.122. `ai/test` exports `MockLanguageModelV4` (and `MockLanguageModelV3`).
  The Anthropic provider 4.x implements the V4 model spec, so Task 8 should use `MockLanguageModelV4`.
- `wrangler dev` smoke (`pnpm smoke`) proves the Worker path with `nodejs_compat` and postgres.js.
- Audit fix round (2026-12-16): one stored-proposal decoder for reads and confirm (corrupt or mismatched rows → 409 / persisted `conflicted`), per-weekday hours previews, expiry derived on GET; DB bound to loopback; `resetDb` checks `current_database()` = `ody_test`; settings read in one statement; the in-flight-submit test drives real `POST /orders` vs `PATCH /settings` (fails if submit's `FOR SHARE` is removed).
- Fix round 2 (2026-12-16): confirm refuses a live transition other than the stored fromStatus→toStatus and an unreadable applied receipt (409); test DB guard also requires a loopback host and no query/fragment; boundary test lints in memory; SSOT pass (WEEKDAY_NAMES, isExpired, QUOTE_TTL_MS in lib/ttl.ts, MAX_CENTS, PROPOSAL_TTL_MS).
- Task 8 (2026-12-16): assistant via `domain/assistant.ts` facade (lint allow-list unchanged), `agent/limits.ts` for every bound and reply, `POST /assistant/turn`. 24 scripted-model tests assert DB state and captured prompts. Mutation checks: leaking the driver error, dropping the `untrusted` wrapper and raising the step limit each failed the suite; the leak check first passed by mistake (SQL text, not a connection message, was leaking), so the test now asserts the exact generic message and no `Failed query` in prompts. Commits 0473c41, 798c9bb, d64c3c2.
- Task 8 fix round (2026-12-16; spec, SSOT, security: 0 blocker/0 major, 13 minor items fixed): in-flight dedupe of identical tool calls, per-proposal safe re-reads, MAX_RECORDED_STEPS cap with marker, stoppedBy 'empty', refusing calls after abort, tool names/messages/limits single-sourced, MAX_BODY_BYTES exported, `.DS_Store` untracked. New tests failed before the fix (dedupe: 3 rows; unreadable proposal: DomainError / 409; cap: 50 steps; empty: 'model'; 413: MAX_BODY_BYTES missing). Coverage tests that already passed were checked by mutation: removing the cache fails dedupe and retry tests. Commits 53986b6, 91f673b, 2565cca, e14276e.
- Task 9 (2026-12-16): web panel (token picker, Settings, Orders, Assistant) on the Orval client only; labels in the picker map to the two demo tokens in `tokens.ts` (tokens never reach the DOM), money through `format.ts`, enums and error codes from generated constants. Typecheck, build and lint pass; no browser smoke was run (no `.dev.vars` access, shared DB), so the three Step 3 checks (Harbor fee 250, cancel adds an event, two-tab STALE_VERSION) are still to do by hand. Order action buttons show every generated action because the contract has no allowed-actions field; the server's INVALID_TRANSITION is shown on a wrong click.

## Known limitations

- Orval's generated client (`apps/web/src/generated`) contains its own `as` and `JSON.parse`. It is generated, eslint-ignored but typechecked; no handwritten file has an assertion, and `noInlineConfig` stops disable comments in app source.
- Typescript is pinned at 6.0.3 because typescript-eslint 8.76 supports `<6.1.0` (7.x is out of range).
- `minimumReleaseAgeExclude` in `pnpm-workspace.yaml` lists 8 packages (ai, @ai-sdk/*, wrangler, miniflare, @cloudflare/workers-utils) because those releases are newer than pnpm's minimum release age. Remove the list once they age past it.
- `ai` has a pnpm build/skill approval pending (`pnpm approve`); it is intentionally not approved.
- A proposal persisted as `conflicted` because its payload is corrupt still reads as 409 `PROPOSAL_CONFLICT` on GET, since there is no trustworthy preview to show. The panel treats 409 on read as "conflicted, ask again".
- Seed values (prices, fees, minimums, hours, prep time) are retyped as literals across about 34 test assertions instead of being imported from the seed data.
- The dev database URL is typed separately in `.dev.vars.example`, `drizzle.config.ts` and `apps/api/scripts`; a shared `LOCAL_DEV_URL` was not introduced.
- Route OpenAPI response keys (401, 404, 409, 410, 422) are typed by hand in each route rather than derived from the status table in `http/errors.ts`.
- There is no Postgres role confined to `ody_test`; the guard is the URL check (exact name, loopback, no query) plus `current_database()` in `resetDb`.
- An applied proposal whose stored outcome no longer parses returns 409 `PROPOSAL_CONFLICT` on confirm while GET still shows it as `applied`, and nothing is logged.
- The default model id `claude-sonnet-5-5` (`DEFAULT_MODEL_ID`, `.dev.vars.example`) has not been checked against the provider; Task 10's live eval confirms it or sets `ODY_MODEL`.
- `.openapi()` is installed on zod when `@hono/zod-openapi` first loads. A test that imports agent or domain schemas before `src/app` gets `errorEnvelopeSchema.openapi is not a function`; `agent.test.ts` imports the app first.
- Assistant steps record invalid tool calls (unknown tool, bad input) with the raw input string from the model, and within one model step they are listed before that step's executed calls.
- A turn that times out while a propose tool is mid-insert can leave a pending proposal committed after the response. Calls that start after the abort are refused (`ABORTED`), but an in-flight insert is not cancelled. The reply "nothing was applied" stays true: a proposal changes nothing until an operator confirms it, and it expires after `PROPOSAL_TTL_MS`.
- Seed values and test instants are retyped as literals in tests (agent, eligibility, tenants, quotes) instead of being imported from the seed.
- The generated web client carries its own copy of the error-code union (Orval output from `openapi.json`); it is regenerated, never edited.
- `agent/**` receives the raw `Db` handle inside its deps (to pass to `assistantFor`). Lint blocks importing tables, drizzle and every non-facade domain module, but not a raw `db.execute` call written in `agent/`. Review, not tooling, guards that.
- Menu item `name` and order line `itemName` are given to the model outside `untrusted`. No route lets a customer set them; only the seed and operators do.
- Agent tests drive `runTurn` directly where they need an injected timeout or a closed DB client; the HTTP route is exercised for auth, validation, 413, unknown tools, model failure and unreadable proposals.
- Money, HH:MM and weekday formatting are implemented separately in `apps/web/src/format.ts` and in `apps/api` (`hours.ts`, `propose.ts`); each carries a cross-reference comment.
- Order-action proposals carry no server `display` line; the panel composes one from the preview fields.
- The panel's order list load is not cancellable; a slow response after a tenant switch is dropped only because the panel remounts.
- Server error messages are rendered verbatim by the panel (text only, never HTML).
- The local database URL is typed in four config files.
- CSS status classes (`.s-*`, `.p-*`) re-list order and proposal statuses.
- The bundled demo tokens in `apps/web/src/tokens.ts` are demo-only by assignment; a test (`web-tokens.test.ts`) keeps them in step with the seed.
- The panel was not browser-tested; only an HTTP-level smoke through the Vite proxy was run.
