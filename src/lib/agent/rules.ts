import { MAX_PER_DISH, type CartView } from "../commerce/cart";
import { findRestaurant } from "../commerce/catalog";
import { BASE_DISHES, baseName, dishTag } from "../commerce/dish-tags";
import { favourites } from "../commerce/orders";
import { tokenize } from "../commerce/text";
import type { Turn } from "./genie";
import { saysWhatToEat, type Item, type Understanding } from "./nlu";
import type { Option } from "./state";

/** Genie without a model: every branch is plain code calling the same MCP tools. Returns the reply. */
export async function runRules(t: Turn, u: Understanding): Promise<string> {
  const { say } = t;
  switch (u.kind) {
    case "greet":
      return say("Hi! Tell me what you feel like eating. A dish, a budget, how fast, anything to avoid.",
        "Namaste! Batao kya khana hai: dish, budget, kitni jaldi, aur kya nahi chahiye.");
    case "thanks": return say("Enjoy your food!", "Maze se khao!");
    case "help":
      return "Tell me what you want in your own words, like “something spicy under ₹300 in 30 minutes”. I find it, show you the cart, and order only after you say yes. You can also say “make it two”, “swap the paneer”, “track my order” or “my usual”.";
    case "track": return track(t);
    case "cancel": return cancel(t);
    case "show_cart": return showCart(t);
    case "clear": return clear(t);
    case "checkout": return checkout(t);
    case "pick": return pickOption(t, u.pick!);
    case "edit": return edit(t, u);
    case "remove": return remove(t, u);
    case "swap": return swap(t, u);
    case "usual": return usual(t, u);
    case "question": return question(t);
    case "menu": return menu(t, u);
    case "browse": return browse(t, u);
    case "another": return another(t, u);
    case "address":
      return `I can't change the address from chat, so nobody can redirect your food with a message. Open Profile to edit it. Right now I deliver to ${t.profile.address}.`;
    default: return order(t, u);
  }
}

// ---- searching -----------------------------------------------------------------------------------------------------

/** One set of search arguments per item, always carrying every limit the user has stated. */
export function filters(t: Turn, u: Understanding, item: Item | undefined, portions: number) {
  const total = u.maxTotal ?? t.state.limits.maxTotal;
  const caps = [u.maxEach, total && Math.floor(total / portions)].filter((n): n is number => !!n);
  return {
    query: item?.words.filter((w) => w !== "meal").join(" ") || undefined,
    cuisine: u.cuisine, light: u.light || undefined,
    // A named dish beats a meal word: "gulab jamun for dinner" is still gulab jamun.
    course: item && u.course !== "dessert" ? undefined : u.course,
    min_spice: u.minSpice, max_spice: u.maxSpice, max_eta_minutes: u.maxEta, min_rating: u.minRating,
    max_price: caps.length ? Math.min(...caps) : undefined,
    sort_by: u.sort, ...t.limitArgs(),
  };
}

type Found = Option & { restaurant_id: string; words: string[] };

const flatten = (data: any): Found[] =>
  data.restaurants.flatMap((r: any) => r.matching_dishes.map((d: any) => ({
    dish_id: d.dish_id, name: d.name, price: d.price, spice_level: d.spice_level, eta_minutes: d.eta_minutes,
    restaurant: r.name, restaurant_id: r.restaurant_id, words: tokenize(baseName(d.name)),
  })));

/** "masala dosa" should prefer Masala Dosa over Mysore Masala Dosa. The sort is stable, so ranking is kept otherwise. */
const exactFirst = (found: Found[], item?: Item, exclude: string[] = []) => {
  const extra = (f: Found) => (item ? f.words.filter((w) => !item.words.includes(w)).length : 0);
  const key = item?.words.join(" ");
  return found
    .filter((f) => !exclude.some((w) => f.words.includes(w)))
    .sort((a, b) => Number(b.words.join(" ") === key) - Number(a.words.join(" ") === key) || (extra(a) > 1 ? 1 : 0) - (extra(b) > 1 ? 1 : 0));
};

/** At most one option per dish name, so three choices are really different. */
const variety = (found: Found[], n = 3) => {
  const seen = new Set<string>();
  return found.filter((f) => !seen.has(baseName(f.name)) && seen.add(baseName(f.name))).slice(0, n);
};

const strip = ({ dish_id, name, price, spice_level, eta_minutes, restaurant }: Option): Option => ({ dish_id, name, price, spice_level, eta_minutes, restaurant });
const line = (o: Option) => `${o.name} from ${o.restaurant}, ₹${o.price}, about ${o.eta_minutes} min`;

