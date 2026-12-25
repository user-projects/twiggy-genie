/** Minimal streaming client for any OpenAI-compatible endpoint, with automatic fallback between providers. */
export interface ToolCall { id: string; type: "function"; function: { name: string; arguments: string }; extra_content?: unknown }
export type Message =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };
export interface ToolSpec { type: "function"; function: { name: string; description?: string; parameters: unknown } }

interface Provider { id: string; name: string; url: string; key: string; model: string }

/** Free tiers count requests per model, so each provider lists more than one, best first. */
export function providers(): Provider[] {
  const e = process.env;
  const all: Record<string, { url?: string; key?: string; models: string }> = {
    groq: { url: "https://api.groq.com/openai/v1", key: e.GROQ_API_KEY, models: e.GROQ_MODEL || "openai/gpt-oss-120b,openai/gpt-oss-20b" },
    gemini: { url: "https://generativelanguage.googleapis.com/v1beta/openai", key: e.GEMINI_API_KEY, models: e.GEMINI_MODEL || "gemini-3.5-flash-lite,gemini-3.8-flash" },
    custom: { url: e.LLM_BASE_URL, key: e.LLM_API_KEY, models: e.LLM_MODEL || "" },
  };
  return (e.LLM_ORDER || "groq,gemini,custom").split(",").flatMap((n) => {
    const p = all[n.trim()];
    if (!p?.key || !p.url) return [];
    return p.models.split(",").map((m) => m.trim()).filter(Boolean)
      .map((model) => ({ id: `${n.trim()}/${model.split("/").pop()}`, name: n.trim(), url: p.url!, key: p.key!, model }));
  });
}

/** List price in USD per million tokens, input and output, checked December 2026. Only feeds the eval report. */
const PRICES: Record<string, [number, number]> = {
  "openai/gpt-oss-120b": [0.33, 0.71], "openai/gpt-oss-20b": [0.17, 0.36], "gemini-3.5-flash-lite": [0.3, 2.5], "gemini-3.8-flash": [0.75, 3.75],
};

export interface Completion { content: string; toolCalls: ToolCall[]; tokensIn: number; tokensOut: number; costUsd: number; model: string }

// A provider that just failed is skipped for a while, so users do not wait for the same 429 every turn.
const restingUntil = new Map<string, number>();

/** Every provider failed. `reason` names providers and status codes only, so it is safe to show outside the server. */
export class LlmUnavailable extends Error {
  constructor(readonly reason: string) { super(reason); }
}

const MAX_WAIT_MS = 6_000; // a short wait for a free-tier limit beats dropping to the rules

export async function complete(messages: Message[], tools: ToolSpec[], onText: (delta: string) => void, retried = false): Promise<Completion> {
  const reasons: string[] = [];
  let spoke = false;
  for (const p of providers()) {
    if ((restingUntil.get(p.id) ?? 0) > Date.now()) { reasons.push(`${p.id} resting`); continue; }
    let streamed = false;
    try {
      return await stream(p, messages, tools, (d) => { streamed = true; onText(d); });
    } catch (e) {
      console.warn(`LLM ${p.id} failed:`, (e as Error).message);
      restingUntil.set(p.id, Date.now() + ((e as { retryMs?: number }).retryMs ?? 60_000));
      reasons.push(`${p.id} ${(e as { status?: number }).status ?? (e as Error).name}`);
      if (streamed) { spoke = true; break; } // half a sentence is already on screen; do not start another one
      continue;
    }
  }
  const wait = Math.min(...providers().map((p) => (restingUntil.get(p.id) ?? 0) - Date.now()));
  if (!retried && !spoke && reasons.length && wait <= MAX_WAIT_MS && !reasons.some((r) => /AbortError|TimeoutError/.test(r))) {
    await new Promise((r) => setTimeout(r, Math.max(0, wait) + 100));
    return complete(messages, tools, onText, true);
  }
  throw new LlmUnavailable(reasons.join(", ") || "no key configured");
}

/**
 * Providers disagree about tool calls made earlier in the turn. Gemini 3 rejects any call without its own thought
 * signature, and documents this placeholder for calls that came from another model. Others may reject the extra field.
 */
export function adapt(messages: Message[], provider: string): Message[] {
  return messages.map((m) => {
    if (m.role !== "assistant" || !m.tool_calls) return m;
    return { ...m, tool_calls: m.tool_calls.map(({ extra_content, ...call }) =>
      provider === "gemini" ? { ...call, extra_content: extra_content ?? { google: { thought_signature: "skip_thought_signature_validator" } } } : call) };
  });
}

async function stream(p: Provider, messages: Message[], tools: ToolSpec[], onText: (d: string) => void): Promise<Completion> {
  const res = await fetch(`${p.url}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${p.key}` },
    body: JSON.stringify({
      model: p.model, messages: adapt(messages, p.name), tools, temperature: 0.2, stream: true, stream_options: { include_usage: true },
      ...(p.name !== "custom" && { reasoning_effort: "low" }), // ordering food needs little reasoning, and thinking tokens count against limits
    }),
    signal: AbortSignal.timeout(7_000),
  });
  if (!res.ok || !res.body) {
    const retryAfter = Number(res.headers.get("retry-after"));
    throw Object.assign(new Error(`HTTP ${res.status} ${(await res.text()).slice(0, 300)}`), {
      status: res.status,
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
      // Some providers report a failure inside a stream that began with HTTP 200.
      if (data.error) throw Object.assign(new Error(JSON.stringify(data.error).slice(0, 300)), { status: `stream error ${data.error.code ?? ""}`.trim(), retryMs: 0 }); // a bad reply, not an overloaded provider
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
  const [usdIn, usdOut] = PRICES[p.model] ?? [0, 0];
  out.costUsd = (out.tokensIn * usdIn + out.tokensOut * usdOut) / 1e6;
  return out;
}
