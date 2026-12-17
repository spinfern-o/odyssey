# Engineering note

Smaller choices are in the design (`docs/superpowers/specs/`); the per-task agent log is in [`agent-log.md`](agent-log.md).

## Decisions

**Backend correctness and modelling**

- **One source of truth for types.** Database tables → validation schemas → API routes → `openapi.json` → the panel's generated client. This ensures that updates will update all routing, and `pnpm contracts` fails CI if the generated files drift apart from one source of truth. 
- **Restaurant isolation is enforced twice.** The bearer token decides the restaurant on the server; every business function takes it and filters by it. Also, every foreign key between restaurant data includes `restaurant_id` so it ensures no cross-data viewing.
- **Business rules live in one place** (`apps/api/src/domain`), shared by the HTTP routes and the assistant. The same eligibility check refuses orders and powers the assistant's diagnosis, so it explains the real blocker.
- **Submit exactly once.** The retry key, the order, its price snapshot and its first event are written in one transaction. A retry returns the same order, a reused key with other input is a 409, and one quote can make only one order. Prices and settings are re-checked under lock at submit.
- **Clear lifecycle.** Allowed actions come from one table (pending → accept, reject, cancel; accepted → complete, cancel; the rest are final). Clients send actions, never statuses, and every change writes an event in the same transaction.

**Advanced challenge: concurrent updates**

- **Policy.** Every operator write carries the version it was based on and only applies if that version is still current. Otherwise it is a 409 with the current state, and the client reloads. Proposals remember the version they saw; if it moved before confirmation, the proposal is marked conflicted and nothing will be applied.
- **Tradeoffs.** No automatic merge, so the second operator must look again causing a minor inconvenience to the customer. That costs a reload but can never silently overwrite a change.
- **Why not Automatic Rejection or Uncertain Agent Outcomes?** I did not choose automatic rejection since it adds a function that no other parts of this project will use (deadlines setting, due jobs command, etc.). This is a separate feature and will not add any security to the other already made features, and I choose stability over fanciness. I did not choose uncertain agent outcomes as most of it is already covered by the design, as agents cannot make decisions. Even in the chance that an agent times out during when a tool already called the API and changed data inside the database, a second asking of the AI will be harmless as the codebase has a confirmation check. 

**Agent capability and reliability**

- **The model cannot approve its own changes.** Its tools can only read and propose. Confirming is a separate operator route that applies exactly the stored change, once, inside a transaction. Proposals expire after 10 minutes.
- **The boundary is enforced, not just intended.** The assistant's code can import only a small read-and-propose facade; a lint rule and a test reject anything else (writes, submit, confirm, raw database access).
- **Untrusted text stays data.** Customer notes and item descriptions reach the model marked untrusted; even if one fools the model, the worst outcome is a proposal the operator sees.
- **Bounded and honest.** At most 4 model steps, 4 tool calls and 20 seconds a turn, no automatic retries. Failed tools return an error code (database errors become a generic "Tool failed"), and every turn returns its steps for inspection.
- **Free models with a safe fallback.** Groq (`openai/gpt-oss-120b`) is primary and Gemini (`gemini-3.6-flash`) the fallback, used only if the first call fails before any tool ran, so a retry can never duplicate a proposal. Groq is used as first model as it has more call limits compared to Gemini but the rate-limit is smaller, especially when called in parallel.

**Verification**

- 299 tests run against a real PostgreSQL test database, with a controllable clock and a scripted fake model, so they need no credentials. They assert what was saved, not the assistant's wording, and race tests use separate connections.
- A separate `pnpm eval` ran the real model: 4 of 4 cases passed (diagnosis, confirmed change, clarification, failure); traces are in `traces/`.
- A clean checkout installed, set up and passed `pnpm check`. A browser play-test of every panel screen found and fixed four panel bugs (hidden validation reasons, identical-looking order ids, invented hours for closed days, Markdown replies).

## Limitations

- Groq's free tier limits tokens per minute, so a long conversation can hit a rate limit; the fallback only helps before a tool has run.
- If a turn times out while a tool is still saving a proposal, that one proposal may still be saved. It changes nothing until confirmed and expires after 10 minutes.
- The panel is minimal and has no automated tests of its own; its fixes were verified in the browser.
- The test-database guard checks the database name and address, not a separate database user.
- Nothing is deployed; everything runs locally.

## Time spent

About 4 hours of coding, including planning, implementation, time waiting for agents. It is an estimate as I spent some of those 4 hours studying for finals. 

## How did I direct coding agent outputs

The work ran as one coordinator and fresh agents per task: an implementer, then a spec reviewer and, for risky tasks, a security reviewer that tried to break the change. Findings went back to the implementer as failing tests first.

**1. A security test that passed for the wrong reason (commit 1fb25dc).** The test "database errors never reach the model" was green on its first run. Instead of trusting it, I deliberately leaked the driver error to the AI output, and the test still passed since it looked for connection messages (words such as "ECONN"), retrieving the SQL query. The fix is now in test (`tool failure is reported, not hidden`) and it now checks the exact generic message so that no prompt sent to the model contains sensitive SQL data nor connection text.

**2. A review finding turned into a failing test before the fix (commit ae518cd).** Review found that a model emitting the same tool call three times in one step got three proposals. I had the test written and run first: `identical calls in one step run once` failed with 3 proposals. Only then was the fix added (identical calls share one result). Removing the fix fails that test and `a retried failing call returns the cached failure and does not run again`.
