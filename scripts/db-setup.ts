import { signUp } from "../src/lib/auth";
import { AppError } from "../src/lib/commerce/errors";
import { getDb, migrateAndSeed } from "../src/lib/db";

if (!process.env.DATABASE_URL) {
  if (process.env.VERCEL) {
    console.error("DATABASE_URL is not set. Add it in Vercel > Settings > Environment Variables.");
    process.exit(1);
  }
  console.log("No DATABASE_URL: using the embedded database in ./.pglite");
}
const db = await getDb();
await migrateAndSeed(db);

// Public demo logins, listed in the README. They hold nothing private.
const demos = [
  { email: "veg@twiggy.demo", name: "Veda", profile: { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 } },
  { email: "jain@twiggy.demo", name: "Jinal", profile: { diet: "jain", allergens: ["gluten"], city: "Mumbai", budget: 400 } },
  { email: "nonveg@twiggy.demo", name: "Nadeem", profile: { diet: "nonveg", allergens: ["shellfish"], city: "Hyderabad", budget: 800 } },
] as const;
for (const demo of demos)
  await signUp({ ...demo, password: "genie-demo-2026", profile: { ...demo.profile, allergens: [...demo.profile.allergens] } })
    .catch((e) => { if (!(e instanceof AppError && e.code === "CONFLICT")) throw e; });

const [{ r, d }] = (await db.query<{ r: string; d: string }>(
  "SELECT (SELECT count(*) FROM restaurants) AS r, (SELECT count(*) FROM dishes) AS d",
)).rows;
console.log(`Database ready: ${r} restaurants, ${d} dishes`);
process.exit(0);
