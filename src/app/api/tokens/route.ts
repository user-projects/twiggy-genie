import { issueToken } from "@/lib/auth";
import { rateLimit, requireUser, route } from "@/lib/http";

/** An MCP token for the signed-in user, to paste into Claude Desktop, Cursor or MCP Inspector. Shown once. */
export const POST = route(async (req) => {
  const userId = await requireUser(req);
  await rateLimit(`tokens:${userId}`, 10, 3600);
  return Response.json({ token: await issueToken(userId, "mcp") }, { status: 201 });
});
