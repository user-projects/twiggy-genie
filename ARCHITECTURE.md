# Architecture

```mermaid
flowchart LR
  subgraph clients [Clients]
    UI[Genie web app]
    EXT[Claude Desktop, Cursor, MCP Inspector]
  end
  subgraph app [One Next.js app on Vercel]
    CHAT["/api/chat (SSE)"] --> GENIE[Turn controller]
    GENIE -->|fully understood| RULES[Rule engine]
    GENIE -->|anything else| LLM[LLM loop]
    RULES --> MC[MCP client, in memory]
    LLM --> MC
    MCP["/mcp (Streamable HTTP, bearer)"] --> TOOLS[8 MCP tools]
    MC --> TOOLS
    REST["/api/* (REST)"] --> CORE
    TOOLS --> CORE[Commerce service: search, cart, orders, guardrails]
  end
  UI --> CHAT
  UI --> REST
  EXT --> MCP
  CORE --> PG[(Postgres)]
  LLM -.-> P[Groq, then Gemini]
```

## Where to look

| Path | Responsibility |
|---|---|
| `src/lib/commerce/guardrails.ts` | The only function that decides if a dish is safe: `violation()` |
| `src/lib/commerce/cart.ts` | Cart, preview, confirmation ids, placing orders |
| `src/lib/commerce/catalog.ts` | Search, menus, ETA |
| `src/lib/commerce/orders.ts` | Status simulator, tracking, cancelling, favourites |
| `src/lib/commerce/sanitize.ts` | Injected restaurant text |
| `src/lib/mcp/server.ts` | Tool schemas and descriptions |
| `src/lib/agent/genie.ts` | One chat turn: the yes gate, engine choice, LLM loop |
| `src/lib/agent/nlu.ts`, `rules.ts` | Understanding and acting without a model |

## Data model

```mermaid
erDiagram
  users ||--|| profiles : has
  users ||--o{ tokens : "sessions and MCP tokens (hashed)"
  users ||--o| carts : "one active cart"
  carts ||--o{ cart_items : holds
  users ||--o{ confirmations : previews
  confirmations ||--o| orders : "UNIQUE confirmation_id"
  users ||--o{ orders : places
  orders ||--|{ order_items : "price snapshot"
  restaurants ||--o{ dishes : serves
  users ||--o| conversations : "chat state"
```

## Key decisions

**The confirmation id lives in code, not in the prompt.** A prompt is a request; a database row is a fact. `preview_order` stores a random id with a hash of the exact dishes, quantities, prices and address. `place_order` runs in one transaction: lock the cart, lock the id, check owner, use, expiry and hash, re-check every safety rule, then insert. `orders.confirmation_id` is also `UNIQUE`, so even a logic bug cannot create two orders from one id.

What it cannot do: an outside assistant could call preview and place without asking its user. MCP gives a server no proof that a human spoke. The tool descriptions and `destructiveHint` ask clients to check, and the second id above ₹2,000 limits the damage. In Genie, where we own the chat, this gap is closed: the LLM never receives `place_order`, and only a message that is a clean "yes" to a preview triggers it.

**Ask or act.** The parser removes every phrase it can explain. Then:

1. Nothing about what to eat ("something nice", "under 200"), or an edit with no cart ("make it two"): ask one question.
2. Any taste, dish, cuisine or course, or "you choose": act, and let the preview be the check.
3. Words left over that the parser cannot explain: hand the message to the LLM, with the same policy in its prompt.

Acting on a decent guess is cheap because nothing is bought until "yes".

**Rules first, LLM second.** Most ordering messages are short and regular. Rules answer them in milliseconds, for free, the same way every time, and keep Genie alive when a free LLM tier runs out. The price is a hand-written parser to maintain.

**Limits are enforced even when the LLM drives.** The parser extracts allergens, diet, price and time from the user's own words on every turn, and `enforce()` writes them over whatever arguments the model chose. Chat can tighten the profile, never loosen it.

**Injected text.** Three layers: descriptions that look like instructions are replaced with a sentence built from typed columns; prompts and tool descriptions label the text as data; and no tool accepts an address, a user id or a "skip confirmation" flag, so an injection that gets through has nothing to act on. The pattern list is not complete, which is why it is only the first layer.

**The simulator is a function of time.** Status is computed from `placed_at`, never stored. No worker or cron is needed, a cold start loses nothing, and every reader agrees. A real kitchen would need events instead.

**Search runs in memory.** 3,000 dishes fit easily, so filtering takes about a millisecond. Every write re-reads the dish from Postgres, so a stale cache cannot cause a wrong order. Beyond about 100,000 dishes this should move to SQL with a geographic index.

## Trade-offs

| Choice | Why | Cost |
|---|---|---|
| `is_open` decides if a restaurant takes orders; `open_hours` is display only | The dataset README names `is_open`, and time-based checks would make tests depend on the clock | An "open" place may be outside its hours. `ENFORCE_OPEN_HOURS=true` changes it |
| Total equals menu prices, no delivery fee | "Under ₹300" stays exactly true | Less realistic |
| Over the usual budget is a warning; above ₹2,000 needs a second confirmation | A default budget is a preference, and the brief sets the hard line | Relies on the agent passing the warning on |
| Trust the `jain_friendly` flag, even for Paneer Butter Masala | It is the dataset's source of truth | Some flags look wrong to a Jain reader. A real app needs restaurant sign-off |
| MCP is stateless with JSON responses | Any serverless instance can answer any call | No server push, so tracking uses polling over MCP and SSE in the web app |
| Bearer tokens, not OAuth | The brief asks for them | Clients that support only OAuth need `mcp-remote` |
| ETA uses straight-line distance × 1.3 at 25 km/h | No maps key, repeatable | Ignores traffic |

## Security

Passwords use scrypt with a salt. Tokens are 256-bit random values stored only as SHA-256. The user id always comes from the token, never from an argument. Cookies are HttpOnly, Secure and SameSite=Lax, with an Origin check on writes. All SQL is parameterised. Rate limits sit in Postgres, so they hold across instances. Group guests never see the host's address, diet or allergies, and their names are stripped to letters because an LLM later reads them.

`/api/eval/token` is public because the brief requires it. It can only create new, empty users.

## Scaling next

Read replicas or a search index for the catalogue, a queue and real restaurant events for the lifecycle, OAuth for MCP, and per-user LLM budgets.
