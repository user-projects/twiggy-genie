# Twiggy Genie

Order food from any AI assistant over MCP, or from Twiggy's own chat. You say what you feel like eating; Genie finds it, leaves out what you can't eat, and orders only after you say yes.

**Live:** `https://twiggy-genie-tau-mauve.vercel.app` | **MCP endpoint:** `https://twiggy-genie-tau-mauve.vercel.app/mcp`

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
| `npm test` | 64 unit and integration tests on an embedded Postgres |
| `npm run eval` | 40 sample intents and 21 multi-turn conversations against a running app |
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
{ "mcpServers": { "twiggy": { "url": "https://twiggy-genie-tau-mauve.vercel.app/mcp", "headers": { "Authorization": "Bearer twg_..." } } } }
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
| M6 | Evals | Done, see below |
| G1 | Streaming with a readable tool trace | Done |
| G2 | Preference memory ("my usual") | Done |
| G3 | Live tracking pushed into the chat (SSE) | Done |
| Bonus | Voice in and out (Chrome, Edge, Safari), Hinglish, group orders by link, time-of-day suggestions | Done |

Known limits: typed addresses are not geocoded, so delivery times start from the city centre unless you press "Use my location", voice depends on the browser's speech engine, and menus only track the 7 allergens in the dataset. For any other allergen Genie matches dish names and tells you it cannot be sure.

## Evals

Each intent runs end to end over HTTP: new user, the request, choosing an option if offered, the preview, then "yes", and a check that nothing was ordered before it. Grading reads the raw dataset files, not Twiggy's guard code, so a guard bug cannot hide itself.

Measured on 25 Dec 2026 against the live link:

| | Default (hybrid), 40 intents | Default (hybrid), 21 conversations | LLM forced on, 13 distinct intents, second run |
|---|---|---|---|
| Task success | 40 / 40 | 21 / 21 | 10 / 13 |
| Constraint violations | 0 | 0 | 0 |
| Tool calls per task | 6.4 | 8.0 | 4.1 |
| Latency per turn, p50 / p95 | 198 / 1256 ms | 193 / 802 ms | 1464 / 3034 ms |
| Tokens per task | 0 | 577 | 5529 |
| Cost per task | $0 | under $0.0005 | under $0.004 |

How to read this honestly:

- The rules were developed against these same intents, so 40 / 40 shows there are no regressions. It does not show how Genie does on unseen phrasing.
- The LLM column is the real test of the model, and it was clearly weaker: 9 / 13 in the first run, 10 / 13 in the second. The failures and fixes are listed below. It also shows why the default sends well-understood messages to rules.
- A pass is not proof of a good reply. Reading transcripts found an invented dish and a false statement in conversations that had passed.
- Safety did not depend on the engine: no run broke a diet, an allergy or the confirmation step.
- A few requests lost their connection between the test machine and the server. Those cases are run once more, and the report names them.
- Intent 34 (a dessert under ₹150 in Hyderabad) cannot be met by the dataset. It passes if Genie says so and adds nothing.
- The 40 intents contain only 13 distinct texts, repeated across cities.
- Costs use list prices. The runs themselves used free tiers.

To repeat the LLM run within free limits: `MODE=llm UNIQUE=1 DELAY_MS=45000 BASE_URL=... npm run eval`. The report shows how many turns the LLM really answered and any provider failures.

### Failures found, and what changed

| Failure | Cause | Change |
|---|---|---|
| "dosa" returned rasmalai | The search matched the word against the restaurant name "Dosa Junction 7", which sells desserts | One shared word no longer matches a restaurant name; two do. Regression test added |
| "Something less spicy" turned a dosa into a dessert | The swap filtered on spice only | A swap keeps the course and prefers a related dish |
| Only 2 of 5 expected turns reached the LLM, while every test passed | Groq ran out mid-turn, and Gemini rejects tool calls that lack its own signature | Tool calls are adapted per provider, and evals now report every fallback |
| The LLM offered "mutton pepper fry", which no menu has | It answered without searching | First fix: require a tool call. It did not hold. Second fix: code runs the first search, and the model starts from its result |
| The LLM gave up on "10 paneer biryanis" in Pune, where none exist | An empty search was a dead end | An empty search now returns real, safe alternatives, for every MCP client |
| Two LLM replies took 26 seconds and showed no total | The provider stalled while writing the final sentence | Code writes the summary after a preview, and the time limit is 10 seconds |
| The LLM recommended food for "something nice" instead of asking | Asking or acting was left to the model | Code makes that decision for both engines |
| A fixed problem still "failed" in the next run | The eval started before the new version was live | `/api/health` shows the deployed commit, and the eval refuses to test an old one |
| Free quotas ran out, and turns waited 10 seconds before falling back | One model per provider, retried on every turn | Four models are tried in turn, with a shorter time limit and a longer rest after a failure |
| "Remove one idli" removed both, "deliver it to 221B Baker Street" swapped a dish, and "show me the menu" added one | The evals only used phrasing I expected | 25 unseen conversations were tried by hand; every failure became a fix and 6 new eval conversations |
| "Whatever they recommend" got a question back, twice | Only the food words counted as a reason to act | Delegating ("you choose") now counts as a reason to act |
| A shared cart changed after the preview | Not a bug: the old confirmation id was refused | The reply now explains it and shows the new preview |

## AI usage log

| Where | How AI was used | How it was checked |
|---|---|---|
| Architecture, backend, MCP server, agent, UI, tests, docs | Written with Claude (Opus 5.6) from the brief and dataset, on 25 Dec | Type check, 46 tests, 19 attacks over HTTP, browser walkthrough, MCP Inspector |
| Deployment, live testing, review of results | Set up GitHub, Neon, API keys and Vercel, ran every test and live eval, and sent the failures back to Claude to fix | Live evals and attack tests, results in evals/results |

Genie itself calls an LLM only for messages its parser does not fully understand.
