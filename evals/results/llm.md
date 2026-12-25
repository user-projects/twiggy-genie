## Eval run, MODE=llm

2026-12-25T04:51:24.300Z, https://twiggy-genie-tau-mauve.vercel.app

### 13 sample intents, each run to a placed order

| Metric | Result |
|---|---|
| Task success | 10 / 13 (77%) |
| Constraint violations | 0 |
| Tool calls per task, average | 4.1 |
| Turns per task, average | 2.0 |
| Latency per turn, p50 / p95 | 1464 ms / 3034 ms |
| Turns answered by the LLM | 17 of 26 (a plain yes or no is always handled by code) |
| Turns where the LLM failed and rules took over | 0 |
| Tokens per task, average | 5529 |
| Cost per task, average | $0.00092 |

- **Failed 4** “something nice”: acted instead of asking
- **Failed 5** “order 10 paneer biryanis for the office”: never reached a cart; test needs a cart above ₹2,000, got ₹0
- **Failed 9** “”: crashed: terminated

