import { normalizeAllergens } from "../commerce/guardrails";
import { BASE_DISHES, dishTag } from "../commerce/dish-tags";
import { tokenize } from "../commerce/text";
import type { Course, Cuisine, Diet } from "../types";

/**
 * Deterministic understanding of an ordering message, in English and Hinglish.
 *
 * It works by consumption: each pattern removes the words it explains. Whatever is left over is `unknown`.
 * No leftovers means the message is fully understood, and Genie can act without an LLM. Leftovers mean the LLM
 * should read it. Limits (price, allergens, diet) are extracted here in BOTH cases and enforced in code.
 */
export type Kind =
  | "order" | "confirm" | "deny" | "pick" | "edit" | "swap" | "remove" | "clear" | "show_cart" | "checkout"
  | "track" | "cancel" | "usual" | "menu" | "browse" | "another" | "address" | "question" | "greet" | "thanks" | "help";

export interface Item { quantity: number | null; words: string[] }

export interface Understanding {
  kind: Kind;
  items: Item[];
  quantity: number | null; // a number not tied to a dish: "make it two", "for two"
  delta: boolean; // relative change: "one more" (+1), "remove one" (-1)
  cheaper: boolean; // "anything cheaper?"
  repeat: boolean; // the last order again, rather than the most frequent dish
  cuisine?: Cuisine; course?: Course; light: boolean;
  minSpice?: number; maxSpice?: number; relativeSpice?: "less" | "more";
  maxTotal?: number; maxEach?: number; maxEta?: number; minRating?: number;
  allergens: string[]; diet?: Diet; excludeWords: string[];
  restaurant?: string; sort?: "price" | "eta" | "rating";
  pick?: number; swapFrom?: string[];
  additive: boolean;
  delegate: boolean; // "you choose": the user wants a decision, not another question
  hinglish: boolean;
  unknown: string[];
}

const LEXICON = new Set(BASE_DISHES.flatMap((n) => tokenize(`${n} ${dishTag(n).words ?? ""}`)));
for (const w of ["veg", "coastal", "meal", "bowl"]) LEXICON.delete(w);
LEXICON.add("nonveg");
const SIZES = new Set(["combo", "large", "regular", "special"]);

const NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, dozen: 12, twelve: 12, twenty: 20, couple: 2, single: 1, double: 2,
  ek: 1, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, che: 6, saat: 7, aath: 8, nau: 9, das: 10,
};
const NUM = `(\\d{1,3}|${Object.keys(NUMBERS).join("|")}|do)`;
const toNum = (s: string) => (s === "do" ? 2 : NUMBERS[s] ?? Number(s));

const USUAL = /\b(usual|same as (?:last time|before|yesterday)|same (?:thing |order )?again|(?:the )?same order|re-?order|repeat|order again|(?:last|previous) order|wahi)\b/;
const QUANTITY_WORDS = /\b(quantity|qty|portions?|plates?)\b/;

const FILLER = new Set(
  ("a an the some something anything any food foods dish dishes item items order orders get give me my i we us our im am is are be was it its this that these those them they he she want wants wanna would like need have has having can could you your please pls plz kindly for of to in on at with from and or but so then just really very too also now today tonight here there where what which who whatever thing things stuff " +
  "good nice tasty yummy delicious great best top rated rating recommend recommended suggest eat eating hungry craving feel feeling mood up office team party family friend friends everyone people person home kid kids arrives arrive arriving delivered deliver delivery reach reaches come comes make makes made made add put find show see let lets go do does did dont not no yes ok okay hey hi hello genie twiggy plate plates portion portions serving servings piece pieces one ones all same place restaurant restaurants nearby near around about option options user more less than time ready much many how per each quantity total price cost worth rs inr rupee rupees budget only bit little kind type style allergy allergic allergies " +
  "hai hain ho hoon hu mujhe mujhko mere mera meri hum humko chahiye chaiye chahie karo kar krdo kardo karna dena dedo de do na ji bhai yaar kuch kuchh khana khane khaana ka ki ke ko se mein me main aur bhi wala wali wale waala lao mangao mangwao mangwana manga bhejo kya koi accha achha acha thoda zara abhi aaj hi toh to lunch dinner andar tak liye instead").split(" "));

const HINGLISH = /\b(hai|mujhe|chahiye|chaiye|karo|kardo|kar do|dedo|de do|haan|nahi|nahin|kuch|khana|teekha|tikha|jaldi|sasta|bhai|yaar|bina|andar|aur|wala|mangao|mangwao|bhejo|kahan|kya|mera|theek|thik|badal|hatao|hata|meetha|halka|ek|teen)\b/;

