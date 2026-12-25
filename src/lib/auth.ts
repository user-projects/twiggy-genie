import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { z } from "zod";
import { AppError } from "./commerce/errors";
import { CITIES, distanceKm, resolveCity } from "./commerce/geo";
import { normalizeAllergens } from "./commerce/guardrails";
import { query, tx } from "./db";
import { DIETS, type Diet, type Profile } from "./types";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const DAY = 86_400_000;
const LIFETIME = { session: 14 * DAY, mcp: 45 * DAY, eval: 45 * DAY } as const;

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${(await scrypt(password, salt, 64)).toString("hex")}`;
}

export async function verifyPassword(password: string, stored: string) {
  const [salt, hash] = stored.split(":").map((h) => Buffer.from(h, "hex"));
  return timingSafeEqual(await scrypt(password, salt, 64), hash);
}

export async function issueToken(userId: string, kind: keyof typeof LIFETIME) {
  const token = `twg_${randomBytes(32).toString("base64url")}`;
  await query("INSERT INTO tokens (token_hash, user_id, kind, expires_at) VALUES ($1,$2,$3,$4)",
    [sha256(token), userId, kind, new Date(Date.now() + LIFETIME[kind])]);
  return token;
}

export async function userForToken(token: string | undefined | null): Promise<string | null> {
  if (!token?.startsWith("twg_")) return null;
  const [row] = await query<{ user_id: string }>("SELECT user_id FROM tokens WHERE token_hash = $1 AND expires_at > now()", [sha256(token)]);
  return row?.user_id ?? null;
}

export const revokeToken = (token: string) => query("DELETE FROM tokens WHERE token_hash = $1", [sha256(token)]);

const DIET_ALIASES: Record<string, Diet> = { vegetarian: "veg", eggetarian: "eggetarian", egg: "eggetarian", "non-veg": "nonveg", "non veg": "nonveg", nonvegetarian: "nonveg", "non-vegetarian": "nonveg" };

export const profileSchema = z.object({
  diet: z.preprocess((d) => (typeof d === "string" ? DIET_ALIASES[d.trim().toLowerCase()] ?? d.trim().toLowerCase() : d), z.enum(DIETS)),
  allergens: z.array(z.string().max(40)).max(20).default([]),
  city: z.string().max(40),
  address: z.string().trim().max(200).optional(),
  budget: z.number().int().positive().max(100_000).nullish(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});
export type ProfileInput = z.input<typeof profileSchema>;

/** Turns user input into profile columns. A location outside the chosen city is ignored, not trusted. */
export function toProfile(input: ProfileInput) {
  const p = profileSchema.parse(input);
  const city = resolveCity(p.city);
  const centre = CITIES[city];
  const here = p.lat !== undefined && p.lng !== undefined ? { lat: p.lat, lng: p.lng } : null;
  const point = here && distanceKm(here, centre) < 40 ? here : centre;
  return [p.diet, normalizeAllergens(p.allergens), city, p.address || `City centre, ${city}`, point.lat, point.lng, p.budget ?? null];
}

async function createUser(email: string | null, passwordHash: string | null, name: string, profile: ProfileInput) {
  const cols = toProfile(profile); // validate before touching the database
  return tx(async (q) => {
    const [u] = (await q.query<{ id: string }>(
      "INSERT INTO users (email, password_hash, name) VALUES ($1,$2,$3) ON CONFLICT (email) DO NOTHING RETURNING id", [email, passwordHash, name])).rows;
    if (!u) throw new AppError("CONFLICT", "An account with this email already exists. Log in instead.");
    await q.query("INSERT INTO profiles (user_id, diet, allergens, city, address, lat, lng, default_budget) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [u.id, ...cols]);
    return u.id;
  });
}

const email = z.string().trim().toLowerCase().pipe(z.email("Enter a valid email address."));
export const signupSchema = z.object({
  email, password: z.string().min(8, "Use at least 8 characters.").max(200), name: z.string().trim().min(1).max(60), profile: profileSchema,
});
export const loginSchema = z.object({ email, password: z.string().max(200) });

export const signUp = async (i: z.output<typeof signupSchema>) =>
  createUser(i.email, await hashPassword(i.password), i.name, i.profile);

// Verified when the email is unknown, so response time does not reveal which emails exist.
const DUMMY = hashPassword(randomBytes(16).toString("hex"));

export async function logIn(i: z.output<typeof loginSchema>) {
  const [u] = await query<{ id: string; password_hash: string | null }>("SELECT id, password_hash FROM users WHERE email = $1", [i.email]);
  const ok = await verifyPassword(i.password, u?.password_hash ?? (await DUMMY));
  if (!u?.password_hash || !ok) throw new AppError("UNAUTHORIZED", "Email or password is incorrect.");
  return u.id;
}

/** "Try it now": a private throwaway account, so visitors never share a cart. */
export const createGuest = (profile: ProfileInput) => createUser(null, null, "Guest", profile);

/** Backs POST /api/eval/token: always a brand-new user, so test runs cannot affect each other. */
export async function createEvalUser(profile: ProfileInput) {
  return issueToken(await createUser(null, null, "Eval user", profile), "eval");
}

export async function updateProfile(userId: string, input: ProfileInput) {
  await query("UPDATE profiles SET diet=$2, allergens=$3, city=$4, address=$5, lat=$6, lng=$7, default_budget=$8, updated_at=now() WHERE user_id=$1",
    [userId, ...toProfile(input)]);
}

export async function getAccount(userId: string) {
  const [u] = await query<Profile & { name: string; email: string | null }>(
    "SELECT p.*, u.name, u.email FROM profiles p JOIN users u ON u.id = p.user_id WHERE p.user_id = $1", [userId]);
  if (!u) throw new AppError("UNAUTHORIZED", "Log in again.");
  return u;
}
