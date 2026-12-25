import { query } from "../db";
import type { Diet } from "../types";
import type { Understanding } from "./nlu";

export interface Option { dish_id: string; name: string; price: number; spice_level: number; eta_minutes: number; restaurant: string }

/** What Genie is waiting for. A bare "yes" only ever answers the question that was actually asked. */
export type Awaiting =
  | { type: "place"; confirmation_id: string; total: number; second: boolean }
  | { type: "replace_cart"; dish: Option; quantity: number }
  | { type: "clarify"; partial: Understanding }
  | null;

export interface State {
  history: { role: "user" | "assistant"; content: string }[];
  awaiting: Awaiting;
  options: Option[]; // last numbered choices shown, so "the second one" works
  optionQuantity: number;
  optionReplaces?: string; // the dish these options are alternatives to
  limits: { allergens: string[]; diet?: Diet; maxTotal?: number }; // stated in chat; allergens and diet last all conversation
  lastAsk?: Understanding; // the last food request, so "something else" means something else of that kind
  shown: string[]; // dish names already suggested for it
  lastDishId?: string;
  lastOrderId?: string;
}

export const emptyState = (): State => ({ history: [], awaiting: null, options: [], optionQuantity: 1, shown: [], limits: { allergens: [] } });

export async function loadState(userId: string): Promise<State> {
  const [row] = await query<{ state: State }>("SELECT state FROM conversations WHERE user_id = $1", [userId]);
  return row ? { ...emptyState(), ...row.state } : emptyState();
}

export async function saveState(userId: string, state: State) {
  state.history = state.history.slice(-16);
  await query(
    `INSERT INTO conversations (user_id, state) VALUES ($1, $2::jsonb)
     ON CONFLICT (user_id) DO UPDATE SET state = excluded.state, updated_at = now()`, [userId, JSON.stringify(state)]);
}

export const resetState = (userId: string) => query("DELETE FROM conversations WHERE user_id = $1", [userId]);
