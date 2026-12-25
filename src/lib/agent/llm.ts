/** Minimal streaming client for any OpenAI-compatible endpoint, with automatic fallback between providers. */
export interface ToolCall { id: string; type: "function"; function: { name: string; arguments: string }; extra_content?: unknown }
export type Message =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };
export interface ToolSpec { type: "function"; function: { name: string; description?: string; parameters: unknown } }

interface Provider { name: string; url: string; key: string; model: string; usdIn: number; usdOut: number }

/** Prices are USD per million tokens and only feed the eval report. Override them if your model costs something else. */
export function providers(): Provider[] {
  const e = process.env;
  const all: Record<string, Provider> = {
    groq: { name: "groq", url: "https://api.groq.com/openai/v1", key: e.GROQ_API_KEY ?? "", model: e.GROQ_MODEL || "openai/gpt-oss-120b", usdIn: Number(e.GROQ_USD_IN ?? 0.15), usdOut: Number(e.GROQ_USD_OUT ?? 0.6) },
    gemini: { name: "gemini", url: "https://generativelanguage.googleapis.com/v1beta/openai", key: e.GEMINI_API_KEY ?? "", model: e.GEMINI_MODEL || "gemini-3.8-flash", usdIn: Number(e.GEMINI_USD_IN ?? 0.3), usdOut: Number(e.GEMINI_USD_OUT ?? 2.5) },
    custom: { name: "custom", url: e.LLM_BASE_URL ?? "", key: e.LLM_API_KEY ?? "", model: e.LLM_MODEL ?? "", usdIn: Number(e.LLM_USD_IN ?? 0), usdOut: Number(e.LLM_USD_OUT ?? 0) },
  };
  return (e.LLM_ORDER || "groq,gemini,custom").split(",").map((n) => all[n.trim()]).filter((p) => p?.key && p.url);
}

export interface Completion { content: string; toolCalls: ToolCall[]; tokensIn: number; tokensOut: number; costUsd: number; model: string }

// A provider that just failed is skipped for a while, so users do not wait for the same 429 every turn.
const restingUntil = new Map<string, number>();

export async function complete(messages: Message[], tools: ToolSpec[], onText: (delta: string) => void): Promise<Completion> {
  let last: unknown = new Error("No LLM key is configured");
  for (const p of providers()) {
    if ((restingUntil.get(p.name) ?? 0) > Date.now()) { last = new Error(`${p.name} is resting after an error`); continue; }
    let streamed = false;
    try {
      return await stream(p, messages, tools, (d) => { streamed = true; onText(d); });
    } catch (e) {
      console.warn(`LLM provider ${p.name} failed:`, (e as Error).message);
      restingUntil.set(p.name, Date.now() + ((e as { retryMs?: number }).retryMs ?? 20_000));
      last = e;
      if (streamed) throw e; // half a sentence is already on screen; do not start another one
    }
  }
  throw last;
}

async function stream(p: Provider, messages: Message[], tools: ToolSpec[], onText: (d: string) => void): Promise<Completion> {
  const res = await fetch(`${p.url}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${p.key}` },
    body: JSON.stringify({ model: p.model, messages, tools, temperature: 0.2, stream: true, stream_options: { include_usage: true } }),
    signal: AbortSignal.timeout(25_000),
  });
  if (!res.ok || !res.body) {
    const retryAfter = Number(res.headers.get("retry-after"));
    throw Object.assign(new Error(`HTTP ${res.status} ${(await res.text()).slice(0, 200)}`), {
      retryMs: retryAfter ? Math.min(retryAfter, 120) * 1000 : undefined });
  }
  const out: Completion = { content: "", toolCalls: [], tokensIn: 0, tokensOut: 0, costUsd: 0, model: p.model };
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop()!;
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      const data = JSON.parse(payload);
      const usage = data.usage ?? data.x_groq?.usage;
      if (usage) { out.tokensIn = usage.prompt_tokens ?? 0; out.tokensOut = usage.completion_tokens ?? 0; }
      const delta = data.choices?.[0]?.delta;
      if (delta?.content) { out.content += delta.content; onText(delta.content); }
      for (const tc of delta?.tool_calls ?? []) {
        // Gemini may omit `index` and sends whole calls; OpenAI-style providers send fragments keyed by index.
        const i = tc.index ?? out.toolCalls.length;
        const call = (out.toolCalls[i] ??= { id: tc.id || `call_${i}_${Date.now()}`, type: "function", function: { name: "", arguments: "" } });
        if (tc.id) call.id = tc.id;
        if (tc.function?.name) call.function.name = tc.function.name;
        if (tc.function?.arguments) call.function.arguments += tc.function.arguments;
        if (tc.extra_content) call.extra_content = tc.extra_content; // Gemini 3 needs its thought signature sent back
      }
    }
  }
  out.toolCalls = out.toolCalls.filter((c) => c?.function.name);
  out.costUsd = (out.tokensIn * p.usdIn + out.tokensOut * p.usdOut) / 1e6;
  return out;
}
