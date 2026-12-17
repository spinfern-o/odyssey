# Ody: ordering backend and operations assistant

A tenant-isolated restaurant ordering API (Hono on a local Cloudflare Worker, PostgreSQL, Drizzle) and an operations
assistant that diagnoses problems and proposes changes. An operator must confirm every proposal before anything is
written. A small React panel sits on the generated API client. The assignment is in `docs/assignment.md`, the design in
`docs/superpowers/specs/`, the plan in `docs/superpowers/plans/`, decisions and limitations in `docs/engineering-note.md`.

## Prerequisites

- Node 24 or newer (`engines.node` is `>=24`; developed on 24.22.3). `.npmrc` sets `engine-strict=true`.
- pnpm 12.29.0 (`packageManager` in `package.json`; enable it with `corepack enable`).
- Docker, for PostgreSQL 17 (`compose.yaml`).
- `jq` for the curl examples below (optional).

## Setup

```bash
pnpm install --frozen-lockfile
cp apps/api/.dev.vars.example apps/api/.dev.vars   # local, git-ignored; see "Environment"
pnpm db:setup    # starts Postgres (docker compose), migrates and seeds the dev database `ody`
```

`pnpm db:setup` is safe to repeat: it seeds only an empty database. `pnpm db:reset` empties every table of the dev
database and reseeds it, so the result is the same every time. Both refuse any database that is not `ody` on a
loopback host (`localhost`, `127.0.0.1`, `[::1]`) on port 54329 (`LOCAL_DB_PORT`); `db:reset` also refuses the test
database `ody_test`, and `db:setup`, `db:reset` and the test setup check `current_database()` before they migrate or
delete anything. The container publishes Postgres on `127.0.0.1:54329` only. Residual risk: an SSH tunnel or port
forward bound to that local port would still look local to the guard.

## Run

```bash
pnpm --filter api dev    # Worker on http://localhost:8787 (wrangler dev)
pnpm --filter web dev    # panel on http://localhost:5173
```

The API port is defined once, in `apps/api/wrangler.jsonc` (`dev.port`). The web dev server reads it from there and
proxies `/api/...` to the Worker with the prefix removed, so the browser only ever talks to one origin. Paths such as
`/apifoo` are not proxied. The panel has a tenant picker (Harbor, Sakura), Settings, Orders and Assistant tabs.

## Test and check

```bash
pnpm test         # API integration tests on real PostgreSQL, database `ody_test`; no model credentials needed
pnpm check        # typecheck + lint + contracts (regenerate and diff openapi.json and the Orval client) + tests
pnpm smoke        # boots `wrangler dev` and checks GET /ready (needs apps/api/.dev.vars)
```

Tests use their own database, `ody_test`, created by `docker/init.sql`. `testDb()` refuses any other name, any
non-loopback host, any port but 54329 and any URL with a query or fragment. `resetDb` checks `current_database()` again before truncating.
Time is a controllable clock in tests. Agent tests use a scripted mock model (`apps/api/tests/scripted-model.ts`), so
they are deterministic and assert database state, never wording.

## Real-model evaluation

```bash
pnpm eval
```

Needs at least one of `GROQ_API_KEY` and `GOOGLE_GENERATIVE_AI_API_KEY` (process environment or `apps/api/.dev.vars`; the
script never prints either) and refuses to run without one. It builds its models with the same provider builder as the
Worker, so the fallback rule below applies, and each trace records the model id that actually answered. It resets the dev
database `ody` only, then runs four cases with the real model through `runTurn` and `confirmProposal`:

| Case | Passes when (checked in the database and recorded steps, never in the wording) |
| --- | --- |
| diagnosis (Sakura) | a successful diagnose step lists the real blocker `MODE_DISABLED` |
| confirmed mutation (Harbor) | one proposal; settings unchanged until confirm; after confirm exactly `deliveryMinCents` 2000 and `deliveryFeeCents` 350 changed, pickup and every other field unchanged, one new settings version |
| clarification (Harbor, "make delivery €20") | 0 proposals created, settings unchanged |
| tool failure (closed DB client) | every step failed with the generic message, no proposal, settings unchanged |

