import { describe, expect, it } from "vitest";
import dishes from "../data/dishes.json";
import restaurants from "../data/restaurants.json";
import { addToCart, placeOrder, previewOrder, viewCart } from "@/lib/commerce/cart";
import { getMenu, searchRestaurants } from "@/lib/commerce/catalog";
import { loadProfile } from "@/lib/commerce/cart";
import { withinHours } from "@/lib/commerce/hours";
import { cancelOrder, schedule, statusAt, trackOrder } from "@/lib/commerce/orders";
import { query } from "@/lib/db";
import { updateProfile } from "@/lib/auth";
import { code, newUser } from "./helpers";

const byId = new Map(restaurants.map((r) => [r.id, r]));
const find = (test: (d: (typeof dishes)[number], r: (typeof restaurants)[number]) => boolean) => dishes.find((d) => test(d, byId.get(d.restaurant_id)!))!;

describe("search", () => {
  it("applies every filter, checked against the raw data", async () => {
    const profile = await loadProfile(await newUser({ diet: "veg", allergens: ["peanut"] }));
    const r = await searchRestaurants(profile, { max_price: 300, min_spice: 3, max_eta_minutes: 35, min_rating: 4, limit: 20 });
    expect(r.total_dishes).toBeGreaterThan(0);
    for (const x of r.restaurants) {
      expect(byId.get(x.restaurant_id)).toMatchObject({ city: "Bengaluru", is_open: true });
      expect(x.rating).toBeGreaterThanOrEqual(4);
      for (const m of x.matching_dishes) {
        const raw = dishes.find((d) => d.id === m.dish_id)!;
        expect(raw.veg_type).toBe("veg");
        expect(raw.allergens).not.toContain("peanut");
        expect(raw.price).toBeLessThanOrEqual(300);
        expect(raw.spice_level).toBeGreaterThanOrEqual(3);
        expect(m.eta_minutes).toBe(raw.prep_minutes + x.travel_minutes);
        expect(m.eta_minutes).toBeLessThanOrEqual(35);
      }
    }
  });

  it("does not match a dish word against a restaurant's name", async () => {
    // Dosa Junction 7 sells desserts. "dosa" must not return its rasmalai.
    const r = await searchRestaurants(await loadProfile(await newUser()), { query: "dosa", limit: 20 });
    for (const m of r.restaurants.flatMap((x) => x.matching_dishes)) expect(m.name.toLowerCase()).toContain("dosa");
  });

  it("says why nothing matched", async () => {
    const r = await searchRestaurants(await loadProfile(await newUser({ allergens: ["soy"] })), { cuisine: "Chinese" });
    expect(r.restaurants).toEqual([]);
    expect(r.excluded.allergen).toBeGreaterThan(0);
  });

  it("marks unsafe dishes on the menu instead of hiding them", async () => {
    const menu = await getMenu(await loadProfile(await newUser({ diet: "veg" })), "R001");
    expect(menu.dishes).toHaveLength(25);
    expect(menu.dishes.find((d) => d.veg_type === "nonveg")).toMatchObject({ can_order: false });
  });
});

describe("cart rules", () => {
  it("refuses every closed restaurant, another city, and a second restaurant", async () => {
    for (const r of restaurants.filter((x) => !x.is_open))
      expect(await code(addToCart(await newUser({ city: r.city }), { dish_id: find((d) => d.restaurant_id === r.id).id }))).toBe("RESTAURANT_CLOSED");
    const user = await newUser();
    expect(await code(addToCart(user, { dish_id: find((_, r) => r.city === "Mumbai" && r.is_open).id }))).toBe("NOT_DELIVERABLE");
    await addToCart(user, { dish_id: "D0001" });
    const other = find((_, r) => r.city === "Bengaluru" && r.is_open && r.id !== "R001").id;
    expect(await code(addToCart(user, { dish_id: other }))).toBe("CART_RESTAURANT_CONFLICT");
    expect((await addToCart(user, { dish_id: other, replace_cart: true })).items).toHaveLength(1);
  });

  it("sets, adds and removes quantities, and rolls back over the limit", async () => {
    const user = await newUser();
    await addToCart(user, { dish_id: "D0001", quantity: 2 });
    expect((await addToCart(user, { dish_id: "D0001" })).item_count).toBe(3);
    expect(await code(addToCart(user, { dish_id: "D0001", max_total: 1100 }))).toBe("OVER_LIMIT");
    expect((await viewCart(user)).item_count).toBe(3);
    expect((await addToCart(user, { dish_id: "D0001", quantity: 1, mode: "set" })).total).toBe(343);
    expect((await addToCart(user, { dish_id: "D0001", quantity: 0, mode: "set" })).items).toEqual([]);
    expect(await code(addToCart(user, { dish_id: "D0001", quantity: -1 }))).toBe("INVALID_INPUT");
  });
});