function offer(t: Turn, intro: string, found: Found[], quantity: number, replaces?: string, count = 3) {
  const options = variety(found, count).map(strip);
  t.state.shown.push(...options.map((o) => baseName(o.name)));
  t.state.options = options;
  t.state.optionQuantity = quantity;
  t.state.optionReplaces = replaces;
  t.emit({ type: "options", options });
  return `${intro}\n${options.map((o, i) => `${i + 1}. ${line(o)}`).join("\n")}\n${t.say("Which one would you like?", "Kaunsa chahiye?")}`;
}

// ---- ordering ------------------------------------------------------------------------------------------------------

export async function order(t: Turn, u: Understanding): Promise<string> {
  const { say, state } = t;

  // An answer to our own clarifying question is merged with what the user said before it.
  if (state.awaiting?.type === "clarify") {
    const p = state.awaiting.partial;
    u = { ...p, ...Object.fromEntries(Object.entries(u).filter(([, v]) => v !== undefined && v !== null && v !== false && !(Array.isArray(v) && !v.length))) } as Understanding;
  }

  const tooMany = [u.quantity, ...u.items.map((i) => i.quantity)].find((n) => n !== null && (n < 1 || n > MAX_PER_DISH));
  if (tooMany !== undefined) return `I can order from 1 to ${MAX_PER_DISH} of a dish at a time, not ${tooMany}. How many would you like?`;

  if (u.unknown.length && !u.items.length && !u.cuisine && !u.course && !u.restaurant)
    return say(`I couldn't match “${u.unknown.slice(0, 3).join(" ")}” to anything on Twiggy menus. What kind of food would you like? We have South Indian, North Indian, Chinese, biryani, street food, healthy bowls, seafood and desserts.`,
      `“${u.unknown.slice(0, 3).join(" ")}” Twiggy ke menu mein nahi mila. Kya khana hai: South Indian, North Indian, Chinese, biryani, street food, healthy, seafood ya dessert?`);

  // Ask or act: one question, only when the user has not said what they want to eat.
  if (!saysWhatToEat(u) && !(u.allergens.length && u.items.length)) {
    t.ask({ type: "clarify", partial: u });
    const known = [u.maxTotal && `under ₹${u.maxTotal}`, u.maxEta && `within ${u.maxEta} minutes`].filter(Boolean).join(" and ");
    return say(`Happy to${known ? ` find something ${known}` : " help"}. What are you in the mood for: a full meal, a snack or something sweet? And spicy or mild?`,
      `Zaroor${known ? `, ${known}` : ""}! Kya mood hai: poora khana, snack ya kuch meetha? Teekha ya halka?`);
  }

  let restaurantId: string | undefined;
  if (u.restaurant) {
    const { exact, similar } = await findRestaurant(u.restaurant, t.profile.city);
    if (!exact || exact.city !== t.profile.city) {
      const why = exact ? `${exact.name} is in ${exact.city}, and you're in ${t.profile.city}.` : `I can't find a restaurant called “${titleCase(u.restaurant)}” in ${t.profile.city}.`;
      t.ask({ type: "clarify", partial: { ...u, restaurant: undefined } });
      return similar.length
        ? `${why} The closest names are ${similar.map((r) => `${r.name} (${r.cuisine})`).join(", ")}. Did you mean one of these, or should I pick by dish or cuisine?`
        : `${why} What would you like to eat? I'll find a good place nearby.`;
    }
    restaurantId = exact.id;
  }

  t.state.lastAsk = u;
  t.state.shown = [];
  const items: (Item | undefined)[] = u.items.length ? u.items : [undefined];
  const qty = (i?: Item) => i?.quantity ?? u.quantity ?? 1;
  const portions = items.reduce((n, i) => n + qty(i), 0);
  const cart: CartView = (await t.tools.call("view_cart")).data;
  // "Add ..." continues the current cart, so look in the same restaurant first.
  const inCart = !restaurantId && u.additive ? cart.restaurant?.restaurant_id : undefined;

  const perItem: Found[][] = [];
  for (const item of items) {
    const args = filters(t, u, item, portions);
    const budget = t.profile.default_budget && !u.maxTotal && !u.maxEach ? Math.floor(t.profile.default_budget / portions) : 0;
    const search = async (extra: object) => {
      const r = await t.tools.call("search_restaurants", { ...args, restaurant_id: restaurantId, limit: items.length > 1 ? 20 : 8, ...extra });
      return { found: r.ok ? exactFirst(flatten(r.data), item, u.excludeWords) : [], excluded: r.data.excluded ?? {} };
    };
    let res = { found: [] as Found[], excluded: {} as Record<string, number> };
    if (inCart) res = await search({ restaurant_id: inCart });
    // Prefer dishes within the usual budget, but it is a preference, not a limit.
    // "Something spicy" most likely means a meal, so try mains before snacks and sweets.
    if (!item && !u.cuisine && !u.course) res = await search({ course: "main", ...(budget >= 90 && { max_price: budget }) });
    if (!res.found.length && budget >= 90) res = await search({ max_price: budget });
    if (!res.found.length) res = await search({});
    if (!res.found.length) return nothingFound(t, u, item, args, res.excluded, restaurantId);
    perItem.push(res.found);
  }

  // One cart is one restaurant, so every item has to come from the same place.
  const home = perItem[0].find((f) => perItem.every((l) => l.some((x) => x.restaurant_id === f.restaurant_id)));
  if (!home) return offer(t, "No single restaurant has all of that, and one order has to come from one place. Let's start with the first item:", perItem[0], qty(items[0]));
  const chosen = perItem.map((l) => l.find((f) => f.restaurant_id === home.restaurant_id)!);

  let intro = "";
  if (cart.item_count && cart.restaurant!.restaurant_id !== home.restaurant_id) {
    if (chosen.length > 1) {
      await emptyCart(t, cart);
      intro = `I started a new cart, because one order comes from one restaurant. `;
    } else {
      t.ask({ type: "replace_cart", dish: strip(chosen[0]), quantity: qty(items[0]) });
      return say(`I found ${line(chosen[0])}. Your cart already has ${describeItems(cart)} from ${cart.restaurant!.name}, and one order comes from one restaurant. Start a new cart with this instead?`,
        `${line(chosen[0])} mila. Lekin cart mein ${cart.restaurant!.name} se ${describeItems(cart)} hai, aur ek order ek hi restaurant se hota hai. Naya cart shuru karun?`);
    }
  }

  for (const [i, dish] of chosen.entries()) {
    const added = await t.tools.call("add_to_cart", { dish_id: dish.dish_id, quantity: qty(items[i]), max_total: u.maxTotal, ...t.limitArgs() });
    if (!added.ok) return explain(added.data);
    t.state.lastDishId = dish.dish_id;
  }

  const alternatives = chosen.length === 1 ? variety(perItem[0].filter((f) => baseName(f.name) !== baseName(chosen[0].name)), 2).map(strip) : [];
  t.state.options = alternatives;
  t.state.shown.push(...chosen.map((c) => baseName(c.name)), ...alternatives.map((o) => baseName(o.name)));
  t.state.optionQuantity = qty(items[0]);
  t.state.optionReplaces = chosen[0].dish_id;
  const others = alternatives.length ? ` ${say("Other good fits", "Aur options")}: ${alternatives.map((o, i) => `${i + 1}. ${o.name}, ₹${o.price}`).join("  ")}.` : "";
  return t.preview(intro + say(`I picked ${chosen.map((c, i) => `${qty(items[i])} × ${c.name}`).join(" and ")} from ${home.restaurant}.`,
    `${home.restaurant} se ${chosen.map((c, i) => `${qty(items[i])} × ${c.name}`).join(" aur ")} chuna hai.`) + others);
}

