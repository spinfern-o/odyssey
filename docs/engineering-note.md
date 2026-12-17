# Engineering note

What the brief asks for: decisions, limitations, time spent, and two examples of directing and verifying coding agents.
Smaller choices are in the design (`docs/superpowers/specs/`); the per-task agent log is in [`agent-log.md`](agent-log.md).

## Decisions

**Backend correctness and modelling**

- **One source of truth for types.** Database tables → validation schemas → API routes → `openapi.json` → the panel's
  generated client. Nothing is retyped by hand, and `pnpm contracts` fails CI if the generated files drift.
- **Restaurant isolation is enforced twice.** The bearer token decides the restaurant on the server; every business
  function takes it and filters by it. The database also refuses cross-restaurant links: every foreign key between
  restaurant data includes `restaurant_id`. A restaurant id sent by a client or the model is never read.
- **Business rules live in one place** (`apps/api/src/domain`), shared by the HTTP routes and the assistant. The same
  eligibility check refuses orders and powers the assistant's diagnosis, so it explains the real blocker.
- **Submit exactly once.** The retry key, the order, its price snapshot and its first event are written in one transaction.
  A retry returns the same order, a reused key with other input is a 409, and one quote can make only one order. Prices and
  settings are re-checked under lock at submit; any price or fee change needs review (stricter than the brief's "total").
- **Clear lifecycle.** Allowed actions come from one table (pending → accept, reject, cancel; accepted → complete, cancel;
  the rest are final). Clients send actions, never statuses, and every change writes an event in the same transaction.

**Advanced challenge: concurrent updates**

- **Policy.** Every operator write carries the version it was based on and only applies if that version is still current.
  Otherwise it is a 409 with the current state, and the client reloads. Proposals remember the version they saw; if it moved
  before confirmation, the proposal is marked conflicted and nothing is applied.
- **Trade-off.** No automatic merge, so the second operator must look again. That costs a reload but can never silently
  overwrite a change; merging was rejected because a change made on stale numbers could silently turn delivery on or move
  a minimum. Locks are always taken in the same order, so writes cannot deadlock.

**Agent capability and reliability**

- **The model cannot approve its own changes.** Its tools can only read and propose. Confirming is a separate operator
  route that applies exactly the stored change, once, inside a transaction. Proposals expire after 10 minutes.
- **The boundary is enforced, not just intended.** The assistant's code can import only a small read-and-propose facade;
  a lint rule and a test reject anything else (writes, submit, confirm, raw database access).
- **Untrusted text stays data.** Customer notes and item descriptions reach the model marked untrusted; even if one fools
  the model, the worst outcome is a proposal the operator sees.
- **Bounded and honest.** At most 4 model steps, 4 tool calls and 20 seconds a turn, no automatic retries. Failed tools
  return an error code (database errors become a generic "Tool failed"), and every turn returns its steps for inspection.
- **Free models with a safe fallback.** Groq (`openai/gpt-oss-120b`) is primary and Gemini (`gemini-3.6-flash`) the
  fallback, used only if the first call fails before any tool ran, so a retry can never duplicate a proposal.

**Verification**

- 299 tests run against a real PostgreSQL test database, with a controllable clock and a scripted fake model, so they need
  no credentials. They assert what was saved, not the assistant's wording, and race tests use separate connections.
- A separate `pnpm eval` ran the real model: 4 of 4 cases passed (diagnosis, confirmed change, clarification, failure);
  traces are in `traces/`.
- A clean checkout installed, set up and passed `pnpm check`. A browser play-test of every panel screen found and fixed
  four panel bugs (hidden validation reasons, identical-looking order ids, invented hours for closed days, Markdown replies).

## Limitations

- Groq's free tier limits tokens per minute, so a long conversation can hit a rate limit; the fallback only helps before a
  tool has run. There is no per-restaurant rate limit.
- If a turn times out while a tool is still saving a proposal, that one proposal may still be saved. It changes nothing
  until confirmed and expires after 10 minutes.
- The panel is minimal and has no automated tests of its own; its fixes were verified in the browser.
- The test-database guard checks the database name and address, not a separate database user.
- Nothing is deployed; everything runs locally.

## Time spent

About 5 hours of wall-clock (first commit 16:27, last 21:40, UTC-5, from `git log`), including planning, ten implementation
tasks, review rounds, and time waiting for agents. It is an estimate, not measured effort.

## Directing and verifying coding agents

The work ran as one coordinator and fresh agents per task: an implementer, then a spec reviewer and, for risky tasks, a
security reviewer that tried to break the change. Findings went back to the implementer as failing tests first.

**1. A security test that passed for the wrong reason (commit 1fb25dc).** The test "database errors never reach the model"
was green on its first run. Instead of trusting it, I deliberately leaked the driver error, and the test still passed: it
looked for connection messages, but the text that leaked was the SQL query. The fix was in the test. `tool failure is
reported, not hidden` now checks the exact generic message and that no prompt sent to the model contains SQL or connection
text; with the leak reintroduced it fails.

**2. A review finding turned into a failing test before the fix (commit ae518cd).** Review found that a model emitting the
same tool call three times in one step got three proposals. I had the test written and run first: `identical calls in one
step run once` failed with 3 proposals. Only then was the fix added (identical calls share one result). Removing the fix
fails that test and `a retried failing call returns the cached failure and does not run again`.
