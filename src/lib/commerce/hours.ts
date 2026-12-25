import type { Restaurant } from "../types";

/** Minutes since midnight in India, whatever the server's time zone. */
export function istMinutes(now = new Date()): number {
  return Math.floor((now.getTime() / 60_000 + 330) % 1440);
}

/** "18:00-02:00" wraps past midnight. */
export function withinHours(openHours: string, minutes: number): boolean {
  const [open, close] = openHours.split("-").map((t) => {
    const [h, m] = t.split(":").map(Number);
    return h * 60 + m;
  });
  return open <= close ? minutes >= open && minutes < close : minutes >= open || minutes < close;
}

/** `is_open` is the dataset's source of truth. Clock-based hours are opt-in; see ARCHITECTURE.md, trade-offs. */
export const acceptsOrders = (r: Pick<Restaurant, "is_open" | "open_hours">) =>
  r.is_open && (process.env.ENFORCE_OPEN_HOURS !== "true" || withinHours(r.open_hours, istMinutes()));