It prints PASS or FAIL per case. Each case starts from a fresh reseed. Traces are staged in a temporary directory and
swapped into `traces/` only when all three files were produced, so a failed run never leaves a mix of old and new
files (`traces/` is then untouched and the command exits non-zero). The files are `traces/diagnosis.json` and
`traces/confirmed-mutation.json`, each `{ runId, model, startedAt, durationMs, messages, result, dbReceipt? }`, and
`traces/clarification-or-failure.json`, shaped `{ clarification, failure }` with one such trace in each part. Only the
mutation trace and the two parts of the third file carry a `dbReceipt` (the diagnosis trace has none). Everything is
passed through `redact`: demo tokens, API keys, every key containing `phone` (any case), phone-shaped numbers and
secrets inside object keys become `[REDACTED]`, while ordinary numbers, ISO dates and UUIDs are kept (tests assert both).
To read a trace: `result.steps` is every tool call with its input and exact output; `result.proposals` is what the
database holds; `dbReceipt` shows settings before and after and the confirm result.

Pass rules beyond the table: the clarification case also needs `stoppedBy` to be `model` (the model answered), and the
tool-failure case needs at least one tool call (otherwise the failure path was not exercised and the case fails).

Customer names are seed demo data and are sent to the model provider by design; they are not redacted from prompts, and
traces redact tokens, keys and phone numbers only. Never put real customer data into the dev database.

## Environment

| Variable | Used by | Default |
| --- | --- | --- |
| `DATABASE_URL` | Worker, `db:setup`, `db:reset`, `eval` | `postgres://ody:ody@localhost:54329/ody` (dev DB, loopback only) |
| `TEST_DATABASE_URL` | tests | `postgres://ody:ody@localhost:54329/ody_test` (must be `ody_test`, loopback only) |
| `GROQ_API_KEY` | Worker assistant route, `eval` | none; primary provider (Groq) |
| `GOOGLE_GENERATIVE_AI_API_KEY` | Worker assistant route, `eval` | none; fallback provider (Gemini free tier), the Google SDK's own variable name |
| `ODY_MODEL` | Worker, `eval` | blank: `DEFAULT_GROQ_MODEL_ID` (`openai/gpt-oss-120b`) in `apps/api/src/agent/limits.ts` |
| `ODY_FALLBACK_MODEL` | Worker, `eval` | blank: `DEFAULT_GEMINI_MODEL_ID` (`gemini-3.6-flash`) in `apps/api/src/agent/limits.ts` |

`apps/api/.dev.vars` is the file wrangler loads; `.dev.vars.example` lists the names. It is git-ignored: never commit a
key. The default model ids have not been run against the providers yet (see Unfinished work).

### Model providers

