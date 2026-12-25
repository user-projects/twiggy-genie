import { providers } from "@/lib/agent/llm";
import { query } from "@/lib/db";
import { route } from "@/lib/http";

export const GET = route(async () => {
  const [{ n }] = await query<{ n: number }>("SELECT count(*)::int AS n FROM dishes");
  return Response.json({ ok: true, version: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? "local", dishes: n, llm: providers().map((p) => p.model) });
});
