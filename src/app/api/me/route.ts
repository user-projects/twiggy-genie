import { getAccount, profileSchema, updateProfile } from "@/lib/auth";
import { viewCart } from "@/lib/commerce/cart";
import { listOrders } from "@/lib/commerce/orders";
import { requireUser, route } from "@/lib/http";
import { loadState } from "@/lib/agent/state";
import { suggestions } from "@/lib/suggestions";

/** Everything the app needs on load, in one request. */
export const GET = route(async (req) => {
  const userId = await requireUser(req);
  const [a, cart, orders, state] = await Promise.all([getAccount(userId), viewCart(userId), listOrders(userId, 3), loadState(userId)]);
  return Response.json({
    name: a.name, email: a.email,
    profile: { diet: a.diet, allergens: a.allergens, city: a.city, address: a.address, budget: a.default_budget, lat: a.lat, lng: a.lng },
    cart, orders, history: state.history, awaiting_yes: state.awaiting?.type === "place", suggestions: suggestions(a.diet),
  });
});

export const PUT = route(async (req) => {
  const userId = await requireUser(req);
  await updateProfile(userId, profileSchema.parse(await req.json()));
  return Response.json({ ok: true });
});
