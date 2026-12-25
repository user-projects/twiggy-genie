import { shareCart } from "@/lib/commerce/group";
import { requireUser, route } from "@/lib/http";

export const POST = route(async (req) => Response.json({ code: await shareCart(await requireUser(req)) }));
