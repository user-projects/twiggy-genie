/** Words that mean the same thing for search. Includes common Hinglish. */
const SYNONYMS: Record<string, string> = {
  murgh: "chicken", murg: "chicken", anda: "egg", ande: "egg", jhinga: "prawn", shrimp: "prawn", machli: "fish",
  machhli: "fish", kekda: "crab", chawal: "rice", biriyani: "biryani", briyani: "biryani", biriani: "biryani",
  dosai: "dosa", idly: "idli", vadai: "vada", wada: "vada", noodle: "noodle", panneer: "paneer", panir: "paneer",
  golgappa: "pani", daal: "dal", chole: "chole", chhole: "chole", choley: "chole", bhatura: "bhature",
  schezuan: "schezwan", szechuan: "schezwan", gosht: "mutton", lamb: "mutton", chilly: "chilli", chili: "chilli",
  jamoon: "jamun", rasmali: "rasmalai", manchuria: "manchurian", chowmin: "chowmein", vegetable: "veg",
};

export function tokenize(text: string): string[] {
  return text
    .normalize("NFKC").toLowerCase().replace(/[’']/g, "").split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map((w) => SYNONYMS[w] ?? w)
    .map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w))
    .map((w) => SYNONYMS[w] ?? w);
}

/** Every letter/digit only. Used for names typed by group-order guests, which later reach an LLM. */
export const cleanName = (s: string) =>
  s.normalize("NFKC").replace(/[^\p{L}\p{N} ]+/gu, "").replace(/\s+/g, " ").trim().slice(0, 24);
