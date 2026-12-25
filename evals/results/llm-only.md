## Eval run, MODE=llm

2026-12-25T05:07:10.962Z, https://twiggy-genie-tau-mauve.vercel.app

Run again after a lost connection: none

### 5 sample intents, each run to a placed order

| Metric | Result |
|---|---|
| Task success | 4 / 5 (80%) |
| Constraint violations | 0 |
| Tool calls per task, average | 8.0 |
| Turns per task, average | 2.6 |
| Latency per turn, p50 / p95 | 3698 ms / 10907 ms |
| Turns answered by the LLM | 1 of 13 (a plain yes or no is always handled by code) |
| Turns where the LLM failed and rules took over | 7 (groq 429, gemini 503; groq 429, gemini TimeoutError; groq resting, gemini 503; groq resting, gemini TimeoutError) |
| Tokens per task, average | 1251 |
| Cost per task, average | $0.00020 |

- **Failed 4** “something nice”: acted instead of asking

