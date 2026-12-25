import { istMinutes } from "./commerce/hours";
import type { Diet } from "./types";

/** Starter prompts that suit the time of day in India and never contradict the user's diet. */
export function suggestions(diet: Diet, now = new Date()): string[] {
  const h = istMinutes(now) / 60;
  const meat = diet === "nonveg";
  if (h >= 5 && h < 11) return ["A light South Indian breakfast under ₹300", "Idli sambar, as fast as possible", "Kuch halka nashta chahiye"];
  if (h >= 11 && h < 16) return [meat ? "Chicken biryani for two" : "North Indian lunch under ₹350", "Something healthy within 30 minutes", "Kuch teekha mangwao 300 ke andar"];
  if (h >= 16 && h < 19) return ["Street food under ₹250", "A snack that arrives in 30 minutes", "Something sweet under ₹200"];
  if (h >= 19 && h < 23) return [meat ? "Butter chicken for dinner" : "A light dinner under ₹350", "Something spicy that arrives in 35 minutes", diet === "jain" ? "Jain khana under ₹300" : "Biryani for two under ₹900"];
  return ["A dessert under ₹200", "Something light and mild", "Kuch meetha chahiye"];
}