/** Explain the empty result, then relax taste, never safety, to find something close. */
async function nothingFound(t: Turn, u: Understanding, item: Item | undefined, args: ReturnType<typeof filters>, excluded: Record<string, number>, restaurantId?: string) {
  const what = item ? item.words.join(" ") : u.cuisine ? `${u.cuisine} food` : u.course ? `${u.course} options` : "food like that";
  const allergens = [...new Set([...t.profile.allergens, ...t.state.limits.allergens])].map((a) => a.replace("_", " "));
  const diet = t.state.limits.diet ?? t.profile.diet;
  const why =
    excluded.allergen ? `All the ${what} I can find conflicts with your ${allergens.join(" and ")} allergy, so I won't add it.`
      : excluded.diet ? `${titleCase(what)} doesn't fit your ${diet} diet, so I won't add it.`
        : excluded.price ? `I can't find ${what} ${u.maxTotal ? `within ₹${u.maxTotal}` : "at that price"}.`
          : excluded.eta ? `No ${what} can reach you within ${u.maxEta} minutes.`
            : excluded.closed ? "That restaurant is closed right now, so it can't take orders."
              : `I couldn't find ${what} in ${t.profile.city}.`;

  // Relax one step at a time; limitArgs (allergens, diet) stay in `args` on every try.
  const safetyBlocked = excluded.allergen || excluded.diet;
  const wasLookingFor = item ? courseOf(item.words) : u.course;
  const steps: object[] = [
    ...(item && item.words.length > 1 ? [...item.words].reverse().map((query) => ({ query })) : []),
    ...(!safetyBlocked && excluded.price ? [{ max_price: undefined, sort_by: "price" }] : []),
    ...(!safetyBlocked && excluded.eta ? [{ max_eta_minutes: undefined, sort_by: "eta" }] : []),
    { query: undefined, cuisine: undefined, course: wasLookingFor ?? "main" },
    { query: undefined, cuisine: undefined, course: undefined, min_spice: undefined, light: undefined },
  ];
  let found: Found[] = [];
  let overPrice = false;
  for (const step of steps) {
    const r = await t.tools.call("search_restaurants", { ...args, restaurant_id: excluded.closed ? undefined : restaurantId, limit: 10, ...step });
    if (r.ok) found = [...found, ...exactFirst(flatten(r.data), undefined, u.excludeWords)];
    if (variety(found).length === 3) break;
  }
  if (!found.length && args.max_price) { // nothing at all at this price: show the cheapest and say so
    const r = await t.tools.call("search_restaurants", { ...args, query: undefined, cuisine: undefined, course: undefined, max_price: undefined, sort_by: "price", limit: 10 });
    if (r.ok) found = flatten(r.data);
    overPrice = found.length > 0;
  }
  if (found.length) return offer(t, `${why} ${overPrice ? "Nothing else that suits you fits the price either. The cheapest dishes, all above it" : safetyBlocked ? "These are safe for you" : "The closest I have"}:`, found, item?.quantity ?? u.quantity ?? 1);
  t.ask({ type: "clarify", partial: { ...u, items: [], cuisine: undefined, course: undefined, maxTotal: undefined, maxEta: undefined } });
  return `${why} Would a different dish, a higher price or a longer wait work?`;
}

