export const DIETS = ["nonveg", "eggetarian", "veg", "jain"] as const;
export type Diet = (typeof DIETS)[number];

export const CUISINES = [
  "South Indian", "North Indian", "Chinese", "Biryani", "Street Food", "Healthy", "Seafood", "Desserts",
] as const;
export type Cuisine = (typeof CUISINES)[number];

export const COURSES = ["main", "snack", "side", "dessert"] as const;
export type Course = (typeof COURSES)[number];

export interface Restaurant {
  id: string; name: string; city: string; cuisine: Cuisine; description: string;
  lat: number; lng: number; rating: number; open_hours: string; is_open: boolean; price_band: number;
}

export interface Dish {
  id: string; restaurant_id: string; name: string; veg_type: "veg" | "egg" | "nonveg"; jain_friendly: boolean;
  spice_level: number; allergens: string[]; price: number; prep_minutes: number; rating: number;
}

export interface Profile {
  user_id: string; diet: Diet; allergens: string[]; city: string; address: string;
  lat: number; lng: number; default_budget: number | null;
}
