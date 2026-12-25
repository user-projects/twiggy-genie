import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../mcp/server";
import type { Emit } from "./events";

export interface ToolResult { ok: boolean; code?: string; data: any; text: string }
export interface Tools {
  list(): Promise<{ name: string; description?: string; inputSchema: unknown }[]>;
  call(name: string, args?: Record<string, unknown>): Promise<ToolResult>;
  calls: { name: string; ok: boolean }[];
  close(): Promise<void>;
}

/**
 * Genie is an MCP client of the same server external assistants use: same schemas, same checks, same errors.
 * The transport is in-memory because both run in one process, which saves an HTTP round trip per call.
 */
export async function connectTools(userId: string, emit: Emit): Promise<Tools> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const server = createMcpServer(userId);
  const client = new Client({ name: "genie", version: "1.0.0" });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  const calls: Tools["calls"] = [];
  let n = 0;

  return {
    calls,
    list: async () => (await client.listTools()).tools,
    async call(name, args = {}) {
      const id = ++n;
      const started = performance.now();
      emit({ type: "tool", id, name, args, status: "running" });
      const r = await client.callTool({ name, arguments: args });
      const text = (r.content as { text: string }[])[0]?.text ?? "{}";
      let data: any;
      try { data = JSON.parse(text); } catch { data = { error: { code: "INVALID_INPUT", message: text } }; }
      const result: ToolResult = r.isError
        ? { ok: false, code: data.error?.code, data: data.error, text }
        : { ok: true, data, text };
      calls.push({ name, ok: result.ok });
      emit({ type: "tool", id, name, args, status: result.ok ? "done" : "refused", ms: Math.round(performance.now() - started), summary: summarize(name, result) });
      return result;
    },
    close: () => client.close(),
  };
}

/** One readable line per call for the trace in the chat. */
function summarize(name: string, r: ToolResult): string {
  if (!r.ok) return r.data?.message ?? "Refused";
  const d = r.data;
  switch (name) {
    case "search_restaurants": {
      const removed = Object.entries(d.excluded as Record<string, number>).filter(([, n]) => n > 0).map(([k, n]) => `${n} for ${k}`);
      return `${d.total_dishes} dishes at ${d.total_restaurants} restaurants${removed.length ? `, left out ${removed.join(", ")}` : ""}`;
    }
    case "get_menu": return `${d.dishes.length} dishes at ${d.restaurant.name}`;
    case "add_to_cart":
    case "view_cart": return d.item_count ? `${d.item_count} in cart, ₹${d.total}` : "Cart is empty";
    case "preview_order": return `₹${d.total}, waiting for your yes`;
    default: return `${d.order_id}: ${String(d.status).replaceAll("_", " ").toLowerCase()}`;
  }
}
