import type { Course } from "../types";

interface Tag { course: Course; light?: boolean; words?: string }

/** The dataset has 46 base dishes in 5 sizes each. This adds what the data lacks: course, lightness, search synonyms. */
const TAGS: Record<string, Tag> = {
  "Mysore Masala Dosa": { course: "main" },
  "Masala Dosa": { course: "main" },
  "Chettinad Chicken": { course: "main", words: "curry" },
  "Rava Upma": { course: "main", light: true, words: "breakfast" },
  "Idli Sambar": { course: "main", light: true, words: "breakfast" },
  "Medu Vada": { course: "snack", words: "breakfast" },
  "Lemon Rice": { course: "main", light: true },
  "Veg Manchurian": { course: "snack", words: "gravy starter" },
  "Kung Pao Chicken": { course: "main" },
  "Chilli Paneer": { course: "snack", words: "starter chili" },
  "Schezwan Fried Rice": { course: "main", words: "szechuan veg" },
  "Egg Fried Rice": { course: "main" },
  "Veg Hakka Noodles": { course: "main", words: "chowmein" },
  "Paneer Biryani": { course: "main", words: "veg" },
  "Egg Biryani": { course: "main" },
  "Veg Dum Biryani": { course: "main" },
  "Mutton Biryani": { course: "main", words: "lamb" },
  "Hyderabadi Chicken Biryani": { course: "main" },
  "Pav Bhaji": { course: "main" },
  "Vada Pav": { course: "snack" },
  "Pani Puri": { course: "snack", words: "golgappa chaat" },
  "Dabeli": { course: "snack" },
  "Bhel Puri": { course: "snack", light: true, words: "chaat" },
  "Chicken Kathi Roll": { course: "main", words: "wrap" },
  "Sprouts Chaat": { course: "snack", light: true, words: "salad" },
  "Paneer Tikka Salad": { course: "main", light: true },
  "Millet Khichdi": { course: "main", light: true },
  "Grilled Chicken Bowl": { course: "main", light: true },
  "Quinoa Salad": { course: "main", light: true },
  "Rasmalai": { course: "dessert" },
  "Fruit Custard": { course: "dessert", light: true },
  "Peanut Chikki": { course: "dessert" },
  "Gulab Jamun": { course: "dessert" },
  "Chocolate Brownie": { course: "dessert", words: "cake" },
  "Jeera Rice": { course: "side", light: true, words: "cumin" },
  "Chole Bhature": { course: "main", words: "chickpea" },
  "Dal Makhani": { course: "main", words: "lentil daal curry" },
  "Aloo Paratha": { course: "main", words: "potato bread breakfast" },
  "Rogan Josh": { course: "main", words: "mutton lamb curry" },
  "Butter Chicken": { course: "main", words: "curry murgh" },
  "Paneer Butter Masala": { course: "main", words: "curry" },
  "Kadai Paneer": { course: "main", words: "curry" },
  "Veg Thali (Coastal)": { course: "main", words: "meal" },
  "Fish Fry": { course: "main" },
  "Crab Masala": { course: "main", words: "curry" },
  "Prawn Curry": { course: "main", words: "shrimp" },
};

export const BASE_DISHES = Object.keys(TAGS);
export const baseName = (name: string) => name.replace(/ \((Combo|Large|Regular|Special)\)$/, "");
export const dishTag = (name: string): Tag => TAGS[baseName(name)] ?? { course: "main" };
