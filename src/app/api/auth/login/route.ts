import { issueToken, logIn, loginSchema } from "@/lib/auth";
import { clientIp, rateLimit, route, setSession } from "@/lib/http";

export const POST = route(async (req) => {
  const input = loginSchema.parse(await req.json());
  await rateLimit(`login-ip:${clientIp(req)}`, 30, 600);
  await rateLimit(`login:${input.email}`, 10, 600);
  await setSession(await issueToken(await logIn(input), "session"));
  return Response.json({ ok: true });
});
