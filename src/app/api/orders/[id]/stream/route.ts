import { trackOrder } from "@/lib/commerce/orders";
import { requireUser, route } from "@/lib/http";

export const maxDuration = 300;

/**
 * Server-sent events: one message per status change. It sleeps until the next change is due, checking every 5 seconds
 * at most so a cancellation shows quickly. If the platform cuts the connection, EventSource reconnects by itself.
 */
export const GET = route<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const userId = await requireUser(req);
  const { id } = await params;
  await trackOrder(userId, id); // 404 before the stream starts
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      let last = "";
      try {
        while (!req.signal.aborted) {
          const order = await trackOrder(userId, id);
          if (order.status !== last) {
            last = order.status;
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(order)}\n\n`));
          } else controller.enqueue(encoder.encode(": keep-alive\n\n"));
          if (order.seconds_to_next_status === null) break;
          await new Promise((r) => setTimeout(r, Math.min(5, Math.max(1, order.seconds_to_next_status!)) * 1000));
        }
        controller.close();
      } catch { /* the browser went away */ }
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform" } });
});
