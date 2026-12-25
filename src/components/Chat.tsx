"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { GenieEvent } from "@/lib/agent/events";
import type { Option } from "@/lib/agent/state";
import type { CartView } from "@/lib/commerce/cart";
import type { OrderView } from "@/lib/commerce/orders";
import { api } from "./api";
import type { Me } from "./App";
import { ConnectDialog, ProfileDialog, ShareDialog } from "./Dialogs";
import { CartSlip, OrderSlip } from "./Slip";
import { useVoice } from "./useVoice";

type ToolEvent = Extract<GenieEvent, { type: "tool" }>;
interface Msg { id: number; role: "user" | "genie" | "update"; text: string; tools: ToolEvent[]; options?: Option[]; ms?: number }

const TOOL_NAMES: Record<string, string> = {
  search_restaurants: "Searched", get_menu: "Read a menu", add_to_cart: "Changed the cart", view_cart: "Checked the cart",
  preview_order: "Previewed the order", place_order: "Placed the order", track_order: "Tracked the order", cancel_order: "Cancelled the order",
};
const STATUS_NEWS: Record<string, (o: OrderView) => string> = {
  ACCEPTED: (o) => `${o.restaurant.name} accepted your order.`,
  PREPARING: (o) => `${o.restaurant.name} is cooking your food now.`,
  OUT_FOR_DELIVERY: () => "Your food is on the way.",
  DELIVERED: () => "Delivered. Enjoy your meal!",
};
const active = (o?: OrderView | null) => !!o && o.status !== "DELIVERED" && o.status !== "CANCELLED";

let nextId = 1;

