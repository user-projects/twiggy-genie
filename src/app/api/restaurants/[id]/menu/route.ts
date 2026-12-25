import { loadProfile } from "@/lib/commerce/cart";
import { getMenu } from "@/lib/commerce/catalog";
import { requireUser, route } from "@/lib/http";

export const GET = route<{ params: Promise<{ id: string }> }>(async (req, { params }) =>
  Response.json(await getMenu(await loadProfile(await requireUser(req)), (await params).id)));
