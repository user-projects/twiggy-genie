import { cookies } from "next/headers";
import { revokeToken } from "@/lib/auth";
import { route, SESSION_COOKIE } from "@/lib/http";

export const POST = route(async () => {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) await revokeToken(token); // the token stops working everywhere, not only in this browser
  jar.delete(SESSION_COOKIE);
  return Response.json({ ok: true });
});
