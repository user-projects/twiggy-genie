import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export const BASE_URL = (process.env.BASE_URL || "http://localhost:3000").replace(/\/$/, "");

export interface EvalProfile { diet: string; allergens: string[]; city: string; budget?: number }

export async function getToken(profile: EvalProfile): Promise<string> {
  const res = await fetch(`${BASE_URL}/api/eval/token`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(profile),
  });
  if (!res.ok) throw new Error(`token endpoint returned ${res.status}: ${await res.text()}`);
  return (await res.json()).token;
}

/** The official MCP client over real HTTP: the same path Claude Desktop or Cursor takes. */
export async function connect(token: string) {
  const client = new Client({ name: "twiggy-evals", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE_URL}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  }));
  await client.listTools(); // loads the output schemas, so every result below is validated against them
  return {
    client,
    async call(name: string, args: Record<string, unknown> = {}): Promise<{ ok: boolean; code?: string; data: any }> {
      const r = await client.callTool({ name, arguments: args });
      const text = (r.content as { text: string }[])[0]?.text ?? "";
      let data: any;
      try { data = JSON.parse(text); } catch { data = { message: text }; }
      return r.isError ? { ok: false, code: data.error?.code ?? "SCHEMA", data: data.error ?? data } : { ok: true, data };
    },
  };
}