const A = "peanuts?|groundnuts?|moongphali|tree ?nuts?|nuts?|cashews?|kaju|almonds?|badam|walnuts?|dairy|milk|doodh|lactose|cheese|gluten|wheat|maida|soya?|tofu|eggs?|anda|shellfish|prawns?|shrimps?|jhinga|crabs?|sea ?food|fish|sesame|mustard";
const A_LIST = `(?:any )?((?:${A})(?:\\s*(?:,|and|or|aur|ya|&)\\s*(?:no |any )?(?:${A}))*)`;
const ALLERGEN_PATTERNS = [
  new RegExp(`\\b(?:severely |very |highly )?allerg(?:ic|y|ies)\\s*(?:to|from|of|is|are|:|-)?\\s*${A_LIST}\\b`),
  new RegExp(`\\b${A_LIST}\\s*(?:se |ki )?(?:allerg(?:y|ies|ic)|intoleran(?:t|ce))(?: hai)?\\b`),
  new RegExp(`\\b${A_LIST}[- ]free\\b`),
  new RegExp(`\\b(?:no|without|avoid|minus|skip|bina|except|exclude|excluding|not have|(?:can'?t|cannot|don'?t|do not|never) (?:eat|have|want|add|include|take))\\s+${A_LIST}(?: in it| please)?\\b`),
  new RegExp(`\\b${A_LIST}\\s+(?:nahi|nahin|mat|ke bina)\\b`),
];

const BRAND = /\b(chaat|dosa|royal|tadka|sweet|dragon|tiffin|desi|spice|urban|masala|green|biryani|grill|coastal)\s+(hub|express|point|corner|junction|house|cafe|darbar|kitchen|co)\b(?:\s+(\d{1,3}))?/;

const CONFIRM = /^(yes+|yep|yeah|yup|ya|y|haan+|han|ha|haan ji|ji haan|ji|ok(ay)?|sure|confirm(ed)?|done|correct|perfect|theek hai|thik hai|chalega|kar ?do|order kar ?do)([ ,]*(yes|please|pls|ji|sure|confirm|go ahead|do it|order it|order kar ?do|kar ?do|place (it|the order|my order|order)|place the order now|genie|thanks|thank you|bhai|i'?m sure|i confirm|that'?s (right|fine|correct)))*$|^(go ahead|do it|place it|place (the|my) order|confirm (it|the order|my order|order)|order it|book it|proceed)( please| now)?$/;
const DENY = /^(no+|nope|nah|nahi+n?|na|cancel( it| that)?|stop|wait|hold on|not now|not yet|leave it|never ?mind|rehne do|mat karo|don'?t( order| place( it)?)?)([ ,]*(thanks|thank you|please|not now|wait|cancel( it)?|don'?t( order| place( it)?)?|rehne do))*$/;

