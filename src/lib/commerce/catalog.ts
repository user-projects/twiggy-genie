import { query } from "../db";
import type { Course, Cuisine, Diet, Dish, Profile, Restaurant } from "../types";
import { baseName, dishTag } from "./dish-tags";
import { AppError } from "./errors";
import { travelMinutes } from "./geo";
import { describeViolation, rulesFor, violation } from "./guardrails";
import { acceptsOrders } from "./hours";
import { describeRestaurant } from "./sanitize";
import { tokenize } from "./text";

interface Indexed { dish: Dish; words: Set<string>; course: Course; light: boolean }
interface Catalog { restaurants: Map<string, Restaurant>; menus: Map<string, Indexed[]>; loadedAt: number }

const TTL_MS = 5 * 60_000;
let cache: Promise<Catalog> | undefined;

/**
 * The catalogue is small and read-mostly, so search runs in memory (about 1 ms) instead of in SQL.
 * Anything that writes (cart, orders) re-reads the dish from Postgres, so a stale cache can never cause a bad order.
 */
async function catalog(): Promise<Catalog> {
  const current = await cache?.catch(() => undefined);
  if (current && Date.now() - current.loadedAt < TTL_MS) return current;
  cache = (async () => {
    const [rs, ds] = await Promise.all([
      query<Restaurant>("SELECT * FROM restaurants ORDER BY id"),
      query<Dish>("SELECT * FROM dishes ORDER BY id"),
    ]);
    const restaurants = new Map(rs.map((r) => [r.id, r]));
    const menus = new Map<string, Indexed[]>(rs.map((r) => [r.id, []]));
    for (const dish of ds) {
      const tag = dishTag(dish.name);
      const cuisine = restaurants.get(dish.restaurant_id)!.cuisine;
      menus.get(dish.restaurant_id)!.push({
        dish, course: tag.course, light: !!tag.light,
        words: new Set(tokenize(`${dish.name} ${tag.words ?? ""} ${tag.course} ${cuisine} ${dish.veg_type}`)),
      });
    }
    return { restaurants, menus, loadedAt: Date.now() };
  })();
  return cache;
}

export interface SearchInput {
  query?: string; cuisine?: Cuisine; course?: Course; light?: boolean;
  veg_only?: boolean; diet?: Diet; avoid_allergens?: string[];
  max_price?: number; min_rating?: number; max_eta_minutes?: number;
  min_spice?: number; max_spice?: number;
  restaurant_id?: string; include_closed?: boolean;
  sort_by?: "best" | "price" | "eta" | "rating"; limit?: number;
}

export interface DishHit {
  dish_id: string; name: string; price: number; veg_type: Dish["veg_type"]; jain_friendly: boolean;
  spice_level: number; allergens: string[]; rating: number; eta_minutes: number;
}

const QUERY_NOISE = new Set(
  "a an the some something anything food dish item order get me i want with for and or please from in of best good cheap nice tasty hot mild light jain friendly under lunch dinner spicy veg vegetarian free".split(" "));

async function search(profile: Profile, input: SearchInput) {
  const { restaurants, menus } = await catalog();
  // Agents often put adjectives in `query` despite the schema. Honour the ones that are really filters.
  const raw = tokenize(input.query ?? "");
  const words = raw.filter((w) => !QUERY_NOISE.has(w));
  const minSpice = input.min_spice ?? (raw.includes("spicy") && input.max_spice === undefined ? 3 : undefined);
  const extraDiet: Diet | undefined =
    input.diet === "jain" || raw.includes("jain") ? "jain" : input.veg_only || raw.includes("veg") || raw.includes("vegetarian") ? "veg" : input.diet;
  const rules = rulesFor(profile, { allergens: input.avoid_allergens, diet: extraDiet });
  // Why otherwise-matching dishes were left out. Lets an agent explain an empty result instead of guessing.
  const excluded = { allergen: 0, diet: 0, closed: 0, price: 0, eta: 0 };
  const hits: { r: Restaurant; travel: number; dishes: (DishHit & { score: number })[] }[] = [];

  for (const r of restaurants.values()) {
    if (r.city !== profile.city) continue;
    if (input.restaurant_id && r.id !== input.restaurant_id) continue;
    if (input.cuisine && r.cuisine !== input.cuisine) continue;
    if (input.min_rating && r.rating < input.min_rating) continue;
    // "Dosa Junction 7" sells desserts, so one shared word is not a match. Two words, e.g. "dosa junction", are.
    const nameWords = tokenize(r.name).filter((w) => words.includes(w));
    const dishQuery = nameWords.length >= 2 ? words.filter((w) => !nameWords.includes(w)) : words;
    const travel = travelMinutes(r, profile);
    const open = acceptsOrders(r);
    const dishes: (DishHit & { score: number })[] = [];

    for (const { dish, words: dishWords, course, light } of menus.get(r.id)!) {
      if (!dishQuery.every((w) => dishWords.has(w))) continue;
      if (input.course && course !== input.course) continue;
      if (input.light && !light) continue;
      if (minSpice !== undefined && dish.spice_level < minSpice) continue;
      if (input.max_spice !== undefined && dish.spice_level > input.max_spice) continue;
      const v = violation(dish, rules);
      if (v) { excluded[v.kind]++; continue; }
      if (!open && !input.include_closed) { excluded.closed++; continue; }
      if (input.max_price !== undefined && dish.price > input.max_price) { excluded.price++; continue; }
      const eta = dish.prep_minutes + travel;
      if (input.max_eta_minutes !== undefined && eta > input.max_eta_minutes) { excluded.eta++; continue; }
      dishes.push({ ...toHit(dish, eta), score: dish.rating * 2 + r.rating - eta / 30 - dish.price / 400 });
    }
    if (dishes.length) hits.push({ r, travel, dishes });
  }

  const by = input.sort_by ?? "best";
  const cmp = (a: DishHit & { score: number }, b: DishHit & { score: number }) =>
    by === "price" ? a.price - b.price || b.score - a.score
      : by === "eta" ? a.eta_minutes - b.eta_minutes || b.score - a.score
        : by === "rating" ? b.rating - a.rating || b.score - a.score
          : b.score - a.score;
  for (const h of hits) h.dishes.sort(cmp);
  hits.sort((a, b) => cmp(a.dishes[0], b.dishes[0]));

  return {
    city: profile.city,
    total_restaurants: hits.length,
    total_dishes: hits.reduce((n, h) => n + h.dishes.length, 0),
    restaurants: hits.slice(0, input.limit ?? 5).map(({ r, travel, dishes }) => ({
      ...summary(r), travel_minutes: travel,
      matching_dishes: dishes.slice(0, 4).map(({ score: _score, ...d }) => d),
    })),
    excluded,
  };
}

