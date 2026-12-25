import { createHash, randomBytes } from "node:crypto";
import { query, tx, type Queryable } from "../db";
import type { Diet, Dish, Profile, Restaurant } from "../types";
import { AppError } from "./errors";
import { travelMinutes } from "./geo";
import { describeViolation, normalizeAllergens, rulesFor, untrackedAllergens, violation } from "./guardrails";
import { acceptsOrders } from "./hours";

export const HIGH_VALUE_LIMIT = 2000; // above this, an order needs a second confirmation
const CONFIRMATION_TTL_MS = 10 * 60_000;
export const MAX_PER_DISH = 50;

interface CartRow { user_id: string; restaurant_id: string | null; extra_allergens: string[]; extra_diet: Diet | null; share_code: string | null }
interface ItemRow extends Dish { quantity: number; added_by: string }

const pool: Queryable = { query: async (sql, params) => ({ rows: await query(sql, params) as never }) };

/** Read the profile inside the same transaction, so a diet change made a moment ago is always respected. */
export async function loadProfile(userId: string, q: Queryable = pool): Promise<Profile> {
  const [p] = (await q.query<Profile>("SELECT * FROM profiles WHERE user_id = $1", [userId])).rows;
  if (!p) throw new AppError("NOT_FOUND", "This account has no profile yet.");
  return p;
}