export function understand(input: string): Understanding {
  const u: Understanding = { kind: "order", items: [], quantity: null, delta: false, cheaper: false, repeat: false, light: false, allergens: [], excludeWords: [], additive: false, delegate: false, hinglish: false, unknown: [] };
  let s = ` ${input.normalize("NFKC").toLowerCase().replace(/[’‘]/g, "'").replace(/(\d),(\d{3})\b/g, "$1$2").replace(/[!?.;:"()]+(?=\s|$)/g, " ").replace(/\s+/g, " ").trim()} `;
  const whole = s.trim();
  u.hinglish = HINGLISH.test(whole);

  /** Remove the first match and hand it to the callback. */
  const take = (re: RegExp, fn: (m: RegExpMatchArray) => void = () => {}) => {
    const m = s.match(re);
    if (!m) return false;
    fn(m);
    s = s.replace(m[0], " , ");
    return true;
  };

  if (CONFIRM.test(whole)) return { ...u, kind: "confirm" };
  if (DENY.test(whole)) return { ...u, kind: "deny" };
  if (/^(hi+|hello|hey+|namaste|namaskar|good (morning|afternoon|evening))( genie| there)?$/.test(whole)) return { ...u, kind: "greet" };
  if (/^(thanks?|thank you|thx|shukriya|dhanyavad|great|cool|nice)( a lot| so much| genie| bhai)?$/.test(whole)) return { ...u, kind: "thanks" };
  if (/^(help|what can you do|how does this work)$/.test(whole)) return { ...u, kind: "help" };
  const pick = whole.match(/^(?:i'?ll take |i want |give me |go with |add |order |the |option |number |no )*(\d|first|1st|second|2nd|third|3rd|fourth|last|pehla|pehli|dusra|dusri|teesra)(?: one| option| wala| wali)?(?: please)?$/);
  if (pick) {
    const n: Record<string, number> = { first: 1, "1st": 1, pehla: 1, pehli: 1, second: 2, "2nd": 2, dusra: 2, dusri: 2, third: 3, "3rd": 3, teesra: 3, fourth: 4, last: -1 };
    return { ...u, kind: "pick", pick: n[pick[1]] ?? Number(pick[1]) };
  }

  // Genie cannot change the address, so it must never pretend to, or read "to 221B Baker Street" as a dish.
  if (/\b(deliver|send|ship|drop)(ed)?\s+(it |this |that |them |my order |the order |the food |food )?to\s+(?!me\b|home\b|my home\b|us\b)/.test(whole) || /\b(change|update|set|new|different|wrong|edit)\b.*\baddress\b/.test(whole))
    return { ...u, kind: "address" };

  // Limits first: they matter most, and their numbers must not be mistaken for quantities.
  take(/\b(?:in|within|under|less than|max|arrives? in|by)?\s*half an hour\b/, () => (u.maxEta = 30));
  take(/\b(?:in|within|under|less than)\s*(?:an|1|one) hour\b/, () => (u.maxEta = 60));
  take(/\b(?:(?:in|within|under|below|less than|max|maximum|upto|up to|at most)\s*)?(\d{1,3})\s*-?\s*(?:mins?|minutes?|minat|minute)\b(?: (?:ke andar|mein|me|or less|max))?/, (m) => (u.maxEta = Number(m[1])));
  const each = "(\\s*(?:each|per (?:person|head|plate|dish|piece)|apiece))?";
  const price = (m: RegExpMatchArray) => (m[2] ? (u.maxEach = Number(m[1])) : (u.maxTotal = Number(m[1])));
  take(new RegExp(`\\b(?:under|below|within|less than|not more than|no more than|max(?:imum)?|upto|up to|at most|budget(?: of| is)?|for)\\s*(?:₹|rs\\.?|inr|rupees)?\\s*(\\d{2,5})(?!\\s*(?:people|persons|plates?|of us|friends))\\s*(?:/-|rs|rupees|rupaye|bucks|inr)?${each}(?=[\\s,])`), (m) => {
    if (m[0].trim().startsWith("for") && !/₹|rs|inr|rupee|bucks/.test(m[0]) && Number(m[1]) < 60) { u.quantity = Number(m[1]); return; }
    price(m);
  }) ||
    take(new RegExp(`(?:₹|\\brs\\.?)\\s*(\\d{2,5})(?:\\s*(?:ke andar|se kam|tak|max|or less))?${each}`), price) ||
    take(new RegExp(`\\b(\\d{2,5})\\s*(?:rs|rupees|rupaye|bucks|₹)?\\s*(?:ke andar|se kam|tak|max|or less)${each}`), price) ||
    take(new RegExp(`\\b(\\d{2,5})\\s*(?:rs|rupees|rupaye|bucks|rupee budget)\\b${each}`), price);
  take(/\b(?:rated|rating|stars?)\s*(?:of |above |over |at least )*(\d(?:\.\d)?)\b(?:\s*(?:\+|stars?|and above|or more))?|\b(\d(?:\.\d)?)\s*(?:\+\s*)?stars?\b/, (m) => (u.minRating = Number(m[1] ?? m[2])));

  if (/\ballerg/.test(s)) take(/\b(?:i am|i'm|im|i have|main|mujhe)(?=\s+(?:severely |very |highly )?(?:a |an )?allerg)/);
  for (const re of ALLERGEN_PATTERNS)
    while (take(re, (m) => u.allergens.push(...m[1].split(/\s*(?:,|\band\b|\bor\b|\baur\b|\bya\b|&)\s*/).map((a) => a.replace(/^(no|any) /, "")).filter(Boolean)))) { /* all mentions */ }
  // Jain food excludes onion and garlic, and jain_friendly is the only field that records it.
  while (take(/\b(?:no|without|bina)\s+(?:onions?|garlic|pyaaz|lehsun)(?:\s*(?:,|and|or|aur|&|\/)?\s*(?:no )?(?:onions?|garlic|pyaaz|lehsun))?\b/, () => (u.diet = "jain"))) { /* all mentions */ }
  while (take(/\b(?:no|without|except|bina|not)\s+(paneer|chicken|mutton|rice|egg|potato|aloo)\b/, (m) => u.excludeWords.push(...tokenize(m[1])))) { /* all mentions */ }

  take(/\bnon[- ]?veg(?:etarian)?\b/, () => u.items.push({ quantity: null, words: ["nonveg"] }));
  take(/\bvegan\b/, () => { u.diet ??= "veg"; u.allergens.push("dairy", "egg"); });
  take(/\beggetarian\b/, () => (u.diet ??= "eggetarian"));
  while (take(/\bjain\b(?: food| friendly)?/, () => (u.diet = "jain"))) { /* all mentions */ }
  while (take(/\b(?:(?:i am|i'm|im|am)\s+)?(?:a\s+)?(?:pure |strictly |strict )?(?:vegetarian|veggie|shakahari|veg)\b(?: hoon| hu| hun)?/, () => (u.diet ??= "veg"))) { /* all mentions */ }
  u.allergens = normalizeAllergens(u.allergens);

  take(/\b(?:whatever|anything|what) (?:you|they|u) (?:think|recommend|suggest|like|want)s?(?: is best| is good)?\b|\b(?:surprise me|you (?:choose|decide|pick)|your (?:choice|pick)|up to you|dealer'?s choice|anything (?:is fine|works|will do)|kuch bhi)\b/, () => (u.delegate = true));
  take(BRAND, (m) => (u.restaurant = `${m[1]} ${m[2]}${m[3] ? ` ${m[3]}` : ""}`));

  // What kind of message is it?
  const has = (re: RegExp) => re.test(whole);
  if (has(USUAL)) { u.kind = "usual"; u.repeat = !/\busual\b/.test(whole); take(USUAL); take(/\b(again|last|previous|repeat)\b/); }
  else if (has(/\b(track|order status|status of|kab (aayega|ayega|aaega))\b|\bwhere('s| is| are)\b.*\b(order|food|it)\b|\b(order|khana) kaha?n?\b|\bhow (long|far)\b/)) return { ...u, kind: "track" };
  else if (has(/\bcancel\b/)) {
    // "cancel the egg ones" is about the cart; "cancel my order" is about the order.
    const words = tokenize(whole).filter((w) => LEXICON.has(w));
    return words.length ? { ...u, kind: "remove", items: [{ quantity: null, words }] } : { ...u, kind: "cancel" };
  }
  else if (has(/\b(clear|empty|reset|remove|delete)\b.*\b(cart|basket|everything|all)\b|\bstart (over|again|fresh)\b/)) return { ...u, kind: "clear" };
  else if (has(/\b(show|view|see|check|what'?s in|whats in|open)\b.*\b(cart|basket)\b|^(my )?cart$/)) return { ...u, kind: "show_cart" };
  else if (has(/\b(cheaper|less expensive|lower price|kam price|sasta wala)\b/)) { u.kind = "another"; u.cheaper = true; take(/\b(cheaper|less expensive|lower price|kam price|sasta wala)\b/); take(/\bis there\b/); }
  else if (has(/\b(something|anything|someone|show me) (else|different|similar|other)\b|\b(other|more|different) (options?|choices?|dishes)\b|\bkuch aur\b/) && !u.allergens.length) { u.kind = "another"; take(/\b(else|different|similar|other|more)\b/); take(/\b(choices?)\b/); }
  else if (has(/\b(restaurants?|places|joints|outlets)\b/) && has(/\b(which|what|show|list|any|best|top|open|near|nearby)\b/) && !u.restaurant) { u.kind = "browse"; take(/\b(places|joints|outlets|open|list)\b/); take(/\bopen\b/); }
  else if (has(/\bmenu\b/)) { u.kind = "menu"; take(/\bmenu\b/); }
  else if (has(/\b(remove|delete|take out|hatao|hata do|nikal do|nikalo)\b/)) { u.kind = "remove"; take(/\b(remove|delete|take out|hatao|hata do|nikal do|nikalo)\b/); }
  else if (has(/\b(swap|replace|switch|change|instead|badal)\b/) && !has(QUANTITY_WORDS)) u.kind = "swap";
  else if (has(/^(checkout|check out|preview|preview (the |my )?order|that'?s (all|it)|bas itna hi|order (this|now|it now)|place (the |my )?order)( please| now)?$/)) return { ...u, kind: "checkout" };

  if (u.kind === "order" && /^(how|why|is it|is this|are they|does|what is|what'?s|which|when)\b/.test(whole)) return { ...u, kind: "question", unknown: [whole] };

  take(/\b(?:less spicy|milder|less hot|kam (?:teekha|tikha|mirch|spicy)|not (?:so|as|that|too) spicy)\b/, () => (u.relativeSpice = "less"));
  take(/\b(?:more spicy|spicier|zyada (?:teekha|tikha|spicy))\b/, () => (u.relativeSpice = "more"));
  take(/\b(?:not spicy|non[- ]spicy|no spice|mild|bland|bina mirch)\b/, () => (u.maxSpice = 1));
  take(/\bmedium(?: spicy| spice)?\b/, () => { u.minSpice = 2; u.maxSpice = 3; });
  take(/\b(?:very|extra|super|really|bahut|full) (?:spicy|teekha|tikha|hot)\b/, () => (u.minSpice = 4));
  take(/\b(?:spicy|teekha|tikha|teekhi|chatpata|chatpati|fiery)\b/, () => (u.minSpice ??= 3));
  take(/\b(?:light|halka|halki)\b/, () => (u.light = true));
  take(/\bsouth[- ]indian\b/, () => (u.cuisine = "South Indian"));
  take(/\b(?:north[- ]indian|punjabi|mughlai)\b/, () => (u.cuisine = "North Indian"));
  take(/\b(?:indo[- ]?)?chinese\b/, () => (u.cuisine = "Chinese"));
  take(/\bstreet[- ]food\b/, () => (u.cuisine = "Street Food"));
  take(/\bsea ?food\b/, () => (u.cuisine = "Seafood"));
  take(/\bhealthy\b/, () => (u.cuisine = "Healthy"));
  take(/\b(?:desserts?|sweets?|sweet dish|meetha|mithai|something sweet)\b/, () => (u.course = "dessert"));
  take(/\b(?:snacks?|starters?|nashta)\b/, () => (u.course = "snack"));
  if (!u.course && /\b(lunch|dinner|meal)\b/.test(s)) u.course = "main";
  take(/\bmeals?\b/);
  take(/\b(?:cheap(?:est|er)?|sasta|saste|sasti|affordable|budget friendly|lowest price)\b/, () => (u.sort = "price"));
  take(/\b(?:fast(?:est)?|quick(?:ly|est)?|asap|jaldi|soon(?:est)?|urgent(?:ly)?)\b/, () => (u.sort = "eta"));
  if (/\b(best|top|highest)[- ](rated|rating)\b/.test(s)) u.sort = "rating";
  take(/\b(?:from|at) ([a-z']{3,}(?: [a-z']{3,})?)(?= |$)/, (m) => {
    const words = tokenize(m[1]).filter((w) => !FILLER.has(w));
    if (!u.restaurant && words.length && words.every((w) => !LEXICON.has(w))) u.restaurant = m[1].replace(/'s$/, "");
    else s += ` ${m[1]} `;
  });
  u.additive = /\b(add|also|along with|bhi|plus)\b/.test(whole);

  // Swap: split into "what goes" and "what comes".
  if (u.kind === "swap") {
    const words = (t: string) => tokenize(t).filter((w) => LEXICON.has(w));
    const x = s.match(/\b(?:swap|replace|switch|change)(?: out)?\s+(.*?)\s+(?:for|with|to|by)\s+(.*)$/) ?? s.match(/\b(?:swap|replace|switch|change)\s+(.*?)\s*,\s*(.*)$/);
    const y = s.match(/^(.*?)\binstead(?: of (.*))?$/);
    const from = x ? x[1] : y?.[2] ?? "";
    const qty = (x ? x[2] : "").match(new RegExp(`^\\s*${NUM}\\s*$`));
    u.swapFrom = words(from);
    if (qty) { u.kind = "edit"; u.quantity = toNum(qty[1]); if (u.swapFrom.length) u.items = [{ quantity: null, words: u.swapFrom }]; return u; }
    s = x ? ` ${x[2]} ` : y ? ` ${y[1]} ` : s.replace(/\b(swap|replace|switch|change|badal)\b/, " ");
  }

  // "increase quantity to 3", "reduce it by 1", "one less", "remove one idli".
  if (["order", "remove"].includes(u.kind)) {
    const words = (t = "") => tokenize(t).filter((w) => LEXICON.has(w));
    const edit = (quantity: number, delta: boolean, w: string[]): Understanding => ({ ...u, kind: "edit", quantity, delta, items: w.length ? [{ quantity: null, words: w }] : [] });
    const change = s.match(new RegExp(`\\b(increase|raise|bump|reduce|decrease|lower|change|set|make)\\b(.*?)\\b(to|by)\\s+${NUM}\\b`));
    if (change && (QUANTITY_WORDS.test(whole) || /reduce|decrease|lower|increase|raise|bump/.test(change[1]))) {
      const n = toNum(change[4]);
      return change[3] === "to" ? edit(n, false, words(change[2])) : edit(/reduce|decrease|lower/.test(change[1]) ? -n : n, true, words(change[2]));
    }
    const less = s.match(new RegExp(`^\\s*(?:make it )?${NUM} (?:less|fewer|kam)\\s*(.*)$`));
    if (less) return edit(-toNum(less[1]), true, words(less[2]));
    const one = u.kind === "remove" && s.match(new RegExp(`^[\\s,]*(?:actually|no|please|ok)?[\\s,]*${NUM} (?!one)(.*)$`));
    if (one && !/\ball\b/.test(whole)) return edit(-toNum(one[1]), true, words(one[2]));
  }

  // Quantity edits: "make it two", "one more", "double it", "do kar do", "make the dosa 3".
  if (u.kind === "order") {
    const edit =
      s.match(new RegExp(`\\b(?:make|change|set|do)\\s+(?:it|that|this|them|the ([a-z ]+?)|(?:quantity|qty))\\s*(?:to|as|x|for)?\\s*${NUM}(?: (?:plates?|portions?|of (?:them|those|it)))?(?=[\\s,]*$)`)) ??
      s.match(new RegExp(`^\\s*()${NUM} (?:kar ?do|karo|of (?:them|those|it|that))\\s*$`));
    const more = s.match(new RegExp(`^\\s*(?:add )?${NUM} (?:more|aur|extra)(?: ([a-z ]+?))?(?: please)?\\s*$`)) ?? s.match(/^\s*(?:add )?(another)(?: (?:one|([a-z ]+?)))?(?: please)?\s*$/);
    const dbl = /^\s*double (it|that|the order)\s*$/.test(s);
    if (edit || more || dbl) {
      u.kind = "edit";
      u.delta = !!more;
      u.quantity = dbl ? 2 : edit ? toNum(edit[2]) : more![1] === "another" ? 1 : toNum(more![1]);
      const words = tokenize((edit ? edit[1] : more?.[2]) ?? "").filter((w) => LEXICON.has(w));
      if (words.length) u.items = [{ quantity: null, words }];
      return u;
    }
  }

  take(new RegExp(`\\bfor (?:the )?${NUM}(?: people| persons?| of us| friends)?\\b`), (m) => (u.quantity = toNum(m[1])));
  take(/\bfor (?:me and my [a-z]+|both of us)\b/, () => (u.quantity = 2));

  for (const segment of s.split(/,|\band\b|\baur\b|\bplus\b|\+|&|\bwith\b/)) {
    let quantity: number | null = null;
    const words: string[] = [];
    const parts = tokenize(segment.replace(/\b(\d+)x\b|\bx(\d+)\b/g, " $1$2 "));
    parts.forEach((w, i) => {
      const number = /^\d+$/.test(w) ? Number(w) : NUMBERS[w] ?? (w === "do" && LEXICON.has(parts[i + 1]) ? 2 : undefined);
      if (LEXICON.has(w) || SIZES.has(w)) words.push(w);
      else if (number !== undefined && quantity === null) quantity = number;
      else if (!FILLER.has(w)) u.unknown.push(w);
    });
    if (words.some((w) => !SIZES.has(w))) u.items.push({ quantity, words });
    else if (quantity !== null && !/\bone\b/.test(segment)) u.quantity ??= quantity;
  }
  if (u.kind === "order" && u.relativeSpice && !u.items.length) { u.kind = "swap"; u.swapFrom = []; }
  return u;
}

/** Ask or act? Act once the user has said anything about what to eat, or told Genie to choose. Limits alone ("under 200") are not enough. */
export const saysWhatToEat = (u: Understanding) =>
  u.items.length > 0 || u.delegate || !!(u.cuisine || u.course || u.light || u.restaurant || u.minSpice !== undefined || u.maxSpice !== undefined || u.diet === "jain");
