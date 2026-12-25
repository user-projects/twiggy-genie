import { issueToken, signUp, signupSchema } from "@/lib/auth";
import { clientIp, rateLimit, route, setSession } from "@/lib/http";

export const POST = route(async (req) => {
  await rateLimit(`signup:${clientIp(req)}`, 10, 600);
  const userId = await signUp(signupSchema.parse(await req.json()));
  await setSession(await issueToken(userId, "session"));
  return Response.json({ ok: true }, { status: 201 });
});
