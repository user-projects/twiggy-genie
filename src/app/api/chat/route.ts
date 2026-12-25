import { z } from "zod";
import type { GenieEvent } from "@/lib/agent/events";
import { runTurn } from "@/lib/agent/genie";
import { resetState } from "@/lib/agent/state";
import { rateLimit, requireUser, route } from "@/lib/http";

export const maxDuration = 90;

const schema = z.object({
  message: z.string().trim().min(1).max(500),
  mode: z.enum(["hybrid", "llm", "rules"]).optional(), // lets the eval script compare engines
});

/** One chat turn, streamed as server-sent events. See GenieEvent for the message types. */
export const POST = route(async (req) => {
  const userId = await requireUser(req);
  await rateLimit(`chat:${userId}`, 30, 60);
  const { message, mode } = schema.parse(await req.json());
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const emit = (e: GenieEvent) => {
        try { controller.enqueue(encoder.encode(`data: ${JSON.stringify(e)}\n\n`)); } catch { /* the browser went away */ }
      };
      try {
        await runTurn(userId, message, emit, mode);
      } catch (e) {
        console.error(e);
        emit({ type: "error", message: "Genie hit a problem and stopped. Your cart is unchanged. Send that again." });
      }
      try { controller.close(); } catch { /* already closed */ }
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform" } });
});

/** Start a new conversation. The cart and orders stay. */
export const DELETE = route(async (req) => {
  await resetState(await requireUser(req));
  return Response.json({ ok: true });
});