/**
 * An empty result is a dead end for an agent, and dead ends are where models start inventing dishes. So it comes with
 * up to three real, safe, orderable dishes instead. Taste is relaxed first, then price. Diet and allergens never are.
 */
export async function searchRestaurants(profile: Profile, input: SearchInput) {
  const result = await search(profile, input);
  const alternatives: (DishHit & { restaurant: string })[] = [];
  if (!result.total_dishes) {
    const safe = { diet: input.diet, veg_only: input.veg_only, avoid_allergens: input.avoid_allergens, limit: 5 };
    const words = tokenize(input.query ?? "").filter((w) => !QUERY_NOISE.has(w) && !/^\d+$/.test(w)).reverse();
    const course = input.course ?? "main";
    const steps: SearchInput[] = [
      ...(words.length > 1 ? words.map((query) => ({ query, max_price: input.max_price })) : []),
      { course, max_price: input.max_price }, { max_price: input.max_price }, { sort_by: "price" },
    ];
    for (const step of steps) {
      for (const r of (await search(profile, { ...step, ...safe })).restaurants)
        for (const d of r.matching_dishes)
          if (alternatives.length < 3 && !alternatives.some((a) => baseName(a.name) === baseName(d.name))) alternatives.push({ ...d, restaurant: r.name });
      if (alternatives.length === 3) break;
    }
  }
  return { ...result, alternatives };
}

const toHit = (d: Dish, eta: number): DishHit => ({
  dish_id: d.id, name: d.name, price: d.price, veg_type: d.veg_type, jain_friendly: d.jain_friendly,
  spice_level: d.spice_level, allergens: d.allergens, rating: round(d.rating), eta_minutes: eta,
});
const round = (n: number) => Math.round(n * 10) / 10; // Postgres real -> tidy number

const summary = (r: Restaurant) => ({
  restaurant_id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, rating: round(r.rating),
  price_band: r.price_band, open_hours: r.open_hours, is_open: acceptsOrders(r), ...describeRestaurant(r),
});

export async function getMenu(profile: Profile, restaurantId: string, onlyOrderable = false) {
  const { restaurants, menus } = await catalog();
  const r = restaurants.get(restaurantId);
  if (!r) throw new AppError("NOT_FOUND", `There is no restaurant ${restaurantId}.`);
  const rules = rulesFor(profile);
  const travel = travelMinutes(r, profile);
  const deliverable = r.city === profile.city;
  const dishes = menus.get(r.id)!.map(({ dish }) => {
    const v = violation(dish, rules);
    const reason = v ? describeViolation(v) : !deliverable ? `is in ${r.city}, outside your delivery area` : !acceptsOrders(r) ? "restaurant is closed" : null;
    return { ...toHit(dish, dish.prep_minutes + travel), can_order: !reason, blocked_reason: reason };
  });
  return {
    restaurant: { ...summary(r), travel_minutes: deliverable ? travel : null },
    dishes: onlyOrderable ? dishes.filter((d) => d.can_order) : dishes,
  };
}

/** For resolving a restaurant the user named. Returns an exact hit, or the closest names in their city. */
export async function findRestaurant(name: string, city: string) {
  const { restaurants } = await catalog();
  const all = [...restaurants.values()];
  const key = tokenize(name).join(" ");
  const exact = all.find((r) => tokenize(r.name).join(" ") === key);
  if (exact) return { exact, similar: [] };
  const words = new Set(tokenize(name).filter((w) => !/^\d+$/.test(w)));
  const similar = all
    .filter((r) => r.city === city && acceptsOrders(r))
    .map((r) => ({ r, n: tokenize(r.name).filter((w) => words.has(w)).length }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n || b.r.rating - a.r.rating);
  const best = similar[0]?.n ?? 0;
  return { exact: undefined, similar: similar.filter((x) => x.n === best).slice(0, 3).map((x) => x.r) };
}

export { baseName };
