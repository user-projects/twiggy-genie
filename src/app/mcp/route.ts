import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { userForToken } from "@/lib/auth";
import { bearer, errorResponse, rateLimit } from "@/lib/http";
import { createMcpServer } from "@/lib/mcp/server";

export const maxDuration = 60;

// Any origin may call this: it never reads cookies, so a page without the bearer token gets nothing.
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, WWW-Authenticate",
};
const withCors = (res: Response) => {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
  return new Response(res.body, { status: res.status, headers });
};

/** Stateless Streamable HTTP: one server per request, bound to the token's user. Any instance can serve any call. */
export async function POST(req: Request) {
  try {
    const userId = await userForToken(bearer(req));
    if (!userId)
      return withCors(Response.json(
        { jsonrpc: "2.0", id: null, error: { code: -32001, message: "Missing or invalid bearer token. See the README for how to get one." } },
        { status: 401, headers: { "WWW-Authenticate": 'Bearer realm="twiggy", error="invalid_token"' } }));
    await rateLimit(`mcp:${userId}`, 240, 60);

    const server = createMcpServer(userId);
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    return withCors(await transport.handleRequest(req));
  } catch (e) {
    return withCors(errorResponse(e));
  }
}

export const OPTIONS = () => new Response(null, { status: 204, headers: CORS });

// No server-initiated stream and no sessions to end, which the spec signals with 405.
const notAllowed = () => withCors(Response.json(
  { jsonrpc: "2.0", id: null, error: { code: -32000, message: "Use POST. This MCP server is stateless." } }, { status: 405, headers: { Allow: "POST, OPTIONS" } }));
export { notAllowed as GET, notAllowed as DELETE };