export function Chat({ me, reload }: { me: Me; reload: () => Promise<void> }) {
  const [messages, setMessages] = useState<Msg[]>(() => me.history.map((h) => ({ id: nextId++, role: h.role === "user" ? "user" : "genie", text: h.content, tools: [] })));
  const [cart, setCart] = useState<CartView>(me.cart);
  const [order, setOrder] = useState<OrderView | null>(() => me.orders.find(active) ?? null);
  const [canConfirm, setCanConfirm] = useState(me.awaiting_yes);
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState("");
  const [dialog, setDialog] = useState<"profile" | "connect" | "share" | null>(null);
  const [slipOpen, setSlipOpen] = useState(false);
  const [shared, setShared] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const voice = useVoice((heard) => void send(heard));

  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [messages]);

  // Live tracking: the server pushes each status change, and it appears in the chat.
  const orderId = active(order) ? order!.order_id : null;
  useEffect(() => {
    if (!orderId) return;
    let last = order!.status;
    const source = new EventSource(`/api/orders/${orderId}/stream`);
    source.onmessage = (e) => {
      const o: OrderView = JSON.parse(e.data);
      setOrder(o);
      if (o.status !== last && STATUS_NEWS[o.status]) setMessages((m) => [...m, { id: nextId++, role: "update", text: STATUS_NEWS[o.status](o), tools: [] }]);
      last = o.status;
      if (!active(o)) source.close();
    };
    return () => source.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId]);

  // While the cart is shared, friends change it from elsewhere.
  useEffect(() => {
    if (!shared) return;
    const timer = setInterval(() => void api<CartView>("/api/cart").then(setCart, () => {}), 4000);
    return () => clearInterval(timer);
  }, [shared]);

  async function send(message: string) {
    message = message.trim();
    if (!message || busy) return;
    setBusy(true); setText(""); setCanConfirm(false);
    const id = nextId++;
    setMessages((m) => [...m, { id: nextId++, role: "user", text: message, tools: [] }, { id, role: "genie", text: "", tools: [] }]);
    const patch = (fn: (m: Msg) => Msg) => setMessages((all) => all.map((m) => (m.id === id ? fn(m) : m)));
    let reply = "";
    let finished = false;
    try {
      const res = await fetch("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message }) });
      if (!res.ok || !res.body) {
        if (res.status === 401) return void reload();
        throw new Error((await res.json().catch(() => null))?.error?.message ?? "Genie didn't answer. Send that again.");
      }
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += value;
        const parts = buffer.split("\n\n");
        buffer = parts.pop()!;
        for (const part of parts) {
          if (!part.startsWith("data:")) continue;
          const e: GenieEvent = JSON.parse(part.slice(5));
          if (e.type === "text") { reply += e.delta; const now = reply; patch((m) => ({ ...m, text: now })); }
          if (e.type === "tool") patch((m) => ({ ...m, tools: [...m.tools.filter((t) => t.id !== e.id), e] }));
          if (e.type === "options") patch((m) => ({ ...m, options: e.options }));
          if (e.type === "cart") setCart(e.cart);
          if (e.type === "preview") setCanConfirm(true);
          if (e.type === "order") setOrder(e.order);
          if (e.type === "error") throw new Error(e.message);
          if (e.type === "done") { finished = true; patch((m) => ({ ...m, ms: e.ms })); }
        }
      }
      if (!finished) throw new Error("The connection dropped before Genie finished. Send that again.");
      voice.speak(reply);
    } catch (e) {
      patch((m) => ({ ...m, text: (e as Error).message }));
    } finally {
      setBusy(false);
      api<CartView>("/api/cart").then(setCart, () => {});
    }
  }

  async function changeQuantity(dish_id: string, quantity: number) {
    setBusy(true); setCanConfirm(false); // the old preview no longer matches, on the server either
    try { setCart(await api<CartView>("/api/cart", { method: "POST", body: { dish_id, quantity, mode: "set" } })); }
    catch (e) { setMessages((m) => [...m, { id: nextId++, role: "update", text: (e as Error).message, tools: [] }]); }
    finally { setBusy(false); }
  }

  const submit = (e: FormEvent) => { e.preventDefault(); voice.typed(); void send(text); };
  const lastId = messages.at(-1)?.id;

  return (
    <div className="shell">
      <main className="chat">
        <header className="top">
          <p className="brand">Twiggy Genie</p>
          <nav>
            <button className="btn quiet" onClick={() => setDialog("profile")}>Profile</button>
            <button className="btn quiet" onClick={() => setDialog("connect")}>Connect an assistant</button>
            <button className="btn quiet" onClick={() => api("/api/auth/logout", { method: "POST" }).then(reload)}>Log out</button>
          </nav>
        </header>

        <div className="scroll">
          {messages.length === 0 && (
            <div className="welcome">
              <h1>What do you feel like eating{me.name && me.name !== "Guest" ? `, ${me.name.split(" ")[0]}` : ""}?</h1>
              <p>Name a dish, a mood or a budget. English or Hinglish, typed or spoken.</p>
              <div className="starters">{me.suggestions.map((s) => <button key={s} className="btn" onClick={() => send(s)}>{s}</button>)}</div>
            </div>
          )}
          <div className="log" role="log" aria-live="polite">
            {messages.map((m) => (
              <article key={m.id} className={`msg ${m.role}`}>
                {m.tools.length > 0 && (
                  <details className="trace" open={busy && m.id === lastId}>
                    <summary>{busy && m.id === lastId ? "Working on it" : `${m.tools.length} ${m.tools.length === 1 ? "step" : "steps"}${m.ms ? ` in ${m.ms < 1000 ? `${m.ms} ms` : `${(m.ms / 1000).toFixed(1)} s`}` : ""}`}</summary>
                    <ol>{m.tools.map((t) => (
                      <li key={t.id} className={t.status}><strong>{TOOL_NAMES[t.name] ?? t.name}</strong> <span>{t.summary ?? "…"}</span>
                        <code>{t.name}({Object.entries(t.args).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(", ")})</code></li>
                    ))}</ol>
                  </details>
                )}
                {m.text ? m.text.split("\n").map((l, i) => <p key={i}>{l}</p>) : <p className="dots" aria-label="Genie is thinking"><i /><i /><i /></p>}
                {m.options && m.id === lastId && !busy && (
                  <div className="starters">{m.options.map((o, i) => <button key={o.dish_id} className="btn" onClick={() => send(String(i + 1))}>{o.name}, ₹{o.price}</button>)}</div>
                )}
                {canConfirm && m.id === lastId && !busy && m.role === "genie" && (
                  <div className="starters"><button className="btn primary" onClick={() => send("yes")}>Yes, place it</button><button className="btn" onClick={() => send("no")}>Not yet</button></div>
                )}
              </article>
            ))}
            <div ref={end} />
          </div>
        </div>

        <form className="composer" onSubmit={submit}>
          <label className="sr" htmlFor="say">Message Genie</label>
          <input id="say" value={text} onChange={(e) => setText(e.target.value)} maxLength={500} autoComplete="off" placeholder={voice.listening ? "Listening…" : "Something spicy under ₹300, no peanuts"} />
          {voice.supported && <button type="button" className={`btn ${voice.listening ? "live" : ""}`} aria-pressed={voice.listening} onClick={voice.toggle}>{voice.listening ? "Stop" : "Speak"}</button>}
          <button className="btn primary" disabled={busy || !text.trim()}>Send</button>
        </form>
      </main>

      <button className="slip-tab" aria-expanded={slipOpen} onClick={() => setSlipOpen(!slipOpen)}>
        {slipOpen ? "Hide cart" : cart.item_count ? `Cart: ${cart.item_count} ${cart.item_count === 1 ? "item" : "items"}, ₹${cart.total}` : active(order) ? "Track your order" : "Cart is empty"}
      </button>
      <aside className={`side ${slipOpen ? "open" : ""}`}>
        <CartSlip cart={cart} busy={busy} canConfirm={canConfirm} onSay={(s) => { setSlipOpen(false); void send(s); }} onQuantity={changeQuantity} onShare={() => { setShared(true); setDialog("share"); }} />
        {order && <OrderSlip order={order} busy={busy} onCancel={() => void send("cancel my order")} />}
      </aside>

      {dialog === "profile" && <ProfileDialog profile={me.profile} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); setCanConfirm(false); void reload(); }} />}
      {dialog === "connect" && <ConnectDialog onClose={() => setDialog(null)} />}
      {dialog === "share" && <ShareDialog onClose={() => setDialog(null)} />}
    </div>
  );
}
