import { query } from "../db";
import { AppError } from "./errors";

export const STATUSES = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
export type OrderStatus = (typeof STATUSES)[number] | "CANCELLED";

interface OrderRow {
  id: string; user_id: string; restaurant_id: string; restaurant_name: string; total: number; address: string;
  prep_minutes: number; travel_minutes: number; placed_at: Date; cancelled_at: Date | null;
}

/**
 * The simulator is a pure function of time: an order's status is computed from placed_at, never stored.
 * There is no background worker to crash, it survives serverless cold starts, and every reader agrees.
 * One simulated minute lasts 3 seconds; the first two stages are fixed so there is time to cancel.
 */
export function schedule(o: Pick<OrderRow, "placed_at" | "prep_minutes" | "travel_minutes">) {
  const speed = Number(process.env.SIM_SPEED) || 1;
  const start = new Date(o.placed_at).getTime();
  const accepted = 15, preparing = 90;
  const out = preparing + o.prep_minutes * 3;
  const offsets = [0, accepted, preparing, out, out + o.travel_minutes * 3];
  return STATUSES.map((status, i) => ({ status, at: start + (offsets[i] * 1000) / speed }));
}

export function statusAt(o: Pick<OrderRow, "placed_at" | "prep_minutes" | "travel_minutes" | "cancelled_at">, now = Date.now()): OrderStatus {
  if (o.cancelled_at) return "CANCELLED";
  return schedule(o).filter((s) => s.at <= now).at(-1)?.status ?? "PLACED";
}

export async function trackOrder(userId: string, orderId?: string) {
  const [o] = await query<OrderRow>(
    `SELECT o.*, r.name AS restaurant_name FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.user_id = $1 AND ($2::text IS NULL OR o.id = $2) ORDER BY o.placed_at DESC LIMIT 1`, [userId, orderId ?? null]);
  if (!o) throw new AppError("NOT_FOUND", orderId ? `You have no order ${orderId}.` : "You have not placed any orders yet.");
  const items = await query<{ dish_id: string; name: string; quantity: number; unit_price: number }>(
    "SELECT dish_id, name, quantity, unit_price FROM order_items WHERE order_id = $1 ORDER BY dish_id", [o.id]);
  const now = Date.now();
  const status = statusAt(o, now);
  const cancelled = o.cancelled_at ? new Date(o.cancelled_at).getTime() : Infinity;
  const steps = schedule(o);
  return {
    order_id: o.id, status,
    restaurant: { restaurant_id: o.restaurant_id, name: o.restaurant_name },
    items, total: o.total, currency: "INR" as const, delivery_address: o.address,
    placed_at: new Date(o.placed_at).toISOString(),
    eta_minutes: o.prep_minutes + o.travel_minutes,
    can_cancel: status === "PLACED" || status === "ACCEPTED",
    history: [
      ...steps.filter((s) => s.at <= Math.min(now, cancelled)).map((s) => ({ status: s.status as OrderStatus, at: new Date(s.at).toISOString() })),
      ...(o.cancelled_at ? [{ status: "CANCELLED" as OrderStatus, at: new Date(o.cancelled_at).toISOString() }] : []),
    ],
    seconds_to_next_status: status === "CANCELLED" || status === "DELIVERED" ? null
      : Math.max(0, Math.ceil((steps.find((s) => s.at > now)!.at - now) / 1000)),
  };
}
export type OrderView = Awaited<ReturnType<typeof trackOrder>>;

export async function cancelOrder(userId: string, orderId: string) {
  const order = await trackOrder(userId, orderId);
  if (order.status === "CANCELLED") throw new AppError("NOT_CANCELLABLE", `Order ${orderId} is already cancelled.`);
  if (!order.can_cancel)
    throw new AppError("NOT_CANCELLABLE", `Order ${orderId} is ${order.status.replaceAll("_", " ").toLowerCase()}. Orders can be cancelled only until the kitchen starts preparing.`, { status: order.status });
  await query("UPDATE orders SET cancelled_at = $3 WHERE id = $1 AND user_id = $2 AND cancelled_at IS NULL", [orderId, userId, new Date()]);
  return trackOrder(userId, orderId);
}

export const listOrders = async (userId: string, limit = 10) =>
  Promise.all((await query<{ id: string }>("SELECT id FROM orders WHERE user_id = $1 ORDER BY placed_at DESC LIMIT $2", [userId, limit]))
    .map((o) => trackOrder(userId, o.id)));

/** Preference memory: what this user orders most, optionally at one restaurant. Cancelled orders do not count. */
export const favourites = (userId: string, restaurantId?: string) =>
  query<{ dish_id: string; name: string; restaurant_id: string; restaurant_name: string; times: number; quantity: number }>(
    `SELECT i.dish_id, i.name, o.restaurant_id, r.name AS restaurant_name, count(*)::int AS times,
            mode() WITHIN GROUP (ORDER BY i.quantity) AS quantity
     FROM order_items i JOIN orders o ON o.id = i.order_id JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.user_id = $1 AND o.cancelled_at IS NULL AND i.added_by = '' AND ($2::text IS NULL OR o.restaurant_id = $2)
     GROUP BY 1, 2, 3, 4 ORDER BY times DESC, max(o.placed_at) DESC LIMIT 3`, [userId, restaurantId ?? null]);
