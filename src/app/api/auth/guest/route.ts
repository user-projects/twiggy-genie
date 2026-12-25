import { createGuest, issueToken, profileSchema } from "@/lib/auth";
import { clientIp, rateLimit, route, setSession } from "@/lib/http";

export const POST = route(async (req) => {
  await rateLimit(`guest:${clientIp(req)}`, 20, 600);
  await setSession(await issueToken(await createGuest(profileSchema.parse(await req.json())), "session"));
  return Response.json({ ok: true }, { status: 201 });
});
