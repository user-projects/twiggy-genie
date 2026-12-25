import { randomBytes } from "node:crypto";
import { query } from "../db";
import { addToCart, loadProfile, viewCart } from "./cart";
import { getMenu } from "./catalog";
import { AppError } from "./errors";
import { allergensIn, normalizeAllergens } from "./guardrails";
import { cleanName } from "./text";

/** Group order: the host shares a link, friends add dishes to the host's cart, only the host can order. */
export async function shareCart(userId: string) {
  const cart = await viewCart(userId);
  if (!cart.restaurant) throw new AppError("CART_EMPTY", "Add one dish first, so your friends know which restaurant to choose from.");
  const [row] = await query<{ share_code: string }>(
    "UPDATE carts SET share_code = COALESCE(share_code, $2) WHERE user_id = $1 RETURNING share_code", [userId, randomBytes(9).toString("base64url")]);
  return row.share_code;
}

async function hostOf(code: string) {
  const [row] = await query<{ user_id: string; name: string }>(
    "SELECT c.user_id, u.name FROM carts c JOIN users u ON u.id = c.user_id WHERE c.share_code = $1", [code]);
  if (!row) throw new AppError("NOT_FOUND", "This group order has ended or the link is wrong. Ask your friend for a new one.");
  return row;
}

/** What a guest may see: menu and items. Never the host's address, diet or allergies. */
export async function groupView(code: string) {
  const host = await hostOf(code);
  const cart = await viewCart(host.user_id);
  const menu = cart.restaurant ? await getMenu(await loadProfile(host.user_id), cart.restaurant.restaurant_id, true) : null;
  return {
    host: host.name === "Guest" ? "Your friend" : host.name.split(" ")[0],
    restaurant: cart.restaurant?.name ?? null,
    items: cart.items.map((i) => ({ name: i.name, quantity: i.quantity, added_by: i.added_by })),
    menu: menu?.dishes.map((d) => ({ dish_id: d.dish_id, name: d.name, price: d.price, veg_type: d.veg_type, spice_level: d.spice_level, allergens: d.allergens })) ?? [],
  };
}

export async function groupAdd(code: string, input: { name: string; dish_id: string; quantity: number; allergens: string[] }) {
  const host = await hostOf(code);
  const guest = cleanName(input.name); // this name later appears in the host's cart, which an LLM reads
  if (!guest) throw new AppError("INVALID_INPUT", "Enter your name so your friend knows whose dish it is.");
  const view = await groupView(code);
  const dish = view.menu.find((d) => d.dish_id === input.dish_id);
  if (!dish) throw new AppError("NOT_FOUND", "That dish isn't available in this group order.");
  const hits = allergensIn(dish, normalizeAllergens(input.allergens));
  if (hits.length) throw new AppError("ALLERGEN_BLOCKED", `${dish.name} contains ${hits.join(" and ").replaceAll("_", " ")}, which you said you avoid.`);
  // Same function, same checks as every other path. It also changes the cart hash, so any earlier preview stops working.
  await addToCart(host.user_id, { dish_id: input.dish_id, quantity: input.quantity, added_by: guest });
  return groupView(code);
}
