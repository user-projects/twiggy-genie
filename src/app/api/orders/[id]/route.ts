import { cancelOrder, trackOrder } from "@/lib/commerce/orders";
import { requireUser, route } from "@/lib/http";

type Ctx = { params: Promise<{ id: string }> };
export const GET = route<Ctx>(async (req, { params }) => Response.json(await trackOrder(await requireUser(req), (await params).id)));
/** DELETE cancels the order. The record stays, with status CANCELLED. */
export const DELETE = route<Ctx>(async (req, { params }) => Response.json(await cancelOrder(await requireUser(req), (await params).id)));
