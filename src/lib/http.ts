import { cookies } from "next/headers";
import { ZodError } from "zod";
import { userForToken } from "./auth";
import { AppError } from "./commerce/errors";
import { query } from "./db";

export const SESSION_COOKIE = "twiggy_session";

type Handler<C> = (req: Request, ctx: C) => Promise<Response>;

/** Wraps a route: expected errors become JSON, unexpected ones are logged and hidden, cross-site writes are refused. */
export function route<C = unknown>(handler: Handler<C>): Handler<C> {
  return async (req, ctx) => {
    try {
      if (req.method !== "GET" && !req.headers.get("authorization")) assertSameOrigin(req);
      return await handler(req, ctx);
    } catch (e) {
      return errorResponse(e);
    }
  };
}

export function errorResponse(e: unknown) {
  if (e instanceof AppError) return Response.json(e, { status: e.status });
  if (e instanceof ZodError || e instanceof SyntaxError) {
    const message = e instanceof ZodError ? e.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ") : "Body must be valid JSON.";
    return Response.json({ error: { code: "INVALID_INPUT", message } }, { status: 400 });
  }
  console.error(e);
  return Response.json({ error: { code: "INTERNAL", message: "Something went wrong on our side. Try again." } }, { status: 500 });
}

/** CSRF guard for cookie-authenticated writes, on top of SameSite=Lax. */
function assertSameOrigin(req: Request) {
  const origin = req.headers.get("origin");
  if (origin && new URL(origin).host !== (req.headers.get("x-forwarded-host") ?? req.headers.get("host")))
    throw new AppError("FORBIDDEN", "Cross-site request refused.");
}

export const bearer = (req: Request) => req.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? null;

/** The user behind a request, from an Authorization header (API, evals) or the session cookie (browser). */
export async function requireUser(req: Request): Promise<string> {
  const id = await userForToken(bearer(req) ?? (await cookies()).get(SESSION_COOKIE)?.value);
  if (!id) throw new AppError("UNAUTHORIZED", "Log in to continue.");
  return id;
}

export async function setSession(token: string) {
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 14 * 86_400,
  });
}

export const clientIp = (req: Request) => req.headers.get("x-forwarded-for")?.split(",")[0].trim() || "local";

/** Fixed-window limiter in Postgres, so the count is shared by every serverless instance. */
export async function rateLimit(key: string, max: number, windowSeconds: number) {
  const start = new Date(Math.floor(Date.now() / (windowSeconds * 1000)) * windowSeconds * 1000);
  const [{ count }] = await query<{ count: number }>(
    `INSERT INTO rate_limits (key, window_start, count) VALUES ($1, $2, 1)
     ON CONFLICT (key, window_start) DO UPDATE SET count = rate_limits.count + 1 RETURNING count`, [key, start]);
  if (count > max) throw new AppError("RATE_LIMITED", "Too many requests. Wait a minute and try again.");
  if (Math.random() < 0.01) await query("DELETE FROM rate_limits WHERE window_start < now() - interval '1 day'");
}
