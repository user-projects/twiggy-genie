"use client";
import type { CartView } from "@/lib/commerce/cart";
import type { OrderView } from "@/lib/commerce/orders";

const STEPS = [["PLACED", "Placed"], ["ACCEPTED", "Accepted"], ["PREPARING", "Cooking"], ["OUT_FOR_DELIVERY", "On the way"], ["DELIVERED", "Delivered"]] as const;

export const Mark = ({ type }: { type: string }) => <span className={`mark ${type}`} role="img" aria-label={type === "nonveg" ? "Non-veg" : type === "egg" ? "Contains egg" : "Veg"} />;

/** The cart, drawn as the pink carbon copy from a restaurant bill book. */
export function CartSlip({ cart, busy, canConfirm, onSay, onQuantity, onShare }: {
  cart: CartView; busy: boolean; canConfirm: boolean;
  onSay: (text: string) => void; onQuantity: (dishId: string, quantity: number) => void; onShare: () => void;
}) {
  if (!cart.items.length)
    return <section className="slip empty" aria-label="Your cart"><p className="slip-title">Your cart is empty</p><p>Tell Genie what you feel like, and it shows up here.</p></section>;
  return (
    <section className="slip" aria-label="Your cart" aria-live="polite">
      <p className="slip-title">{cart.restaurant?.name}</p>
      <ul className="lines">
        {cart.items.map((i) => (
          <li key={i.dish_id + i.added_by}>
            <Mark type={i.veg_type} />
            <span className="grow">{i.name}{i.added_by && <small> for {i.added_by}</small>}</span>
            {i.added_by ? <span className="qty">{i.quantity} ×</span> : (
              <span className="stepper">
                <button aria-label={`One less ${i.name}`} disabled={busy} onClick={() => onQuantity(i.dish_id, i.quantity - 1)}>−</button>
                <span>{i.quantity}</span>
                <button aria-label={`One more ${i.name}`} disabled={busy} onClick={() => onQuantity(i.dish_id, i.quantity + 1)}>+</button>
              </span>
            )}
            <span className="price">₹{i.line_total}</span>
          </li>
        ))}
      </ul>
      <p className="slip-foot"><span>About {cart.eta_minutes} minutes</span><strong>₹{cart.total}</strong></p>
      {cart.over_budget && <p className="slip-note">Over your usual budget of ₹{cart.budget}</p>}
      <div className="slip-actions">
        <button className="btn primary" disabled={busy} onClick={() => onSay(canConfirm ? "yes" : "checkout")}>{canConfirm ? "Yes, place the order" : "Review the order"}</button>
        <button className="btn quiet" disabled={busy} onClick={onShare}>Order with friends</button>
      </div>
    </section>
  );
}

export function OrderSlip({ order, busy, onCancel }: { order: OrderView; busy: boolean; onCancel: () => void }) {
  const at = STEPS.findIndex(([k]) => k === order.status);
  return (
    <section className="slip order" aria-label={`Order ${order.order_id}`}>
      <p className="slip-title">{order.restaurant.name}</p>
      <p>{order.items.map((i) => `${i.quantity} × ${i.name}`).join(", ")}</p>
      {order.status === "CANCELLED" ? <p className="stamp">Cancelled</p> : (
        <ol className="steps">
          {STEPS.map(([k, label], i) => <li key={k} className={i < at ? "past" : i === at ? "now" : ""} aria-current={i === at ? "step" : undefined}>{label}</li>)}
        </ol>
      )}
      <p className="slip-foot"><span>{order.order_id}</span><strong>₹{order.total}</strong></p>
      {order.can_cancel && <button className="btn quiet" disabled={busy} onClick={onCancel}>Cancel order</button>}
    </section>
  );
}
