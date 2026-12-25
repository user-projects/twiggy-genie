import { z } from "zod";
import { loadProfile } from "@/lib/commerce/cart";
import { searchRestaurants } from "@/lib/commerce/catalog";
import { requireUser, route } from "@/lib/http";
import { COURSES, CUISINES } from "@/lib/types";

const number = z.coerce.number().nonnegative().optional();
const flag = z.enum(["true", "false"]).transform((v) => v === "true").optional();
const schema = z.object({
  query: z.string().max(100).optional(), cuisine: z.enum(CUISINES).optional(), course: z.enum(COURSES).optional(), veg_only: flag,
  max_price: number, min_rating: number, max_eta_minutes: number, min_spice: number, max_spice: number, include_closed: flag,
  sort_by: z.enum(["best", "price", "eta", "rating"]).optional(), limit: z.coerce.number().int().min(1).max(20).optional(),
});

export const GET = route(async (req) => {
  const profile = await loadProfile(await requireUser(req));
  return Response.json(await searchRestaurants(profile, schema.parse(Object.fromEntries(new URL(req.url).searchParams))));
});
