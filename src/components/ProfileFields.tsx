"use client";

export interface ProfileValues { diet: string; allergens: string[]; city: string; address: string; budget: number | null; lat?: number; lng?: number }
export const DEFAULT_PROFILE: ProfileValues = { diet: "veg", allergens: [], city: "Bengaluru", address: "", budget: 500 };

const DIETS = [["veg", "Veg"], ["eggetarian", "Egg, no meat"], ["nonveg", "Everything"], ["jain", "Jain"]];
const ALLERGENS = [["dairy", "Dairy"], ["gluten", "Gluten"], ["soy", "Soy"], ["peanut", "Peanut"], ["tree_nut", "Tree nuts"], ["egg", "Egg"], ["shellfish", "Shellfish"]];
const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];

export function ProfileFields({ value, onChange }: { value: ProfileValues; onChange: (v: ProfileValues) => void }) {
  const set = (patch: Partial<ProfileValues>) => onChange({ ...value, ...patch });
  const known = ALLERGENS.map(([k]) => k);
  const other = value.allergens.filter((a) => !known.includes(a));
  return (
    <>
      <fieldset>
        <legend>What do you eat?</legend>
        <div className="chips">
          {DIETS.map(([k, label]) => (
            <label key={k} className="chip"><input type="radio" name="diet" checked={value.diet === k} onChange={() => set({ diet: k })} /><span>{label}</span></label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend>Anything you&apos;re allergic to?</legend>
        <div className="chips">
          {ALLERGENS.map(([k, label]) => (
            <label key={k} className="chip"><input type="checkbox" checked={value.allergens.includes(k)}
              onChange={(e) => set({ allergens: e.target.checked ? [...value.allergens, k] : value.allergens.filter((a) => a !== k) })} /><span>{label}</span></label>
          ))}
        </div>
        {other.length > 0 && <p className="hint">Also avoiding {other.join(", ")}.</p>}
      </fieldset>
      <div className="row">
        <label>City
          <select value={value.city} onChange={(e) => set({ city: e.target.value, lat: undefined, lng: undefined })}>{CITIES.map((c) => <option key={c}>{c}</option>)}</select>
        </label>
        <label>Usual budget (₹)
          <input type="number" min={50} max={100000} inputMode="numeric" placeholder="No limit" value={value.budget ?? ""} onChange={(e) => set({ budget: e.target.value ? Number(e.target.value) : null })} />
        </label>
      </div>
      <label>Delivery address
        <input maxLength={200} placeholder={`City centre, ${value.city}`} value={value.address} onChange={(e) => set({ address: e.target.value })} autoComplete="street-address" />
      </label>
    </>
  );
}