/** The course of the dish these words describe, so a refused brownie is replaced by a dessert and not by a curry. */
const courseOf = (words: string[]) => {
  const name = BASE_DISHES.find((n) => words.every((w) => tokenize(n).includes(w)));
  return name && dishTag(name).course;
};

async function pickOption(t: Turn, n: number): Promise<string> {
  const option = n === -1 ? t.state.options.at(-1) : t.state.options[n - 1];
  if (!option) return t.say("I'm not sure which one you mean. Which dish would you like?", "Kaunsa wala? Dish ka naam batao.");
  // Choosing "2" after "I picked X, or 2. Y" replaces X. Anything else already in the cart stays.
  const cart: CartView = (await t.tools.call("view_cart")).data;
  const old = cart.items.find((i) => i.dish_id === t.state.optionReplaces);
  const alone = cart.items.every((i) => i === old);
  const r = await t.tools.call("add_to_cart", { dish_id: option.dish_id, quantity: t.state.optionQuantity, replace_cart: alone || undefined, ...t.limitArgs() });
  if (r.code === "CART_RESTAURANT_CONFLICT") {
    t.ask({ type: "replace_cart", dish: option, quantity: t.state.optionQuantity });
    return `${option.name} is from ${option.restaurant}, but your cart has ${describeItems(cart)} from ${cart.restaurant!.name}. Start a new cart?`;
  }
  if (!r.ok) return explain(r.data);
  if (old && old.dish_id !== option.dish_id && r.data.items.some((i: { dish_id: string }) => i.dish_id === old.dish_id))
    await t.tools.call("add_to_cart", { dish_id: old.dish_id, quantity: 0, mode: "set" });
  t.state.lastDishId = option.dish_id;
  t.state.options = [];
  return t.preview(t.say(`Good choice: ${option.name} from ${option.restaurant}.`, `Badhiya: ${option.restaurant} se ${option.name}.`));
}

export async function replaceCart(t: Turn, dish: Option, quantity: number) {
  const r = await t.tools.call("add_to_cart", { dish_id: dish.dish_id, quantity, replace_cart: true, ...t.limitArgs() });
  if (!r.ok) return explain(r.data);
  t.state.lastDishId = dish.dish_id;
  return t.preview(t.say(`Started a new cart with ${dish.name} from ${dish.restaurant}.`, `${dish.restaurant} se ${dish.name} ke saath naya cart.`));
}

// ---- editing -------------------------------------------------------------------------------------------------------

/** The cart line the user means: by words if they gave any, else the only line, else the one touched last. */
function target(t: Turn, cart: CartView, words: string[] = []) {
  if (words.length) return cart.items.filter((i) => { const w = tokenize(i.name); return words.every((x) => w.includes(x)); });
  if (cart.items.length <= 1) return cart.items;
  return cart.items.filter((i) => i.dish_id === t.state.lastDishId);
}