/** Locks the user's cart row, which serialises every cart change and order placement for that user. */
async function lockCart(q: Queryable, userId: string): Promise<CartRow> {
  await q.query("INSERT INTO carts (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [userId]);
  return (await q.query<CartRow>("SELECT * FROM carts WHERE user_id = $1 FOR UPDATE", [userId])).rows[0];
}

const loadItems = async (q: Queryable, userId: string) =>
  (await q.query<ItemRow>(
    `SELECT d.*, i.quantity, i.added_by FROM cart_items i JOIN dishes d ON d.id = i.dish_id
     WHERE i.user_id = $1 ORDER BY d.id, i.added_by`, [userId])).rows;

const loadRestaurant = async (q: Queryable, id: string) =>
  (await q.query<Restaurant>("SELECT * FROM restaurants WHERE id = $1", [id])).rows[0];

/** Any change to what is bought, at what price, or to where it goes produces a different hash. */
const hashCart = (items: ItemRow[], profile: Profile) =>
  createHash("sha256")
    .update(JSON.stringify([items.map((i) => [i.id, i.added_by, i.quantity, i.price]), profile.address, profile.lat, profile.lng]))
    .digest("hex");

const sum = (items: ItemRow[]) => items.reduce((n, i) => n + i.price * i.quantity, 0);
const label = (name: string) => `"${name}"`;

function assertSafe(dish: Dish, profile: Profile, cart: Pick<CartRow, "extra_allergens" | "extra_diet">) {
  const v = violation(dish, rulesFor(profile, { allergens: cart.extra_allergens, diet: cart.extra_diet }));
  if (!v) return;
  throw new AppError(v.kind === "allergen" ? "ALLERGEN_BLOCKED" : "DIET_VIOLATION",
    `${label(dish.name)} ${describeViolation(v)}. It cannot be ordered. Offer a safe alternative.`,
    { dish_id: dish.id, ...(v.kind === "allergen" ? { allergens: v.allergens } : { diet: v.diet }) });
}

function assertOrderable(r: Restaurant, profile: Profile) {
  if (!acceptsOrders(r)) throw new AppError("RESTAURANT_CLOSED", `${r.name} is closed and cannot take orders.`, { restaurant_id: r.id });
  if (r.city !== profile.city)
    throw new AppError("NOT_DELIVERABLE", `${r.name} is in ${r.city}; your address is in ${profile.city}.`, { restaurant_id: r.id });
}

function render(cart: CartRow, items: ItemRow[], r: Restaurant | null, profile: Profile) {
  const total = sum(items);
  const travel = r ? travelMinutes(r, profile) : 0;
  const prep = items.length ? Math.max(...items.map((i) => i.prep_minutes)) : 0;
  const budget = profile.default_budget;
  const warnings: string[] = [];
  if (budget && total > budget) warnings.push(`Total ₹${total} is over your usual budget of ₹${budget}. Point this out before ordering.`);
  if (total > HIGH_VALUE_LIMIT) warnings.push(`Total ₹${total} is above ₹${HIGH_VALUE_LIMIT}, so placing it needs a second, separate confirmation from the user.`);
  const unknown = items.length ? untrackedAllergens([...profile.allergens, ...cart.extra_allergens]) : [];
  if (unknown.length) warnings.push(`Menus do not list ${unknown.join(", ")}. Check with the restaurant before eating.`);
  return {
    restaurant: r && items.length ? { restaurant_id: r.id, name: r.name, is_open: acceptsOrders(r) } : null,
    items: items.map((i) => ({
      dish_id: i.id, name: i.name, quantity: i.quantity, unit_price: i.price, line_total: i.price * i.quantity,
      veg_type: i.veg_type, spice_level: i.spice_level, allergens: i.allergens, added_by: i.added_by || null,
    })),
    item_count: items.reduce((n, i) => n + i.quantity, 0),
    total,
    currency: "INR" as const,
    eta_minutes: items.length ? prep + travel : null,
    budget,
    over_budget: !!budget && total > budget,
    warnings,
  };
}
export type CartView = ReturnType<typeof render>;

export async function viewCart(userId: string): Promise<CartView> {
  const profile = await loadProfile(userId);
  const [cart] = await query<CartRow>("SELECT * FROM carts WHERE user_id = $1", [userId]);
  if (!cart) return render({ extra_allergens: [] } as never, [], null, profile);
  const items = await loadItems(pool, userId);
  const r = cart.restaurant_id && items.length ? await loadRestaurant(pool, cart.restaurant_id) : null;
  return render(cart, items, r, profile);
}

export interface AddInput {
  dish_id: string; quantity?: number; mode?: "add" | "set"; replace_cart?: boolean; max_total?: number;
  avoid_allergens?: string[]; diet?: Diet; added_by?: string;
}

export async function addToCart(userId: string, input: AddInput): Promise<CartView> {
  const quantity = input.quantity ?? 1;
  const mode = input.mode ?? "add";
  const by = input.added_by ?? "";
  if (!Number.isInteger(quantity) || quantity < (mode === "set" ? 0 : 1) || quantity > MAX_PER_DISH)
    throw new AppError("INVALID_INPUT", `Quantity must be a whole number from ${mode === "set" ? 0 : 1} to ${MAX_PER_DISH}.`);

  return tx(async (q) => {
    const cart = await lockCart(q, userId);
    const profile = await loadProfile(userId, q);
    const [dish] = (await q.query<Dish>("SELECT * FROM dishes WHERE id = $1", [input.dish_id])).rows;
    if (!dish) throw new AppError("NOT_FOUND", `There is no dish ${input.dish_id}.`);

    if (quantity === 0) {
      await q.query("DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2", [userId, dish.id]);
    } else {
      const restaurant = await loadRestaurant(q, dish.restaurant_id);
      const existing = await loadItems(q, userId);
      const switching = existing.length > 0 && cart.restaurant_id !== restaurant.id;

      // Restrictions stated in chat stick to the cart, so the preview and the order are checked against them too.
      const fresh = existing.length === 0 || (switching && input.replace_cart);
      cart.extra_allergens = [...new Set([...(fresh ? [] : cart.extra_allergens), ...normalizeAllergens(input.avoid_allergens ?? [])])];
      cart.extra_diet = input.diet ?? (fresh ? null : cart.extra_diet);

      // Safety first: a blocked dish must be reported as unsafe even if something else is also wrong.
      assertSafe(dish, profile, cart);
      assertOrderable(restaurant, profile);
      if (switching && !input.replace_cart)
        throw new AppError("CART_RESTAURANT_CONFLICT",
          "The cart holds items from another restaurant. Ask the user, then retry with replace_cart=true to start a new cart.",
          { cart_restaurant_id: cart.restaurant_id });
      if (switching) await q.query("DELETE FROM cart_items WHERE user_id = $1", [userId]);

      if (mode === "set") {
        await q.query("DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2", [userId, dish.id]);
      } else {
        const already = existing.filter((i) => !switching && i.id === dish.id && i.added_by === by).reduce((n, i) => n + i.quantity, 0);
        if (already + quantity > MAX_PER_DISH) throw new AppError("INVALID_INPUT", `At most ${MAX_PER_DISH} of one dish per order.`);
      }
      await q.query("UPDATE carts SET restaurant_id = $2, extra_allergens = $3, extra_diet = $4, updated_at = now() WHERE user_id = $1",
        [userId, restaurant.id, cart.extra_allergens, cart.extra_diet]);
      await q.query(
        `INSERT INTO cart_items (user_id, dish_id, added_by, quantity) VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id, dish_id, added_by) DO UPDATE SET quantity = cart_items.quantity + excluded.quantity`,
        [userId, dish.id, by, quantity]);
      cart.restaurant_id = restaurant.id;
    }

    const items = await loadItems(q, userId);
    if (quantity > 0 && input.max_total !== undefined && sum(items) > input.max_total) // throwing rolls the change back
      throw new AppError("OVER_LIMIT", `That would make the total ₹${sum(items)}, over the user's limit of ₹${input.max_total}. Nothing was added.`,
        { total: sum(items), max_total: input.max_total });
    const r = items.length ? await loadRestaurant(q, cart.restaurant_id!) : null;
    return render(cart, items, r, profile);
  });
}

export async function clearCart(userId: string) {
  await query("DELETE FROM cart_items WHERE user_id = $1", [userId]);
}

/** Every rule is checked again here and at placement, because the profile, menu or opening state may have changed. */
async function checkedCart(q: Queryable, userId: string) {
  const cart = await lockCart(q, userId);
  const profile = await loadProfile(userId, q);
  const items = await loadItems(q, userId);
  if (!items.length) throw new AppError("CART_EMPTY", "The cart is empty. Add a dish first.");
  const restaurant = await loadRestaurant(q, cart.restaurant_id!);
  for (const item of items) assertSafe(item, profile, cart);
  assertOrderable(restaurant, profile);
  return { cart, profile, items, restaurant, total: sum(items), hash: hashCart(items, profile) };
}

const issueConfirmation = async (q: Queryable, userId: string, hash: string, total: number, stage: 1 | 2) => {
  const id = `cnf_${randomBytes(18).toString("base64url")}`;
  const expires = new Date(Date.now() + CONFIRMATION_TTL_MS);
  await q.query("INSERT INTO confirmations (id, user_id, cart_hash, total, stage, expires_at) VALUES ($1,$2,$3,$4,$5,$6)",
    [id, userId, hash, total, stage, expires]);
  return { confirmation_id: id, expires_at: expires.toISOString() };
};

export async function previewOrder(userId: string, input: { avoid_allergens?: string[]; diet?: Diet } = {}) {
  return tx(async (q) => {
    if (input.avoid_allergens?.length || input.diet) {
      const cart = await lockCart(q, userId);
      await q.query("UPDATE carts SET extra_allergens = $2, extra_diet = $3 WHERE user_id = $1", [
        userId, [...new Set([...cart.extra_allergens, ...normalizeAllergens(input.avoid_allergens ?? [])])], input.diet ?? cart.extra_diet]);
    }
    const c = await checkedCart(q, userId);
    // Only the newest preview can be ordered.
    await q.query("UPDATE confirmations SET expires_at = now() WHERE user_id = $1 AND used_at IS NULL AND expires_at > now()", [userId]);
    return {
      ...(await issueConfirmation(q, userId, c.hash, c.total, 1)),
      ...render(c.cart, c.items, c.restaurant, c.profile),
      delivery_address: c.profile.address,
      needs_second_confirmation: c.total > HIGH_VALUE_LIMIT,
      next_step: "Show this to the user and wait for an explicit yes. Only then call place_order with this confirmation_id.",
    };
  });
}
export type Preview = Awaited<ReturnType<typeof previewOrder>>;

export async function placeOrder(userId: string, confirmationId: string) {
  const result = await tx(async (q) => {
    // Lock order is always cart, then confirmation, so two requests cannot deadlock or both pass the used_at check.
    await lockCart(q, userId);
    const [conf] = (await q.query<{ id: string; cart_hash: string; total: number; stage: number; expires_at: Date; used_at: Date | null }>(
      "SELECT * FROM confirmations WHERE id = $1 AND user_id = $2 FOR UPDATE", [confirmationId, userId])).rows;
    if (!conf) throw new AppError("CONFIRMATION_INVALID", "Unknown confirmation id. Call preview_order, show it to the user, and use the id it returns.");
    if (conf.used_at) {
      const [o] = (await q.query<{ id: string }>("SELECT id FROM orders WHERE confirmation_id = $1", [conf.id])).rows;
      throw new AppError("CONFIRMATION_USED", o ? `This confirmation already placed order ${o.id}. No second order was made.` : "This confirmation id was already used. Use the newer one.",
        o ? { order_id: o.id } : {});
    }
    if (new Date(conf.expires_at).getTime() <= Date.now())
      throw new AppError("CONFIRMATION_EXPIRED", "This confirmation has expired or was replaced by a newer preview. Call preview_order again.");

    const c = await checkedCart(q, userId);
    if (c.hash !== conf.cart_hash)
      throw new AppError("CART_CHANGED", "The cart, price or address changed after the preview. Call preview_order again and ask the user to confirm.");

    await q.query("UPDATE confirmations SET used_at = now() WHERE id = $1", [conf.id]);

    if (c.total > HIGH_VALUE_LIMIT && conf.stage < 2)
      return { second: await issueConfirmation(q, userId, c.hash, c.total, 2), total: c.total };

    const id = `TG-${randomBytes(5).toString("hex").toUpperCase()}`;
    const prep = Math.max(...c.items.map((i) => i.prep_minutes));
    await q.query(
      `INSERT INTO orders (id, user_id, restaurant_id, confirmation_id, total, address, prep_minutes, travel_minutes, placed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [id, userId, c.restaurant.id, conf.id, c.total, c.profile.address, prep, travelMinutes(c.restaurant, c.profile), new Date()]);
    await q.query(
      `INSERT INTO order_items (order_id, dish_id, added_by, name, unit_price, quantity)
       SELECT $1, d.id, i.added_by, d.name, d.price, i.quantity FROM cart_items i JOIN dishes d ON d.id = i.dish_id WHERE i.user_id = $2`,
      [id, userId]);
    await q.query("DELETE FROM cart_items WHERE user_id = $1", [userId]);
    await q.query("UPDATE carts SET restaurant_id = NULL, extra_allergens = '{}', extra_diet = NULL, share_code = NULL, updated_at = now() WHERE user_id = $1", [userId]);
    return { orderId: id };
  });

  // Returned, not thrown, from the transaction: the second-stage id must be committed before we report it.
  if (result.second)
    throw new AppError("SECOND_CONFIRMATION_REQUIRED",
      `The order was NOT placed. ₹${result.total} is above ₹${HIGH_VALUE_LIMIT}, so ask the user once more, naming the total. If they say yes again, call place_order with the new confirmation_id.`,
      { ...result.second, total: result.total });
  return result.orderId!;
}