Groq is primary and Gemini (Google AI Studio free tier) is the fallback; both have free tiers, which is why neither
Anthropic nor any paid account is needed. The Worker and `eval` build only the providers whose key is present: Groq
only, Gemini only, or both in that order. With no key at all, `POST /assistant/turn` answers 503
`ASSISTANT_UNAVAILABLE` instead of crashing. Default ids are named constants in `apps/api/src/agent/limits.ts` (the only
copy): `openai/gpt-oss-120b` (Groq) and `gemini-3.6-flash` (Google's model page lists function calling and a free tier).
The Groq id comes from listing the models a real key can use: the docs also listed `llama-3.3-70b-versatile`, which
answered 404 for that account on 2026-12-16. Other ids that key could use: `openai/gpt-oss-20b` and `qwen/qwen3.8-27b`
(set `ODY_MODEL`). Both ids have answered in a real run (see "Live evidence").

**Old `.dev.vars` files:** if you copied an earlier `.dev.vars.example`, delete or blank any `ODY_MODEL` line (an id from
another provider, such as an Anthropic one, sent to Groq answers 404). A blank or unset value uses the default.
`pnpm eval` prints the configured providers and resolved model ids (ids only) before it runs, and on a provider failure
prints one scrubbed diagnostic line (`DIAG`: model id, error class, HTTP status, message with keys replaced by `[KEY]`,
300 characters at most) to the console only, never to traces or the HTTP API.

- **Model id validation.** `ODY_MODEL` and `ODY_FALLBACK_MODEL` must look like a model id (letters, digits, `. _ : -`,
  at most one `org/name` slash, at most 100 characters) and must not look like a key (`gsk_`, `AIza`, `sk-`, `sk_`, or a long unbroken letter/digit run). Anything else, or a
  non-string value, is ignored and the default id is used, so a bad value never reaches a URL and never takes the
  assistant down. Keys are trimmed; a blank key counts as unset.
- **Fallback rule.** A turn moves to the next model only if the current model call failed (provider error, rate limit,
  timeout) before any tool step was recorded and before any proposal existed. After any tool ran or a proposal exists the
  turn stops with `stoppedBy: "error"` (or `timeout`) and says so; "anything ran" includes a tool that started but is still running when the turn times out; it is never retried, so a retry cannot duplicate a proposal. Every
  turn result reports `model` (the id that answered) and `fallbackUsed`; the panel shows both.
- **Rate limits.** Free tiers are small (for example, Groq's rate-limit page lists 8K tokens per minute for
  `openai/gpt-oss-120b` on its base plan) and a 429 is just a provider failure: a first-call 429 falls back, a later one
  ends the turn honestly. Check your own limits in each console.
- **Privacy.** Google's free tier may use prompts to improve its models. The eval and the seed send only public demo seed
  data (customer names, items, settings); do not put real data in the dev database or the assistant.

## Demo tokens

Two public demo bearer tokens map server-side to one restaurant each: `demo-harbor` (Harbor Pizza, Amsterdam) and
`demo-sakura` (Sakura Ramen, London). They are seed data by assignment, not secrets. A restaurant id sent by a client
is never trusted.

## API examples

Ordering needs the restaurant to be open at "now + preparation time" (Harbor: Sun-Thu 11:00-22:00, Fri and Sat
17:00-02:00 Amsterdam time; Sakura: Tue-Sun 11:00-21:00 London time), otherwise a quote answers `INELIGIBLE` with the
reason codes. To try the flow at any hour, open Harbor all week first (it is an ordinary versioned settings update):

```bash
API=http://localhost:8787; H='Authorization: Bearer demo-harbor'; SAKURA='Authorization: Bearer demo-sakura'; J='Content-Type: application/json'
curl -s $API/settings -H "$H" | jq .version        # 1 on a fresh seed
HOURS=$(jq -nc '[range(0;7)|{weekday:.,opensMin:0,closesMin:1439}]')
curl -s -X PATCH $API/settings -H "$H" -H "$J" -d "{\"expectedVersion\":1,\"patch\":{\"hours\":$HOURS}}" | jq .version
```

Quote, order (retry-safe), then an action (Anna and Margherita come from the seed):

```bash
CUSTOMER=00000003-0000-4000-8000-000000000001; ITEM=00000002-0000-4000-8000-000000000001
QUOTE=$(curl -s -X POST $API/quotes -H "$H" -H "$J" \
  -d "{\"customerId\":\"$CUSTOMER\",\"mode\":\"delivery\",\"items\":[{\"menuItemId\":\"$ITEM\",\"quantity\":2}]}" | jq -r .id)
# Same Idempotency-Key, same quote: the same order again. Same key, different input: 409 IDEMPOTENCY_CONFLICT.
curl -s -X POST $API/orders -H "$H" -H "$J" -H 'Idempotency-Key: demo-order-1' -d "{\"quoteId\":\"$QUOTE\"}" | tee /tmp/order.json | jq -c '[.id,.status,.version]'
ORDER=$(jq -r .id /tmp/order.json)
curl -s -X POST $API/orders/$ORDER/actions -H "$H" -H "$J" -d '{"action":"cancel","expectedVersion":1}' | jq .
curl -s -X POST $API/orders/$ORDER/actions -H "$H" -H "$J" -d '{"action":"cancel","expectedVersion":1}' | jq .error.code   # STALE_VERSION: the order moved
curl -s $API/orders/$ORDER -H "$SAKURA" | jq .error.code                                     # NOT_FOUND: other tenant
```

The assistant turn and the operator's confirmation (needs `GROQ_API_KEY` or `GOOGLE_GENERATIVE_AI_API_KEY`; the model may answer differently each
time, so read the proposal before you confirm it):