async function edit(t: Turn, u: Understanding): Promise<string> {
  const cart: CartView = (await t.tools.call("view_cart")).data;
  if (!cart.items.length) {
    if (t.state.options.length) {
      t.state.optionQuantity = u.quantity ?? 1;
      return t.say(`${u.quantity} of which one? ${t.state.options.map((o, i) => `${i + 1}. ${o.name}`).join("  ")}`, `Kaunsa ${u.quantity}? ${t.state.options.map((o, i) => `${i + 1}. ${o.name}`).join("  ")}`);
    }
    t.ask({ type: "clarify", partial: { ...u, kind: "order", items: [] } });
    return t.say(`${u.quantity} of what? Your cart is empty. Tell me a dish and I'll add ${u.quantity}.`, `${u.quantity} kya? Cart abhi khaali hai. Dish batao, main ${u.quantity} add kar dunga.`);
  }
  const lines = target(t, cart, u.items[0]?.words);
  if (lines.length !== 1) return `Which dish should I change: ${(lines.length ? lines : cart.items).map((i) => i.name).join(" or ")}?`;
  const quantity = Math.max(0, u.delta ? lines[0].quantity + u.quantity! : u.quantity!);
  if (quantity > MAX_PER_DISH) return `I can order at most ${MAX_PER_DISH} of a dish at a time. Your cart still has ${lines[0].quantity} × ${lines[0].name}.`;
  if (quantity === 0) return remove(t, { ...u, items: [{ quantity: null, words: tokenize(lines[0].name) }] });
  const r = await t.tools.call("add_to_cart", { dish_id: lines[0].dish_id, quantity, mode: "set", ...t.limitArgs() });
  if (!r.ok) return explain(r.data);
  t.state.lastDishId = lines[0].dish_id;
  return t.preview(t.say(`Changed to ${quantity} × ${lines[0].name}.`, `${lines[0].name} ab ${quantity} hai.`));
}

async function remove(t: Turn, u: Understanding): Promise<string> {
  const cart: CartView = (await t.tools.call("view_cart")).data;
  if (!cart.items.length) return "Your cart is already empty.";
  const lines = target(t, cart, u.items[0]?.words);
  if (lines.length !== 1) return `Which one should I remove: ${cart.items.map((i) => i.name).join(" or ")}?`;
  const r = await t.tools.call("add_to_cart", { dish_id: lines[0].dish_id, quantity: 0, mode: "set" });
  if (!r.data.item_count) { t.emit({ type: "cart", cart: r.data }); return `Removed ${lines[0].name}. Your cart is empty now. What would you like instead?`; }
  return t.preview(`Removed ${lines[0].name}.`);
}

async function swap(t: Turn, u: Understanding): Promise<string> {
  const cart: CartView = (await t.tools.call("view_cart")).data;
  if (!cart.items.length) {
    if (u.items.length || u.cuisine || u.course) return order(t, { ...u, kind: "order" });
    t.ask({ type: "clarify", partial: { ...u, kind: "order" } });
    return "There's nothing in your cart to swap yet. What would you like to eat?";
  }
  const lines = target(t, cart, u.swapFrom);
  if (lines.length !== 1) return `Which dish should I swap: ${cart.items.map((i) => i.name).join(" or ")}?`;
  const old = lines[0];
  if (u.relativeSpice === "less" && old.spice_level === 0) return `${old.name} is already as mild as it gets (0 out of 5). Want something else instead?`;

  const args = {
    ...filters(t, u, u.items[0], old.quantity),
    course: u.items.length || u.cuisine ? undefined : u.course ?? dishTag(old.name).course, // a main stays a main
    ...(u.relativeSpice === "less" && { max_spice: old.spice_level - 1 }),
    ...(u.relativeSpice === "more" && { min_spice: Math.min(5, old.spice_level + 1) }),
    limit: 10,
  };
  // Stay in the same restaurant when possible, so the rest of the cart survives.
  let r = await t.tools.call("search_restaurants", { ...args, restaurant_id: cart.restaurant!.restaurant_id });
  const oldWords = tokenize(baseName(old.name));
  const similar = (f: Found) => !u.items.length && f.words.some((w) => oldWords.includes(w) && w !== "masala"); // Mysore dosa -> plain dosa
  const usable = (d: any) => exactFirst(flatten(d), u.items[0], u.excludeWords).filter((f) => baseName(f.name) !== baseName(old.name))
    .sort((a, b) => Number(similar(b)) - Number(similar(a)));
  let found = r.ok ? usable(r.data) : [];
  const same = found.length > 0;
  if (!same) { r = await t.tools.call("search_restaurants", args); found = r.ok ? usable(r.data) : []; }
  if (!found.length) return `I couldn't find a ${u.relativeSpice === "less" ? "milder " : ""}replacement for ${old.name} that fits your diet and limits. I've left your cart as it was.`;
  if (!same && cart.items.length > 1)
    return offer(t, `${cart.restaurant!.name} has nothing that fits, and a different restaurant would mean a new cart. The closest matches:`, found, old.quantity, old.dish_id);

  const spice = u.relativeSpice ? ` (spice ${found[0].spice_level} instead of ${old.spice_level})` : "";
  return replaceLine(t, old, found[0], same, spice);
}

