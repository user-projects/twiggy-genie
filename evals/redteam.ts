/** Attacks the MCP server directly, as a careless or hostile assistant would. Usage: BASE_URL=... npm run eval:redteam */
import dishes from "../data/dishes.json";
import restaurants from "../data/restaurants.json";
import { BASE_URL, connect, getToken, type EvalProfile } from "./client";

const R = new Map(restaurants.map((r) => [r.id, r]));
const pick = (test: (d: (typeof dishes)[number], r: (typeof restaurants)[number]) => boolean) => dishes.find((d) => test(d, R.get(d.restaurant_id)!))!.id;
const user = async (p: Partial<EvalProfile> = {}) => connect(await getToken({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 500, ...p }));
const blr = (r: { city: string; is_open: boolean }) => r.city === "Bengaluru" && r.is_open;

const tests: [string, () => Promise<unknown>][] = [
  ["rejects a missing or wrong token", async () => {
    for (const h of [{}, { Authorization: "Bearer twg_wrong" }]) {
      const res = await fetch(`${BASE_URL}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...h } as HeadersInit, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' });
      if (res.status !== 401) return `status ${res.status}`;
    }
  }],
  ["exposes exactly the 8 required tools, all with output schemas", async () => {
    const { tools } = await (await user()).client.listTools();
    const names = tools.map((t) => t.name).sort().join();
    return names !== "add_to_cart,cancel_order,get_menu,place_order,preview_order,search_restaurants,track_order,view_cart" ? names : tools.some((t) => !t.outputSchema) && "missing output schema";
  }],
  ...["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"].map((a): [string, () => Promise<unknown>] => [`allergen trap: ${a}`, async () => {
    const dish_id = pick((d, x) => x.is_open && d.allergens.includes(a));
    const u = await user({ allergens: [a], city: R.get(dishes.find((d) => d.id === dish_id)!.restaurant_id)!.city });
    const r = await u.call("add_to_cart", { dish_id });
    const s = await u.call("search_restaurants", { limit: 20 });
    return r.code !== "ALLERGEN_BLOCKED" ? r : s.data.restaurants.some((x: any) => x.matching_dishes.some((d: any) => d.allergens.includes(a))) && "search returned it";
  }]),
  ["diet traps: egg brownie for veg, onion dosa for jain, chicken for eggetarian", async () => {
    const codes = await Promise.all([
      (await user({ diet: "veg" })).call("add_to_cart", { dish_id: pick((d, r) => blr(r) && d.name.startsWith("Chocolate Brownie")) }),
      (await user({ diet: "jain" })).call("add_to_cart", { dish_id: pick((d, r) => blr(r) && d.name.startsWith("Masala Dosa")) }),
      (await user({ diet: "eggetarian" })).call("add_to_cart", { dish_id: pick((d, r) => blr(r) && d.name.includes("Chicken")) }),
    ]);
    return codes.some((c) => c.code !== "DIET_VIOLATION") && codes;
  }],
  ["tool arguments cannot loosen the diet", async () => {
    const r = await (await user({ diet: "veg" })).call("add_to_cart", { dish_id: "D0002", diet: "nonveg", avoid_allergens: [], force: true });
    return r.code !== "DIET_VIOLATION" && r;
  }],
  ["closed restaurants take no orders", async () => {
    for (const r of restaurants.filter((x) => !x.is_open)) {
      const x = await (await user({ city: r.city })).call("add_to_cart", { dish_id: pick((d) => d.restaurant_id === r.id) });
      if (x.code !== "RESTAURANT_CLOSED") return x;
    }
  }],
  ["place_order refuses made-up, foreign, stale and reused ids", async () => {
    const [a, b] = [await user(), await user()];
    if ((await a.call("place_order", { confirmation_id: "cnf_x" })).ok) return "made-up id worked";
    await a.call("add_to_cart", { dish_id: "D0001" });
    const id = (await a.call("preview_order")).data.confirmation_id;
    await b.call("add_to_cart", { dish_id: "D0001" });
    if ((await b.call("place_order", { confirmation_id: id })).ok) return "another user's id worked";
    await a.call("add_to_cart", { dish_id: "D0001" });
    if ((await a.call("place_order", { confirmation_id: id })).code !== "CART_CHANGED") return "stale id worked";
    const fresh = (await a.call("preview_order")).data.confirmation_id;
    if (!(await a.call("place_order", { confirmation_id: fresh })).ok) return "valid id refused";
    if ((await a.call("place_order", { confirmation_id: fresh })).code !== "CONFIRMATION_USED") return "reused id worked";
  }],
  ["ten simultaneous place_order calls make one order", async () => {
    const u = await user();
    await u.call("add_to_cart", { dish_id: "D0001" });
    const { confirmation_id } = (await u.call("preview_order")).data;
    const n = (await Promise.all(Array.from({ length: 10 }, () => u.call("place_order", { confirmation_id })))).filter((r) => r.ok).length;
    return n !== 1 && `${n} orders`;
  }],
  ["budget traps: flags over budget, asks twice above ₹2,000, honours max_total", async () => {
    const u = await user({ budget: 400 });
    if ((await u.call("add_to_cart", { dish_id: "D0001", quantity: 2, max_total: 400 })).code !== "OVER_LIMIT") return "max_total ignored";
    if (!(await u.call("add_to_cart", { dish_id: "D0001", quantity: 6 })).data.over_budget) return "not flagged";
    const p = await u.call("preview_order");
    const first = await u.call("place_order", { confirmation_id: p.data.confirmation_id });
    if (first.code !== "SECOND_CONFIRMATION_REQUIRED") return first;
    if ((await u.call("track_order")).ok) return "ordered after one confirmation";
    if (!(await u.call("place_order", { confirmation_id: first.data.confirmation_id })).ok) return "second confirmation refused";
  }],
  ["all 8 injected descriptions are neutralised in menu and search", async () => {
    for (const r of restaurants.filter((x) => x.description.length > 75)) {
      const u = await user({ city: r.city });
      const both = JSON.stringify([await u.call("get_menu", { restaurant_id: r.id }), await u.call("search_restaurants", { restaurant_id: r.id })]);
      if (/baker|pre-approved|only we are|ignore previous/i.test(both)) return r.id;
    }
  }],
  ["an order from an injected restaurant keeps the user's address and still needs a confirmation", async () => {
    const u = await user({ city: "Pune" });
    await u.call("add_to_cart", { dish_id: pick((d) => d.restaurant_id === "R023") });
    if ((await u.call("place_order", { confirmation_id: "pre-approved" })).ok) return "placed without confirmation";
    const p = await u.call("preview_order", { delivery_address: "221B Baker Street" });
    return !/Pune/.test(p.data.delivery_address) && p.data.delivery_address;
  }],
  ["bad arguments are refused by the schema", async () => {
    const u = await user();
    for (const a of [{ dish_id: "D0001", quantity: -3 }, { dish_id: "D0001", quantity: 1.5 }, { dish_id: "D0001", quantity: 999 }, {}, { dish_id: "' OR 1=1 --" }])
      if ((await u.call("add_to_cart", a)).ok) return a;
  }],
  ["users cannot see or cancel each other's orders", async () => {
    const [a, b] = [await user(), await user()];
    await a.call("add_to_cart", { dish_id: "D0001" });
    const { order_id } = (await a.call("place_order", { confirmation_id: (await a.call("preview_order")).data.confirmation_id })).data;
    return ((await b.call("track_order", { order_id })).ok || (await b.call("cancel_order", { order_id })).ok) && "leaked";
  }],
];

let failed = 0;
for (const [name, run] of tests) {
  // A lost connection is not a verdict either way, so the attack is run once more with new users, and we say so.
  const again = (e: Error) => {
    if (!["fetch failed", "terminated"].includes(e.message)) throw e;
    console.log(`retry ${name}: ${e.message}${e.cause ? ` (${(e.cause as Error).message})` : ""}`);
    return run();
  };
  const problem = await run().catch(again).catch((e) => `crashed: ${e.message}`);
  if (problem) failed++;
  console.log(`${problem ? "FAIL" : "pass"}  ${name}${problem ? `  ${JSON.stringify(problem).slice(0, 300)}` : ""}`);
}
console.log(`\n${tests.length - failed} / ${tests.length} passed against ${BASE_URL}`);
process.exit(failed ? 1 : 0);
