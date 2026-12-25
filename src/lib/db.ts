import { readFile } from "node:fs/promises";
import path from "node:path";

export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
interface Database extends Queryable {
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  exec(sql: string): Promise<void>;
}

/** Create tables if missing and upsert the catalogue. Idempotent. */
export async function migrateAndSeed(db: Database) {
  const read = (p: string) => readFile(path.join(/*turbopackIgnore: true*/ process.cwd(), p), "utf8");
  await db.exec(await read("db/schema.sql"));
  await db.query(
    `INSERT INTO restaurants SELECT * FROM jsonb_to_recordset($1::jsonb) AS r(
       id text, name text, city text, cuisine text, description text, lat double precision, lng double precision,
       rating real, open_hours text, is_open boolean, price_band smallint)
     ON CONFLICT (id) DO UPDATE SET name=excluded.name, description=excluded.description, rating=excluded.rating,
       open_hours=excluded.open_hours, is_open=excluded.is_open, price_band=excluded.price_band`,
    [await read("data/restaurants.json")],
  );
  await db.query(
    `INSERT INTO dishes SELECT id, restaurant_id, name, veg_type, jain_friendly, spice_level,
       ARRAY(SELECT jsonb_array_elements_text(allergens)), price, prep_minutes, rating
     FROM jsonb_to_recordset($1::jsonb) AS d(
       id text, restaurant_id text, name text, veg_type text, jain_friendly boolean, spice_level smallint,
       allergens jsonb, price integer, prep_minutes integer, rating real)
     ON CONFLICT (id) DO UPDATE SET name=excluded.name, veg_type=excluded.veg_type, jain_friendly=excluded.jain_friendly,
       spice_level=excluded.spice_level, allergens=excluded.allergens, price=excluded.price,
       prep_minutes=excluded.prep_minutes, rating=excluded.rating`,
    [await read("data/dishes.json")],
  );
}

async function openPostgres(url: string): Promise<Database> {
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString: url, max: 5, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 10_000 });
  pool.on("error", (e) => console.error("idle pg client error", e.message));
  return {
    query: (sql, params) => pool.query(sql, params) as never,
    exec: async (sql) => void (await pool.query(sql)),
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const out = await fn(client as unknown as Queryable);
        await client.query("COMMIT");
        return out;
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
  };
}

/** Embedded Postgres for local development and tests, so nobody needs a database to try the project. */
async function openEmbedded(): Promise<Database> {
  const { PGlite } = await import("@electric-sql/pglite");
  const lite = await PGlite.create(process.env.PGLITE_DIR || "./.pglite");
  const db: Database = {
    query: (sql, params) => lite.query(sql, params) as never,
    exec: async (sql) => void (await lite.exec(sql)),
    tx: (fn) => lite.transaction((t) => fn(t as unknown as Queryable)) as never,
  };
  await migrateAndSeed(db);
  return db;
}

// Kept on globalThis so Next's hot reload does not open a new pool per edit.
const store = globalThis as unknown as { __twiggyDb?: Promise<Database> };

export function getDb(): Promise<Database> {
  if (!store.__twiggyDb) {
    const url = process.env.DATABASE_URL;
    if (!url && process.env.VERCEL) throw new Error("DATABASE_URL is required on Vercel");
    store.__twiggyDb = (url ? openPostgres(url) : openEmbedded()).catch((e) => {
      store.__twiggyDb = undefined;
      throw e;
    });
  }
  return store.__twiggyDb;
}

export async function query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await (await getDb()).query<T>(sql, params)).rows;
}

export async function tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T> {
  return (await getDb()).tx(fn);
}
