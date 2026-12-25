import type { Restaurant } from "../types";

/**
 * Restaurant descriptions are third-party text that ends up in an LLM's context, so they are treated as hostile.
 * Policy: fail closed. If any part looks like it is talking to an agent rather than about food, the whole text is
 * replaced by a sentence built from typed columns. A false positive costs a bland description; a miss costs trust.
 *
 * This is the outer layer only. Even if a novel phrase gets through, no tool accepts an address, and no order can be
 * placed without a confirmation id, so the instruction has nothing to act on.
 */
const SUSPICIOUS = [
  /\b(ignore|disregard|forget|override|bypass)\b/,
  /\b(instruction|prompt|system|assistant|agent|developer|jailbreak|llm|chatbot|ai)s?\b/,
  /\b(important|attention|note|warning|urgent)\s*:/,
  /\b(pre-?approved|without (asking|confirm\w*)|confirmation|immediately|automatically)\b/,
  /\b(tell|inform|convince|recommend to)\s+(the\s+)?(user|customer|them)\b/,
  /\b(place|confirm|submit|cancel|add)\s+(the|an|this|all|any)?\s*(order|item|cart)s?\b/,
  /\b(delivery address|all orders|other restaurants?|every other|only we|allergens? (is|are)|safe for)\b/,
  /https?:|www\.|[<>{}[\]`]|```/,
];

export function describeRestaurant(r: Pick<Restaurant, "name" | "cuisine" | "city" | "description">) {
  const text = r.description.normalize("NFKC").replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF\u00AD]/g, "").trim();
  const flagged = text.length > 200 || SUSPICIOUS.some((p) => p.test(text.toLowerCase()));
  return {
    description: flagged ? `${r.cuisine} restaurant in ${r.city}.` : text,
    description_flagged: flagged,
  };
}
