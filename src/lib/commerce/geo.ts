import { AppError } from "./errors";

/** Centre of each city's restaurants, used as the address until the user shares a precise location. */
export const CITIES: Record<string, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};
const CITY_ALIASES: Record<string, string> = {
  bangalore: "Bengaluru", bombay: "Mumbai", "new delhi": "Delhi", madras: "Chennai", poona: "Pune",
};

export function resolveCity(input: string): string {
  const key = input.trim().toLowerCase();
  const city = CITY_ALIASES[key] ?? Object.keys(CITIES).find((c) => c.toLowerCase() === key);
  if (!city) throw new AppError("INVALID_INPUT", `Twiggy delivers in ${Object.keys(CITIES).join(", ")}.`);
  return city;
}

export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

const ROAD_FACTOR = 1.3; // roads are longer than a straight line
const SPEED_KMH = 25; // a scooter in city traffic

export const travelMinutes = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) =>
  Math.max(1, Math.ceil(((distanceKm(a, b) * ROAD_FACTOR) / SPEED_KMH) * 60));