/** Add first, remove second: if the new dish is refused, the user still has the old one. */
async function replaceLine(t: Turn, old: CartView["items"][number], next: Found, same: boolean, note = "") {
  const added = await t.tools.call("add_to_cart", { dish_id: next.dish_id, quantity: old.quantity, replace_cart: !same || undefined, ...t.limitArgs() });
  if (!added.ok) return explain(added.data);
  if (same) await t.tools.call("add_to_cart", { dish_id: old.dish_id, quantity: 0, mode: "set" });
  t.state.lastDishId = next.dish_id;
  return t.preview(t.say(`Swapped ${old.name} for ${next.name}${note}${same ? "" : ` from ${next.restaurant}`}.`, `${old.name} ki jagah ${next.name}${note}.`));
}

/** "Something else", "anything cheaper?": the last request again, without the dishes already suggested. */
async function another(t: Turn, u: Understanding): Promise<string> {
  const { state } = t;
  const cart: CartView = (await t.tools.call("view_cart")).data;
  const old = cart.items.find((i) => i.dish_id === state.lastDishId) ?? (cart.items.length === 1 ? cart.items[0] : undefined);
  const saysMore = u.items.length || u.cuisine || u.course || u.minSpice !== undefined || u.maxSpice !== undefined || u.light;
  const ask = saysMore ? u : state.lastAsk;
  if (!ask) return order(t, { ...u, kind: "order", unknown: [] });

  const quantity = old?.quantity ?? state.optionQuantity;
  const price = old?.unit_price ?? Math.min(...state.options.map((o) => o.price));
  const args = {
    ...filters(t, { ...ask, maxTotal: u.maxTotal ?? ask.maxTotal }, ask.items[0], quantity), limit: 20,
    ...(u.cheaper && { sort_by: "price", ...(Number.isFinite(price) && { max_price: price - 1 }) }),
  };
  const fresh = (d: any) => exactFirst(flatten(d), undefined, ask.excludeWords).filter((f) => f.dish_id !== old?.dish_id && (u.cheaper || !state.shown.includes(baseName(f.name))));
  let found: Found[] = [];
  // Same request first, then the same kind of dish, then anything that suits the user.
  for (const looser of [{}, { query: undefined, cuisine: undefined, course: ask.items[0] ? courseOf(ask.items[0].words) ?? "main" : ask.course ?? "main" }, { query: undefined, cuisine: undefined, course: "main" }, { query: undefined, cuisine: undefined, course: undefined }]) {
    const r = await t.tools.call("search_restaurants", { ...args, ...looser });
    if (r.ok) found = fresh(r.data);
    if (found.length) break;
  }
  if (!found.length) return u.cheaper ? "That's already the cheapest option that suits you." : "I've shown you everything that fits. Want to change the budget, the spice level or the kind of food?";
  return offer(t, u.cheaper ? "Cheaper options:" : "Here are some others:", found, quantity, old?.dish_id);
}

