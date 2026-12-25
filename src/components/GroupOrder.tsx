"use client";
import { useEffect, useState } from "react";
import { api } from "./api";
import { Mark } from "./Slip";

interface View {
  host: string; restaurant: string | null; items: { name: string; quantity: number; added_by: string | null }[];
  menu: { dish_id: string; name: string; price: number; veg_type: string; spice_level: number; allergens: string[] }[];
}

export function GroupOrder({ code }: { code: string }) {
  const [view, setView] = useState<View | null>(null);
  const [name, setName] = useState("");
  const [avoid, setAvoid] = useState("");
  const [note, setNote] = useState("");
  const [gone, setGone] = useState("");

  useEffect(() => {
    const load = () => api<View>(`/api/group/${code}`).then(setView, (e) => e.status === 404 && setGone(e.message));
    void load();
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, [code]);

  async function add(dish: View["menu"][number]) {
    if (!name.trim()) return setNote("Enter your name first, so your friend knows whose dish it is.");
    try {
      setView(await api<View>(`/api/group/${code}`, { method: "POST", body: { name, dish_id: dish.dish_id, quantity: 1, allergens: avoid.split(",").map((a) => a.trim()).filter(Boolean) } }));
      setNote(`Added ${dish.name}.`);
    } catch (e) { setNote((e as Error).message); }
  }

  if (gone) return <p className="page-note">{gone}</p>;
  if (!view) return <p className="page-note" role="status">Opening the group order…</p>;
  if (!view.restaurant) return <p className="page-note">{view.host} hasn&apos;t picked a restaurant yet. This page updates by itself.</p>;
  return (
    <main className="group">
      <h1>{view.host} is ordering from {view.restaurant}</h1>
      <p>Add what you want. {view.host} places the order.</p>
      <div className="row">
        <label>Your name<input value={name} maxLength={24} onChange={(e) => setName(e.target.value)} autoComplete="given-name" /></label>
        <label>Allergies, separated by commas<input value={avoid} onChange={(e) => setAvoid(e.target.value)} placeholder="peanut, dairy" /></label>
      </div>
      <p className="hint" role="status">{note || "This menu already leaves out dishes your friend can't have in their order."}</p>
      <ul className="menu">
        {view.menu.map((d) => (
          <li key={d.dish_id}><Mark type={d.veg_type} /><span className="grow">{d.name}<small>Spice {d.spice_level} of 5{d.allergens.length ? `, contains ${d.allergens.join(", ").replaceAll("_", " ")}` : ""}</small></span>
            <span>₹{d.price}</span><button className="btn" onClick={() => add(d)}>Add</button></li>
        ))}
      </ul>
      <section className="slip"><p className="slip-title">In the cart</p>
        <ul className="lines">{view.items.map((i, n) => <li key={n}><span className="grow">{i.quantity} × {i.name}</span><small>{i.added_by ?? view.host}</small></li>)}</ul>
      </section>
    </main>
  );
}
