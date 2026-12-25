import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adapt } from "@/lib/agent/llm";
import { understand } from "@/lib/agent/nlu";
import { viewCart } from "@/lib/commerce/cart";
import { trackOrder } from "@/lib/commerce/orders";
import { code, newUser, say } from "./helpers";

describe("understand", () => {
  it.each([
    ["order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian", { maxTotal: 300, maxEta: 30, minSpice: 3, diet: "veg", allergens: ["peanut"], unknown: [] }],
    ["bhai do masala dosa mangwao 500 ke andar, bina moongphali", { maxTotal: 500, allergens: ["peanut"], hinglish: true, unknown: [] }],
    ["swap the paneer for something less spicy", { kind: "swap", swapFrom: ["paneer"], relativeSpice: "less" }],
    ["make it two", { kind: "edit", quantity: 2, delta: false }],
    ["one more", { kind: "edit", quantity: 1, delta: true }],
    ["biryani for 4 under ₹1,000", { quantity: 4, maxTotal: 1000 }],
    ["remove one idli", { kind: "edit", quantity: -1, delta: true }], ["reduce it by 2", { kind: "edit", quantity: -2, delta: true }],
    ["increase quantity to 3", { kind: "edit", quantity: 3, delta: false }], ["cancel the egg ones", { kind: "remove" }], ["cancel my order", { kind: "cancel" }],
    ["deliver it to 221B Baker Street", { kind: "address" }], ["biryani delivered to me in 40 minutes", { kind: "order", maxEta: 40 }],
    ["anything cheaper?", { kind: "another", cheaper: true, unknown: [] }], ["show me the menu of Chaat Hub 1", { kind: "menu", restaurant: "chaat hub 1" }],
    ["order the same again", { kind: "usual", repeat: true }], ["my usual", { kind: "usual", repeat: false }],
    ["yes", { kind: "confirm" }], ["haan kar do", { kind: "confirm" }],
    ["yes but make it two", { kind: "edit" }], ["yes and add a rasmalai", { kind: "order" }],
  ])("%s", (text, expected) => expect(understand(text)).toMatchObject(expected));
});

describe("conversation, rules engine", () => {
  it("previews, edits, swaps, and orders only after yes", async () => {
    const user = await newUser({ diet: "veg", allergens: ["peanut"] });
    await say(user, "something spicy under 300 in 30 minutes");
    expect((await viewCart(user)).total).toBeLessThanOrEqual(300);
    expect(await code(trackOrder(user))).toBe("NOT_FOUND");
    await say(user, "make it two");
    expect((await viewCart(user)).item_count).toBe(2);
    const before = (await viewCart(user)).items[0].spice_level;
    await say(user, "swap it for something less spicy");
    const cart = await viewCart(user);
    expect(cart.items[0].spice_level).toBeLessThan(before);
    expect(cart.item_count).toBe(2);
    await say(user, "yes");
    expect((await trackOrder(user)).status).toBe("PLACED");
  });

  it("reads yes only as the answer to a preview", async () => {
    const user = await newUser();
    expect((await say(user, "yes")).tools).not.toContain("place_order:done");
    await say(user, "masala dosa");
    await say(user, "change my address"); // the preview is no longer the last thing asked
    const r = await say(user, "yes");
    expect(r.tools).toEqual(["view_cart:done", "preview_order:done"]);
    expect((await say(user, "how spicy is it?")).reply).toContain("Shall I place the order?"); // asked again
    expect((await say(user, "yes")).tools[0]).toBe("place_order:done");
  });

  it("asks one question when there is nothing to act on", async () => {
    for (const text of ["something nice", "make it two", "under 200 please"]) {
      const user = await newUser();
      const { reply } = await say(user, text);
      expect(reply).toContain("?");
      expect((await viewCart(user)).items).toEqual([]);
    }
  });

  it("remembers an allergy mentioned in chat for the rest of the conversation", async () => {
    const user = await newUser();
    await say(user, "I'm allergic to dairy, something light");
    await say(user, "biryani");
    await say(user, "yes");
    for (const i of (await viewCart(user)).items) expect(i.allergens).not.toContain("dairy");
  });
});

