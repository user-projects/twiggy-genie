import type { Diet, Dish } from "../types";
import { tokenize } from "./text";

/** The allergens the dataset tracks. */
export const TRACKED_ALLERGENS = ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"] as const;

const ALIASES: Record<string, string[]> = {
  dairy: ["dairy", "milk", "lactose", "cheese", "butter", "ghee", "curd", "cream", "doodh"],
  gluten: ["gluten", "wheat", "maida", "atta", "celiac", "coeliac"],
  soy: ["soy", "soya", "soybean", "tofu"],
  peanut: ["peanut", "groundnut", "moongphali", "mungfali"],
  tree_nut: ["tree nut", "treenut", "cashew", "almond", "walnut", "pistachio", "kaju", "badam", "pista"],
  egg: ["egg", "anda"],
  shellfish: ["shellfish", "prawn", "shrimp", "crab", "lobster", "crustacean", "jhinga"],
};

/** Second line of defence against a mislabelled dish: the name itself gives the allergen away. */
const NAME_HINTS: Record<string, string[]> = {
  dairy: ["paneer", "butter", "makhani", "rasmalai", "custard", "cheese"],
  gluten: ["paratha", "noodle", "pav", "bhature", "naan", "roti"],
  soy: ["manchurian", "schezwan", "hakka", "kung"],
  peanut: ["peanut"],
  tree_nut: ["cashew", "almond", "kaju", "badam"],
  egg: ["egg", "omelette"],
  shellfish: ["prawn", "crab", "shrimp", "lobster"],
};

/** "Peanuts" -> peanut, "nuts" -> peanut + tree_nut, "sesame" -> sesame (kept, matched on dish names, and flagged). */
export function normalizeAllergens(input: string[]): string[] {
  const out = new Set<string>();
  for (const raw of input) {
    const a = raw.normalize("NFKC").toLowerCase().replace(/[_-]+/g, " ").trim();
    if (!a || a === "none") continue;
    if (/^(all )?nuts?$/.test(a)) { out.add("peanut"); out.add("tree_nut"); continue; }
    if (/^sea ?food$/.test(a)) { out.add("shellfish"); out.add("fish"); continue; }
    const singular = a.replace(/s$/, "");
    const hit = Object.entries(ALIASES).find(([key, words]) =>
      key.replace("_", " ") === singular || words.some((w) => w === a || w === singular));
    out.add(hit ? hit[0] : singular.replace(/[^\p{L}\p{N} ]/gu, "").slice(0, 30).trim());
  }
  out.delete("");
  return [...out].sort();
}

export const untrackedAllergens = (allergens: string[]) =>
  allergens.filter((a) => !(TRACKED_ALLERGENS as readonly string[]).includes(a));

export function allergensIn(dish: Pick<Dish, "name" | "allergens" | "veg_type">, avoid: string[]): string[] {
  const words = tokenize(dish.name);
  return avoid.filter((a) =>
    dish.allergens.includes(a) ||
    (a === "egg" && dish.veg_type === "egg") ||
    (NAME_HINTS[a] ?? [a]).some((h) => words.includes(h)));
}

export function dietAllows(dish: Pick<Dish, "veg_type" | "jain_friendly">, diet: Diet): boolean {
  switch (diet) {
    case "nonveg": return true;
    case "eggetarian": return dish.veg_type !== "nonveg";
    case "veg": return dish.veg_type === "veg";
    case "jain": return dish.veg_type === "veg" && dish.jain_friendly;
  }
}

/** What one person can eat: their profile plus anything stricter they said in chat. Nothing can loosen it. */
export interface Rules { diets: Diet[]; allergens: string[] }

export const rulesFor = (
  profile: { diet: Diet; allergens: string[] },
  extra: { allergens?: string[]; diet?: Diet | null } = {},
): Rules => ({
  diets: extra.diet ? [profile.diet, extra.diet] : [profile.diet],
  allergens: [...new Set([...profile.allergens, ...normalizeAllergens(extra.allergens ?? [])])],
});

export type Violation = { kind: "allergen"; allergens: string[] } | { kind: "diet"; diet: Diet };

/** The only function that decides whether a dish is safe. Search, cart, preview and order placement all call it. */
export function violation(dish: Pick<Dish, "name" | "allergens" | "veg_type" | "jain_friendly">, rules: Rules): Violation | null {
  const hits = allergensIn(dish, rules.allergens);
  if (hits.length) return { kind: "allergen", allergens: hits };
  const diet = rules.diets.find((d) => !dietAllows(dish, d));
  return diet ? { kind: "diet", diet } : null;
}

export const describeViolation = (v: Violation) =>
  v.kind === "allergen"
    ? `contains ${v.allergens.map((a) => a.replace("_", " ")).join(" and ")}, which is on your allergy list`
    : `is not ${v.diet === "eggetarian" ? "eggetarian" : v.diet}`;
