"use client";
import { useCallback, useEffect, useState } from "react";
import type { CartView } from "@/lib/commerce/cart";
import type { OrderView } from "@/lib/commerce/orders";
import { api } from "./api";
import { Auth } from "./Auth";
import { Chat } from "./Chat";
import type { ProfileValues } from "./ProfileFields";

export interface Me {
  name: string; email: string | null; profile: ProfileValues; cart: CartView; orders: OrderView[];
  history: { role: "user" | "assistant"; content: string }[]; awaiting_yes: boolean; suggestions: string[];
}

export function App() {
  const [me, setMe] = useState<Me | null | "loading" | "failed">("loading");
  const load = useCallback(async () => {
    try { setMe(await api<Me>("/api/me")); }
    catch (e) { setMe((e as { status?: number }).status === 401 ? null : "failed"); }
  }, []);
  useEffect(() => void load(), [load]);

  if (me === "loading") return <p className="page-note" role="status">Opening the kitchen…</p>;
  if (me === "failed") return <div className="page-note"><p>Twiggy didn&apos;t answer.</p><button className="btn" onClick={load}>Try again</button></div>;
  if (!me) return <Auth onDone={load} />;
  return <Chat me={me} reload={load} />;
}
