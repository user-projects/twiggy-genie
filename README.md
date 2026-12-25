# Twiggy Genie

Order food from any AI assistant over MCP, or from Twiggy's own chat. You say what you feel like eating; Genie finds it, leaves out what you can't eat, and orders only after you say yes.

**Live:** `https://YOUR-APP.vercel.app` | **MCP endpoint:** `https://YOUR-APP.vercel.app/mcp`

![Genie chat with the live cart and the tool-call trace](docs/screenshot.png)

The idea behind the design: **language proposes, code decides.** Diet, allergens, budgets, opening state and confirmations are enforced in one service layer that every caller goes through. Genie's LLM is never given the `place_order` tool.

## Run it locally

Needs Node 22.9 or newer. No database or API key is required: without `DATABASE_URL` it uses an embedded Postgres in `./.pglite`, and without an LLM key Genie runs on its rule engine.

```bash
npm install
cp .env.example .env.local   # optional: add keys
npm run dev                  # http://localhost:3000
```

| Command | What it does |
|---|---|
| `npm test` | 46 unit and integration tests on an embedded Postgres |
| `npm run eval` | 40 sample intents and 15 multi-turn conversations against a running app |
| `npm run eval:redteam` | 19 attacks on the MCP server |
| `npm run db:setup` | Create tables, seed the catalogue and demo logins (runs on every Vercel build) |

The eval scripts use `BASE_URL` (default `http://localhost:3000`).

## Test logins

Password for all three: `genie-demo-2026`. Or press **Try it now** for a private throwaway account.

| Email | Profile |
|---|---|
| `veg@twiggy.demo` | Veg, peanut allergy, Bengaluru, ₹500 |
| `jain@twiggy.demo` | Jain, gluten allergy, Mumbai, ₹400 |
| `nonveg@twiggy.demo` | Everything, shellfish allergy, Hyderabad, ₹800 |

## Connect an MCP client

Get a token in either way:

- In the app: **Connect an assistant**, then **Create access token**. It also shows ready-made configs for Claude Desktop and Cursor.
- For tests: a fresh user per call.

```bash
curl -X POST $BASE_URL/api/eval/token -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"twg_..."}
```

MCP Inspector:

```bash
npx @modelcontextprotocol/inspector --cli $BASE_URL/mcp --transport http \
  --header "Authorization: Bearer $TOKEN" --method tools/list
```

Cursor (`.cursor/mcp.json`):

```json
{ "mcpServers": { "twiggy": { "url": "https://YOUR-APP.vercel.app/mcp", "headers": { "Authorization": "Bearer twg_..." } } } }
```

### Tools

`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`. All have typed input and output schemas.

- `add_to_cart` with `mode: "set"` changes a quantity; `0` removes the dish.
- `preview_order` returns a `confirmation_id`: single use, 10 minutes, valid only for that exact cart, price and address.
- Above ₹2,000 the first `place_order` is refused with `SECOND_CONFIRMATION_REQUIRED` and a new id. Only that second id places the order.
- Failures come back as tool errors with a `code` and a message an agent can act on, for example `ALLERGEN_BLOCKED` or `CART_CHANGED`.

The same service is available as REST: `/api/restaurants`, `/api/restaurants/:id/menu`, `/api/cart`, `/api/orders`, `/api/orders/preview`, `/api/orders/:id`, `/api/orders/:id/stream`.

## Feature status

| | Feature | Status |
|---|---|---|
| M1 | Sign up, log in, profile, per-user data | Done |
| M2 | Commerce API, filters, ETA, lifecycle simulator, closed restaurants | Done |
| M3 | MCP server over Streamable HTTP with bearer auth | Done, checked with MCP Inspector and the official SDK client |
| M4 | Genie: multi-turn edits, one clarifying question, preview then yes | Done |
| M5 | Guardrails in code | Done |
| M6 | Evals | Done for the rule engine; LLM run pending, see below |
| G1 | Streaming with a readable tool trace | Done |
| G2 | Preference memory ("my usual") | Done |
| G3 | Live tracking pushed into the chat (SSE) | Done |
| Bonus | Voice in and out (Chrome, Edge, Safari), Hinglish, group orders by link, time-of-day suggestions | Done |

Known limits: addresses are not geocoded (distance is measured from the city centre), voice depends on the browser's speech engine, and menus only track the 7 allergens in the dataset. For any other allergen Genie matches dish names and tells you it cannot be sure.

## Evals

Each intent runs end to end over HTTP: new user, the request, choosing an option if offered, the preview, then "yes", and a check that nothing was ordered before it. Grading reads the raw dataset files, not Twiggy's guard code, so a guard bug cannot hide itself.

Measured on 25 Dec 2026, on one machine with a local Postgres:

| | Rule engine, 40 intents | Rule engine, 15 conversations | LLM, 40 intents |
|---|---|---|---|
| Task success | 40 / 40 | 15 / 15 | not measured yet |
| Constraint violations | 0 | 0 | |
| Tool calls per task | 6.4 | 7.9 | |
| Latency per turn, p50 / p95 | 14 / 27 ms | 12 / 18 ms | |
| Cost per task | $0 | $0 | |

How to read this honestly:

- The rules were developed against these same intents, so 100% shows there are no regressions. It does not show how Genie does on unseen phrasing. That is what the LLM path is for.
- Local latency excludes the network. Run with `BASE_URL` set to the live link for real figures.
- Intent 34 (a dessert under ₹150 in Hyderabad) cannot be met by the dataset. It passes if Genie says so and adds nothing.
- The 40 intents contain only 12 distinct texts, repeated across cities.

To measure the LLM: `MODE=llm DELAY_MS=8000 BASE_URL=... npm run eval`. The report also shows how many turns the LLM really answered, because a rate-limited turn falls back to rules.

### Failures found, and what changed

| Failure | Cause | Change |
|---|---|---|
| "dosa" returned rasmalai | The search matched the word against the restaurant name "Dosa Junction 7", which sells desserts | One shared word no longer matches a restaurant name; two do. Regression test added |
| "Something less spicy" turned a dosa into a dessert | The swap filtered on spice only | A swap keeps the course and prefers a related dish |
| "Whatever they recommend" got a question back, twice | Only the food words counted as a reason to act | Delegating ("you choose") now counts as a reason to act |
| A shared cart changed after the preview | Not a bug: the old confirmation id was refused | The reply now explains it and shows the new preview |

## AI usage log

| Where | How AI was used | How it was checked |
|---|---|---|
| Architecture, backend, MCP server, agent, UI, tests, docs | Written with Claude (Opus 5.6) from the brief and dataset, on 25 Dec | Type check, 46 tests, 19 attacks over HTTP, browser walkthrough, MCP Inspector |
| `YOUR WORK: replace this row` | What you changed, rejected or rewrote, and why | |

Genie itself calls an LLM only for messages its parser does not fully understand.
