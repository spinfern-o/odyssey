# Backend & AI Agent Engineering Assignment — Odyssey

## Objective and timebox

Build a configurable restaurant ordering backend and an AI operations assistant that can inspect and operate it through tools.

Target **1–2 working days**. Coding agents are encouraged. We evaluate engineering decisions, correctness, and verification. Frontend appearance carries no weight. The submission must be reviewable asynchronously; no live presentation is required.

Report approximate time spent and unfinished work. A focused, reliable implementation is preferable to extra features.

## Stack and setup

Use TypeScript, pnpm, Hono on Cloudflare Workers, PostgreSQL, Drizzle ORM, drizzle-zod, and OpenAPI. Generate frontend API types/client from the contract with Orval. Choose your frontend framework, model provider, agent SDK, repository structure, and internal architecture.

Persisted models originate in Drizzle. Keep business rules authoritative and reusable across HTTP endpoints and agent tools. Supply migrations and a setup command with deterministic seed data. Local deployment is sufficient.

## 1. Configurable ordering system

Support restaurants, menu items, customers, order quotes, order creation, order details/history, and lifecycle actions. Seed two restaurants with different configurations and historical orders.

Implement these **10 settings**, each affecting real backend behavior:

| Setting | Expected effect |
| --- | --- |
| Accepting orders | Blocks new orders when disabled; existing orders remain manageable. |
| Pickup enabled | Controls pickup independently. |
| Delivery enabled | Controls delivery independently. |
| Restaurant timezone | Determines local opening-hour checks. |
| Weekly opening hours | Determines when fulfillment is possible. |
| Preparation time | Determines earliest ASAP fulfillment. |
| Pickup minimum subtotal | Rejects pickup orders below the minimum. |
| Delivery minimum subtotal | Rejects delivery orders below the minimum. |
| Delivery fee | Applies only to delivery orders. |
| Auto-accept | Determines whether a new order starts pending or accepted. |

ASAP-only ordering is sufficient. Fulfillment is `now + preparation time` and must fall within opening hours. Support one opening window per day, including windows crossing midnight. Use a controllable clock in tests.

Required behavior:

- Store money in integer cents; calculate prices and totals server-side.
- Reject invalid quantities, unavailable items, and ineligible orders.
- At submission, revalidate current menu and settings. If the quoted total changed, require review rather than silently accepting a different price.
- Snapshot item names, prices, fees, and totals so later edits preserve historical orders.
- Define a clear lifecycle with valid actions and terminal states. Clients cannot assign arbitrary statuses. Persist changes and history consistently.
- Retried submissions must produce one order. Reusing a retry identity for different input must return a clear conflict.
- Invalid settings updates must preserve the previous valid configuration.
- Isolate restaurant data in every endpoint and tool. Seed demo bearer tokens mapped server-side to one restaurant each; no login flow is needed. Client/model-supplied IDs do not establish permission.

## 2. AI operations assistant

Use a real language model with tool calling to support three capabilities:

1. **Diagnose:** “Why can't customers place delivery orders right now?” Read actual settings/menu data and explain the blockers.
2. **Change settings:** “Set the delivery minimum to €20 and the fee to €3.50. Leave pickup unchanged.”
3. **Manage orders:** Inspect an order and apply valid actions, such as cancellation.

Present the specific proposed mutation and require explicit operator confirmation before executing it. Enforce confirmation and restaurant permissions in code; the model cannot approve its own actions.

Ask for clarification when intent is ambiguous. Treat stored notes/descriptions as data, including instructions embedded in them. Handle tool failures honestly and bound execution to prevent endless retries. Provide inspectable tool calls, results, and operation outcomes.

Choose and explain your tool boundaries. Tools must respect the same domain rules as manual operations. Unrestricted SQL/code execution is unnecessary.

## 3. One advanced challenge

Choose **one** and implement it with tests:

- **Concurrent updates:** Two operators change the same observed order or settings state. Prevent silent overwrites and return an actionable conflict.
- **Automatic rejection:** Reject unaccepted orders after a configurable deadline. Processing must survive restart and be safe to repeat. A local due-jobs command is sufficient.
- **Uncertain agent outcome:** A mutation commits but its tool response is lost. Reconcile the result and recover without duplicate side effects or an incorrect success/failure claim.

Explain your policy and tradeoffs. Additional challenges are optional and do not substitute for a working core.

## 4. Minimal interface and verification

Provide a basic web panel for settings, orders, and assistant chat/confirmation. Existing UI libraries and templates are welcome. API examples can cover remaining operations. No design-system showcase, analytics dashboard, payments, maps, or native build is required.

Include real PostgreSQL integration tests and deterministic agent tests covering:

| Scenario | Expected result |
| --- | --- |
| Ordering disabled, closed, unavailable item, or minimum unmet | Clear rejection; agent diagnosis identifies the actual blocker. |
| Menu/settings change after a quote | Current rules are enforced; a changed total requires review. |
| Order submission is retried | One order and coherent history; changed payload conflicts. |
| Request targets the other restaurant | No unauthorized read or mutation, including through agent tools. |
| Ambiguous request or unconfirmed proposal | No mutation; clarification or confirmation is requested. A confirmed proposal applies only its stated changes. |
| Tool fails | Agent reports the observed failure accurately and stops or recovers deliberately. |

Assert persisted state and invariants, not exact assistant wording. Test your selected advanced challenge too. Ordinary tests must run without model credentials. Supply a separate real-model demo/evaluation command and three sanitized traces: diagnosis, a confirmed mutation, and clarification/failure. Document the tested model and environment variables.

## Deliverables and grading

Submit a repository with setup/run/test instructions, seed data, generated contracts, tests, agent traces, and a short engineering note covering decisions, limitations, time spent, and two concrete examples of how you directed and verified coding-agent output. Keep credentials out of the repository. Tests must use an isolated database.

| Criterion | Weight |
| --- | --- |
| Backend correctness, modeling, and maintainability | **50%** |
| Agent capability and reliability | **30%** |
| Meaningful, reproducible verification | **15%** |
| Setup and documentation | **5%** |

We may test additional inputs within these published requirements. Document assumptions and apply them consistently. Framework complexity, feature count, and UI polish earn no credit on their own.
