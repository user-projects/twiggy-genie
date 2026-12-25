import { createEvalUser, profileSchema } from "@/lib/auth";
import { clientIp, rateLimit, route } from "@/lib/http";

/** Required by the brief: creates a fresh user with this profile and returns an MCP bearer token for it. */
export const POST = route(async (req) => {
  await rateLimit(`eval:${clientIp(req)}`, 200, 60);
  const body = await req.json();
  const profile = profileSchema.parse({ diet: "nonveg", city: "Bengaluru", ...body, allergens: body?.allergens ?? [] });
  return Response.json({ token: await createEvalUser(profile) });
});