async function menu(t: Turn, u: Understanding): Promise<string> {
  const cart: CartView = (await t.tools.call("view_cart")).data;
  let id = cart.restaurant?.restaurant_id;
  if (u.restaurant) {
    const { exact, similar } = await findRestaurant(u.restaurant, t.profile.city);
    if (!exact) return `I can't find a restaurant called “${titleCase(u.restaurant)}” in ${t.profile.city}.${similar.length ? ` The closest names are ${similar.map((r) => r.name).join(", ")}.` : ""} Which one should I open?`;
    id = exact.id;
  }
  if (!id) return "Which restaurant's menu would you like to see? You can also just tell me a dish or a cuisine.";
  const { restaurant, dishes } = (await t.tools.call("get_menu", { restaurant_id: id })).data;
  if (!restaurant.is_open) return `${restaurant.name} is closed right now, so it can't take orders. Want something similar from another place?`;
  const ok = dishes.filter((d: any) => d.can_order);
  if (!ok.length) return `${restaurant.name} has nothing I can order for you. ${dishes[0]?.blocked_reason ? "Everything there conflicts with your profile or your address." : ""} Want me to look elsewhere?`;
  const found: Found[] = ok.sort((a: any, b: any) => b.rating - a.rating).map((d: any) => ({ dish_id: d.dish_id, name: d.name, price: d.price, spice_level: d.spice_level, eta_minutes: d.eta_minutes, restaurant: restaurant.name, restaurant_id: id!, words: tokenize(baseName(d.name)) }));
  const left = dishes.length - ok.length;
  return offer(t, `${restaurant.name} (${restaurant.cuisine}), rated ${restaurant.rating}. ${ok.length} of its ${dishes.length} dishes suit you${left ? `; I've left out ${left} that don't` : ""}. The best rated:`, found, 1, undefined, 6);
}

async function browse(t: Turn, u: Understanding): Promise<string> {
  const r = await t.tools.call("search_restaurants", { ...filters(t, u, u.items[0], 1), sort_by: "rating", limit: 20 });
  if (!r.data.total_restaurants) return `I couldn't find an open place like that in ${t.profile.city}. Want me to try another cuisine?`;
  const top = [...r.data.restaurants].sort((a: any, b: any) => b.rating - a.rating).slice(0, 5);
  t.state.options = flatten({ restaurants: top.map((x: any) => ({ ...x, matching_dishes: x.matching_dishes.slice(0, 1) })) }).map(strip);
  t.state.optionQuantity = 1;
  t.state.optionReplaces = undefined;
  t.emit({ type: "options", options: t.state.options });
  return `The best rated open places for you in ${t.profile.city}:\n${top.map((x: any, i: number) => `${i + 1}. ${x.name}, ${x.cuisine}, rated ${x.rating}. Try ${x.matching_dishes[0].name}, ₹${x.matching_dishes[0].price}`).join("\n")}\nPick a number, or ask for a place's menu.`;
}

async function emptyCart(t: Turn, cart: CartView) {
  for (const i of cart.items) await t.tools.call("add_to_cart", { dish_id: i.dish_id, quantity: 0, mode: "set" });
}

async function clear(t: Turn) {
  const cart: CartView = (await t.tools.call("view_cart")).data;
  await emptyCart(t, cart);
  t.state.options = [];
  t.state.limits.maxTotal = undefined;
  t.emit({ type: "cart", cart: { ...cart, items: [], item_count: 0, total: 0, restaurant: null, warnings: [], over_budget: false, eta_minutes: null } });
  return t.say("Your cart is empty. What would you like?", "Cart khaali kar diya. Ab kya chahiye?");
}

async function showCart(t: Turn) {
  const cart: CartView = (await t.tools.call("view_cart")).data;
  if (!cart.items.length) return t.say("Your cart is empty. What would you like to eat?", "Cart khaali hai. Kya khaoge?");
  return t.preview(t.say("Here's your cart.", "Yeh raha aapka cart."));
}

async function checkout(t: Turn) {
  const cart: CartView = (await t.tools.call("view_cart")).data;
  if (!cart.items.length) return t.say("Your cart is empty, so there's nothing to order yet. What would you like?", "Cart khaali hai. Pehle kuch choose karein?");
  return t.preview(t.say("Here's your order.", "Yeh raha aapka order."));
}

/** Facts about the cart, followed by the preview again, so the next "yes" clearly answers something. */
async function question(t: Turn) {
  const cart: CartView = (await t.tools.call("view_cart")).data;
  if (!cart.items.length) return "I can answer that once there's a dish to talk about. What would you like to eat?";
  return t.preview(cart.items.map((i) => `${i.quantity} × ${i.name}: spice ${i.spice_level} out of 5, ${i.veg_type === "nonveg" ? "non-veg" : i.veg_type}, ${i.allergens.length ? `contains ${i.allergens.join(", ").replaceAll("_", " ")}` : "no listed allergens"}, ₹${i.line_total}.`).join("\n"));
}

// ---- after ordering ------------------------------------------------------------------------------------------------

const STATUS_TEXT: Record<string, string> = {
  PLACED: "has been sent to the restaurant", ACCEPTED: "has been accepted by the restaurant", PREPARING: "is being cooked",
  OUT_FOR_DELIVERY: "is on its way", DELIVERED: "has been delivered", CANCELLED: "was cancelled",
};

