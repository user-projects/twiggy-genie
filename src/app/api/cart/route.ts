import { z } from "zod";
import { addToCart, clearCart, viewCart } from "@/lib/commerce/cart";
import { requireUser, route } from "@/lib/http";

const schema = z.object({
  dish_id: z.string().max(20), quantity: z.number().int().min(0).max(50).default(1),
  mode: z.enum(["add", "set"]).default("add"), replace_cart: z.boolean().optional(),
});

export const GET = route(async (req) => Response.json(await viewCart(await requireUser(req))));
export const POST = route(async (req) => Response.json(await addToCart(await requireUser(req), schema.parse(await req.json()))));
export const DELETE = route(async (req) => {
  const userId = await requireUser(req);
  await clearCart(userId);
  return Response.json(await viewCart(userId));
});
