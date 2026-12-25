import { z } from "zod";
import { placeOrder } from "@/lib/commerce/cart";
import { listOrders, trackOrder } from "@/lib/commerce/orders";
import { requireUser, route } from "@/lib/http";

export const GET = route(async (req) => Response.json({ orders: await listOrders(await requireUser(req)) }));

export const POST = route(async (req) => {
  const userId = await requireUser(req);
  const { confirmation_id } = z.object({ confirmation_id: z.string().max(100) }).parse(await req.json());
  return Response.json(await trackOrder(userId, await placeOrder(userId, confirmation_id)), { status: 201 });
});