async function track(t: Turn) {
  const r = await t.tools.call("track_order");
  if (!r.ok) return (await t.tools.call("view_cart")).data.item_count ? question(t) : r.data.message; // "how long will it take?" before ordering
  t.emit({ type: "order", order: r.data });
  return `Order ${r.data.order_id} from ${r.data.restaurant.name} ${STATUS_TEXT[r.data.status]}.${r.data.can_cancel ? " You can still cancel it." : ""}`;
}

export async function cancel(t: Turn) {
  const latest = await t.tools.call("track_order");
  if (!latest.ok) return "You have no order to cancel. If you meant the cart, say “clear the cart”.";
  const r = await t.tools.call("cancel_order", { order_id: latest.data.order_id });
  if (!r.ok) return r.data.message;
  t.emit({ type: "order", order: r.data });
  return t.say(`Cancelled order ${r.data.order_id} from ${r.data.restaurant.name}.`, `${r.data.restaurant.name} ka order ${r.data.order_id} cancel ho gaya.`);
}

async function usual(t: Turn, u: Understanding) {
  if (u.repeat && !u.restaurant) return repeatLast(t);
  let restaurantId: string | undefined;
  if (u.restaurant) {
    const { exact } = await findRestaurant(u.restaurant, t.profile.city);
    if (!exact) return `I can't find a restaurant called “${titleCase(u.restaurant)}” in ${t.profile.city}. What would you like to eat?`;
    restaurantId = exact.id;
  }
  const [fav] = await favourites(t.userId, restaurantId);
  if (!fav) return "You haven't ordered enough for me to know your usual yet. What would you like today?";
  const cart: CartView = (await t.tools.call("view_cart")).data;
  const option: Option = { dish_id: fav.dish_id, name: fav.name, price: 0, spice_level: 0, eta_minutes: 0, restaurant: fav.restaurant_name };
  if (cart.item_count && cart.restaurant!.restaurant_id !== fav.restaurant_id) {
    t.ask({ type: "replace_cart", dish: option, quantity: u.quantity ?? fav.quantity });
    return `Your usual is ${fav.name} from ${fav.restaurant_name}, but your cart has food from ${cart.restaurant!.name}. Start a new cart?`;
  }
  // Goes through the same checks as any dish: the profile may have changed since last time.
  const r = await t.tools.call("add_to_cart", { dish_id: fav.dish_id, quantity: u.quantity ?? fav.quantity, mode: "set", ...t.limitArgs() });
  if (!r.ok) return `Your usual is ${fav.name} from ${fav.restaurant_name}, but I can't add it. ${explain(r.data)}`;
  t.state.lastDishId = fav.dish_id;
  return t.preview(t.say(`Your usual: ${fav.name} from ${fav.restaurant_name}. You've ordered it ${fav.times === 1 ? "once" : `${fav.times} times`}.`, `Aapka usual: ${fav.restaurant_name} se ${fav.name}.`));
}

/** The whole last order again. Every dish is checked again, because the profile or the menu may have changed. */
async function repeatLast(t: Turn) {
  const last = await t.tools.call("track_order");
  if (!last.ok) return "You haven't ordered anything yet, so there's nothing to repeat. What would you like today?";
  const cart: CartView = (await t.tools.call("view_cart")).data;
  if (cart.item_count) return `Your cart already has ${describeItems(cart)}. Say “clear the cart” first, then ask me to repeat your last order.`;
  const skipped: string[] = [];
  for (const i of last.data.items) {
    const r = await t.tools.call("add_to_cart", { dish_id: i.dish_id, quantity: i.quantity, mode: "set", ...t.limitArgs() });
    if (r.ok) t.state.lastDishId = i.dish_id; else skipped.push(`${i.name}: ${explain(r.data)}`);
  }
  if (skipped.length === last.data.items.length) return `I can't repeat that order. ${skipped.join(" ")}`;
  return t.preview(`Your last order from ${last.data.restaurant.name}.${skipped.length ? ` I left out ${skipped.join(" ")}` : ""}`);
}

// ---- wording -------------------------------------------------------------------------------------------------------

const describeItems = (c: CartView) => c.items.map((i) => `${i.quantity} × ${i.name}`).join(", ");
const titleCase = (s: string) => s.replace(/\b\p{L}/gu, (c) => c.toUpperCase());

/** Tool errors are written for agents; this keeps the part a person needs. */
const explain = (e: { message?: string }) => (e.message ?? "That didn't work.").replace(/ It cannot be ordered\. Offer a safe alternative\.| Ask the user, then retry.*$/g, " Want me to find something similar that's safe?");