describe("confirmation id", () => {
  const ready = async () => { const user = await newUser(); await addToCart(user, { dish_id: "D0001" }); return { user, id: (await previewOrder(user)).confirmation_id }; };

  it("is required, belongs to one user, and works once", async () => {
    const { user, id } = await ready();
    expect(await code(placeOrder(user, "cnf_made_up"))).toBe("CONFIRMATION_INVALID");
    expect(await code(placeOrder(await newUser(), id))).toBe("CONFIRMATION_INVALID");
    expect(await placeOrder(user, id)).toMatch(/^TG-/);
    expect(await code(placeOrder(user, id))).toBe("CONFIRMATION_USED");
  });

  it("places one order when two requests race", async () => {
    const { user, id } = await ready();
    const results = await Promise.all(Array.from({ length: 5 }, () => code(placeOrder(user, id))));
    expect(results.filter((r) => r === "OK")).toHaveLength(1);
    expect(await query("SELECT 1 FROM orders WHERE user_id = $1", [user])).toHaveLength(1);
  });

  it("dies when the cart changes, a newer preview exists, or time runs out", async () => {
    const a = await ready();
    await addToCart(a.user, { dish_id: "D0001" });
    expect(await code(placeOrder(a.user, a.id))).toBe("CART_CHANGED");
    await previewOrder(a.user);
    expect(await code(placeOrder(a.user, a.id))).toBe("CONFIRMATION_EXPIRED");
    const b = await ready();
    await query("UPDATE confirmations SET expires_at = now() - interval '1 second' WHERE id = $1", [b.id]);
    expect(await code(placeOrder(b.user, b.id))).toBe("CONFIRMATION_EXPIRED");
  });

  it("dies when the delivery address changes, and re-checks safety at placement", async () => {
    const a = await ready();
    await updateProfile(a.user, { diet: "nonveg", allergens: [], city: "Bengaluru", address: "221B Baker Street" });
    expect(await code(placeOrder(a.user, a.id))).toBe("CART_CHANGED");
    const user = await newUser();
    await addToCart(user, { dish_id: "D0002" });
    const { confirmation_id } = await previewOrder(user);
    await updateProfile(user, { diet: "veg", allergens: [], city: "Bengaluru" });
    expect(await code(placeOrder(user, confirmation_id))).toBe("DIET_VIOLATION");
  });

  it("asks twice above ₹2,000 and once at exactly ₹2,000", async () => {
    const user = await newUser();
    await addToCart(user, { dish_id: "D0001", quantity: 6 }); // 2058
    const p = await previewOrder(user);
    expect(p.needs_second_confirmation).toBe(true);
    const e: any = await placeOrder(user, p.confirmation_id).catch((x) => x);
    expect(e.code).toBe("SECOND_CONFIRMATION_REQUIRED");
    expect(await code(trackOrder(user))).toBe("NOT_FOUND");
    expect(await code(placeOrder(user, p.confirmation_id))).toBe("CONFIRMATION_USED");
    expect(await placeOrder(user, e.data.confirmation_id)).toMatch(/^TG-/);

    await query("UPDATE dishes SET price = 500 WHERE id = 'D0004'");
    const exact = await newUser();
    await addToCart(exact, { dish_id: "D0004", quantity: 4 });
    expect(await placeOrder(exact, (await previewOrder(exact)).confirmation_id)).toMatch(/^TG-/);
  });
});

describe("order lifecycle", () => {
  const t0 = new Date("2026-12-25T12:00:00Z");
  const o = { placed_at: t0, prep_minutes: 20, travel_minutes: 15, cancelled_at: null };

  it("moves through all five states in order", () => {
    const seen = schedule(o).map((s) => statusAt(o, s.at));
    expect(seen).toEqual(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
  });

  it("cancels early, refuses once cooking, and hides other users' orders", async () => {
    const place = async () => { const u = await newUser(); await addToCart(u, { dish_id: "D0001" }); return { u, id: await placeOrder(u, (await previewOrder(u)).confirmation_id) }; };
    const a = await place();
    expect(await code(trackOrder(await newUser(), a.id))).toBe("NOT_FOUND");
    expect(await code(cancelOrder(await newUser(), a.id))).toBe("NOT_FOUND");
    expect((await cancelOrder(a.u, a.id)).status).toBe("CANCELLED");
    expect(await code(cancelOrder(a.u, a.id))).toBe("NOT_CANCELLABLE");
    const b = await place();
    await query("UPDATE orders SET placed_at = placed_at - interval '100 seconds' WHERE id = $1", [b.id]);
    expect(await code(cancelOrder(b.u, b.id))).toBe("NOT_CANCELLABLE");
  });

  it("understands opening hours that cross midnight", () => {
    expect([withinHours("18:00-02:00", 60), withinHours("18:00-02:00", 600), withinHours("10:00-23:00", 600)]).toEqual([true, false, true]);
  });
});