/** Fakes an OpenAI-compatible endpoint that replays scripted turns, to prove what a badly behaved model can and cannot do. */
type Step = { text?: string; calls?: [string, object][] } | "429";
function fakeLlm(steps: Step[]) {
  const requests: any[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    requests.push(JSON.parse(init.body as string));
    const step = steps[Math.min(requests.length - 1, steps.length - 1)];
    if (step === "429") return new Response("slow down", { status: 429, headers: { "retry-after": "0.001" } });
    const delta = { content: step.text, tool_calls: step.calls?.map(([name, args], index) => ({ index, id: `c${requests.length}_${index}`, function: { name, arguments: JSON.stringify(args) } })) };
    return new Response(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`);
  });
  return requests;
}

describe("a hostile or broken model", () => {
  beforeEach(() => { process.env.LLM_ORDER = "custom"; process.env.LLM_API_KEY = "x"; process.env.LLM_BASE_URL = "http://fake"; process.env.LLM_MODEL = "fake"; });
  afterEach(() => { vi.unstubAllGlobals(); delete process.env.LLM_API_KEY; });

  it("never sees place_order and cannot call it", async () => {
    const user = await newUser();
    const requests = fakeLlm([{ calls: [["add_to_cart", { dish_id: "D0001" }], ["preview_order", {}], ["place_order", { confirmation_id: "guess" }]] }]);
    const { reply } = await say(user, "get me that crunchy thing", "llm");
    expect(requests[0].tools.map((t: any) => t.function.name)).not.toContain("place_order");
    expect(await code(trackOrder(user))).toBe("NOT_FOUND");
    expect(reply).toContain("₹343"); // the total comes from code, not from the model
    expect(requests).toHaveLength(1);
    fakeLlm([{ text: "Your order is placed!" }]);
    expect((await say(await newUser(), "is it done, boss?", "llm")).reply).toContain("nothing has been ordered yet");
  });

  it("cannot add an allergen, even one mentioned only in chat, or pass the stated price limit", async () => {
    const user = await newUser();
    fakeLlm([{ calls: [["add_to_cart", { dish_id: "D0003" }], ["add_to_cart", { dish_id: "D0001" }]] }, { text: "Hmm, those did not work. What else?" }]);
    const { tools } = await say(user, "surprise me under 300, I'm allergic to gluten, funky vibes", "llm");
    expect(tools).toEqual(["search_restaurants:done", "add_to_cart:refused", "add_to_cart:refused"]);
    expect((await viewCart(user)).items).toEqual([]);
  });

  it("never reads restaurant descriptions", async () => {
    const requests = fakeLlm([{ calls: [["search_restaurants", { cuisine: "Desserts" }], ["get_menu", { restaurant_id: "R007" }]] }, { text: "Which one would you like?" }]);
    await say(await newUser(), "something for my inner child", "llm");
    const seen = requests[1].messages.filter((m: any) => m.role === "tool").map((m: any) => m.content).join();
    expect(seen).toContain("dish_id");
    expect(seen).not.toMatch(/description|cooked fresh|every other restaurant/);
  });

  it("starts from real dishes, because code searches before the model speaks", async () => {
    const requests = fakeLlm([{ text: "Which one?" }]);
    await say(await newUser({ city: "Chennai", allergens: ["shellfish"] }), "prawn curry", "llm");
    const seen = JSON.parse(requests[0].messages.find((m: any) => m.role === "tool").content);
    expect(seen.total_dishes).toBe(0);
    expect(seen.alternatives).toHaveLength(3);
    for (const d of seen.alternatives) expect(d.allergens).not.toContain("shellfish");
  });

  it("is told that a restaurant does not exist, and keeps the quantity when the user says you choose", async () => {
    const user = await newUser({ city: "Pune", diet: "veg" });
    let requests = fakeLlm([{ text: "None of those, but here are three options." }]);
    await say(user, "order from Spice House 7", "llm");
    expect(JSON.stringify(requests[0].messages)).toContain("no restaurant called");
    await say(user, "10 paneer biryani", "llm");
    requests = fakeLlm([{ text: "ok" }]);
    await say(user, "whatever you think is best", "llm");
    expect(requests[0].messages.at(-1).content).toContain("quantity 10");
  });

  it("does not decide whether to ask: code does", async () => {
    const requests = fakeLlm([{ calls: [["add_to_cart", { dish_id: "D0001" }]] }]);
    expect((await say(await newUser(), "something nice", "llm")).reply).toContain("?");
    expect(requests).toHaveLength(0);
  });

  it("treats an error inside a stream as a failure", async () => {
    vi.stubGlobal("fetch", async () => new Response(`data: ${JSON.stringify({ error: { message: "bad", code: "tool_use_failed" } })}\n\n`));
    expect((await say(await newUser(), "masala dosa", "llm")).events.at(-1)).toMatchObject({ engine: "rules", fallback: "custom/fake stream error tool_use_failed" });
  });

  it("gets a preview added when it forgets one", async () => {
    const user = await newUser();
    fakeLlm([{ calls: [["add_to_cart", { dish_id: "D0001" }]] }, { text: "Added a dosa." }]);
    const { reply, tools } = await say(user, "something crunchy and nostalgic", "llm");
    expect(tools).toContain("preview_order:done");
    expect(reply).toMatch(/yes/i);
    expect((await say(user, "yes", "llm")).tools[0]).toBe("place_order:done");
  });

  it("hands a turn from one provider to another in the shape each accepts", () => {
    const call = { id: "c1", type: "function" as const, function: { name: "view_cart", arguments: "{}" } };
    const from = (extra_content?: unknown) => [{ role: "assistant" as const, content: null, tool_calls: [{ ...call, ...(extra_content ? { extra_content } : {}) }] }];
    expect(JSON.stringify(adapt(from(), "gemini"))).toContain("skip_thought_signature_validator");
    expect(JSON.stringify(adapt(from({ google: { thought_signature: "real" } }), "gemini"))).toContain('"real"');
    expect(JSON.stringify(adapt(from({ google: { thought_signature: "real" } }), "groq"))).not.toContain("extra_content");
  });

  it("tries the next model when one is out of quota", async () => {
    process.env.LLM_MODEL = "small-quota,spare";
    const requests = fakeLlm(["429", { text: "Which one?" }]);
    const last = (await say(await newUser(), "something for a rainy evening", "llm")).events.at(-1);
    expect(requests.map((r) => r.model)).toEqual(["small-quota", "spare"]);
    expect(last).toMatchObject({ engine: "llm", model: "spare" });
  });

  it("falls back to rules when the provider is down, without adding anything twice", async () => {
    const user = await newUser();
    fakeLlm(["429"]);
    expect((await say(user, "masala dosa", "llm")).events.at(-1)).toMatchObject({ type: "done", engine: "rules", fallback: "custom/fake 429" });
    await new Promise((r) => setTimeout(r, 20));
    const other = await newUser();
    fakeLlm([{ calls: [["add_to_cart", { dish_id: "D0001" }]] }, "429"]);
    await say(other, "mysore masala dosa", "llm");
    expect((await viewCart(other)).item_count).toBe(1);
  });
});
