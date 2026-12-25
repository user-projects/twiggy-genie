import { z } from "zod";
import { groupAdd, groupView } from "@/lib/commerce/group";
import { clientIp, rateLimit, route } from "@/lib/http";

type Ctx = { params: Promise<{ code: string }> };
const schema = z.object({
  name: z.string().max(60), dish_id: z.string().max(20), quantity: z.number().int().min(1).max(10).default(1),
  allergens: z.array(z.string().max(40)).max(20).default([]),
});

export const GET = route<Ctx>(async (req, { params }) => {
  await rateLimit(`group:${clientIp(req)}`, 60, 60);
  return Response.json(await groupView((await params).code));
});
export const POST = route<Ctx>(async (req, { params }) => {
  await rateLimit(`group:${clientIp(req)}`, 60, 60);
  return Response.json(await groupAdd((await params).code, schema.parse(await req.json())));
});
