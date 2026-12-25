import type { CartView } from "../commerce/cart";
import type { OrderView } from "../commerce/orders";
import type { Option } from "./state";

/** Everything the chat endpoint streams to the browser and to the eval script. */
export type GenieEvent =
  | { type: "text"; delta: string }
  | { type: "tool"; id: number; name: string; args: Record<string, unknown>; status: "running" | "done" | "refused"; ms?: number; summary?: string }
  | { type: "cart"; cart: CartView }
  | { type: "preview"; total: number; second: boolean }
  | { type: "options"; options: Option[] }
  | { type: "order"; order: OrderView }
  | { type: "error"; message: string }
  | { type: "done"; engine: "rules" | "llm"; asked: boolean; tool_calls: number; ms: number; tokens_in: number; tokens_out: number; cost_usd: number; model?: string; fallback?: string };

export type Emit = (e: GenieEvent) => void;
