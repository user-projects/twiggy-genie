import { createEvalUser, userForToken, type ProfileInput } from "@/lib/auth";
import type { GenieEvent } from "@/lib/agent/events";
import { runTurn } from "@/lib/agent/genie";
import { AppError } from "@/lib/commerce/errors";

export const newUser = async (p: Partial<ProfileInput> = {}) =>
  (await userForToken(await createEvalUser({ diet: "nonveg", city: "Bengaluru", allergens: [], ...p })))!;

/** The error code a promise rejects with, or "OK". */
export const code = (p: Promise<unknown>) => p.then(() => "OK", (e) => (e instanceof AppError ? e.code : Promise.reject(e)));

export async function say(userId: string, text: string, mode: "rules" | "llm" | "hybrid" = "rules") {
  const events: GenieEvent[] = [];
  const reply = await runTurn(userId, text, (e) => events.push(e), mode);
  return { reply, events, tools: events.flatMap((e) => (e.type === "tool" && e.status !== "running" ? [`${e.name}:${e.status}`] : [])) };
}