```bash
curl -s -X POST $API/assistant/turn -H "$H" -H "$J" \
  -d '{"messages":[{"role":"user","content":"Set the delivery minimum to €20 and the fee to €3.50. Leave pickup unchanged."}]}' | tee /tmp/turn.json | jq '.reply, .steps, .proposals'
PROPOSAL=$(jq -r '.proposals[0].id' /tmp/turn.json)
curl -s $API/proposals/$PROPOSAL -H "$H" | jq .preview          # exactly what confirm will apply
curl -s -X POST $API/proposals/$PROPOSAL/confirm -H "$H" | jq .  # the only route that writes a proposal; replaying it applies nothing twice
```

The full route list, with schemas, is in `apps/api/openapi.json` (generated by `pnpm --filter api emit-openapi`).

## Layout

`apps/api` (domain rules in `src/domain`, HTTP in `src/http`, the assistant in `src/agent`, schema and seed in
`src/db`, scripts in `scripts`), `apps/web` (panel plus the generated client in `src/generated`), `traces/` (written by
`pnpm eval`), `docs/`.

## Live evidence

`pnpm eval` ran against real models on 2026-12-16 (about 02:11 UTC on the 17th): 4 of 4 cases PASS, verdicts from database
invariants only. Primary `openai/gpt-oss-120b` (Groq) answered three cases; fallback `gemini-3.6-flash` (Google) answered
one. The traces are committed in `traces/`; the wording of any answer will differ on a re-run.

| Trace | What it shows |
| --- | --- |
| `diagnosis.json` | Sakura, one `diagnoseOrdering` call; reasons `MODE_DISABLED` and `CLOSED_AT_FULFILLMENT`. |
| `confirmed-mutation.json` | Harbor, `proposeSettingsChange {deliveryMinCents: 2000, deliveryFeeCents: 350}`; preview "Delivery minimum: €15.00 → €20.00" and "Delivery fee: €2.50 → €3.50"; confirm `applied`, version 1 to 2, only those two fields changed, pickup unchanged (`dbReceipt.checks` all true). |
| `clarification-or-failure.json`, `clarification` | "make delivery €20": Groq hit its free-tier limit, so the fallback ran (`fallbackUsed: true`, legitimate because no tool had run); Gemini asked whether to change the fee or the minimum. 0 proposals, settings unchanged. |
| `clarification-or-failure.json`, `failure` | Closed DB client: the `diagnoseOrdering` step failed with the generic `Tool failed`, `stoppedBy: "error"`, nothing applied. |

Read a trace with `jq '.result.steps, .result.model, .result.fallbackUsed' traces/diagnosis.json`. The traces are redacted
(no tokens, keys or phone numbers).

**Groq free-tier limits.** Groq's free tier for `openai/gpt-oss-120b` allows 8000 tokens per minute, so a long or repeated
turn can hit a 429; it happened twice in this run and the turns recovered. The fallback covers a 429 only before any tool
ran; after that the turn stops with `stoppedBy: "error"`. Re-run `pnpm eval` after a minute if a case fails on a limit.

## Unfinished work and limitations

- **Browser smoke of the panel (open).** Not done by hand (Harbor fee, cancel adds an event, two-tab STALE_VERSION); the
  panel was only exercised over HTTP through the Vite proxy.
- Everything else is listed, with reasons, in "Open items" and "Known limitations" in `docs/engineering-note.md`.
