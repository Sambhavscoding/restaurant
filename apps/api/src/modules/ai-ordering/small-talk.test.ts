import test from "node:test";
import assert from "node:assert/strict";
import type {
  AiChatHistoryTurn,
  CartProposalDto,
  MenuCategoryDto,
  MenuItemDto,
  PublicMenuItemDto,
} from "@restaurant/shared";
import { searchAvailableMenuItems } from "../menu/menu-search.js";
import { DummyBenchmarkAiAdapter, type AiOrderingModelAdapter } from "./ai-adapter.js";
import { AiOrderingService } from "./ai-ordering.service.js";
import { isGreeting, isShowMore, resolveShowMoreContext } from "./small-talk.js";

const REST_ID = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "22222222-2222-4222-8222-222222222222";

function makeMenuWith13Sides() {
  const now = new Date().toISOString();
  const catSides: MenuCategoryDto = {
    id: "cat-sides",
    restaurantId: REST_ID,
    nameEn: "Side Dishes",
    nameHi: "साइड डिशेज",
    nameBn: "সাইড ডিশ",
    sortOrder: 1,
    isActive: true,
    createdAt: now,
  };
  const catRolls: MenuCategoryDto = {
    id: "cat-rolls",
    restaurantId: REST_ID,
    nameEn: "Rolls",
    nameHi: null,
    nameBn: null,
    sortOrder: 2,
    isActive: true,
    createdAt: now,
  };
  const catBreads: MenuCategoryDto = {
    id: "cat-breads",
    restaurantId: REST_ID,
    nameEn: "Breads",
    nameHi: null,
    nameBn: null,
    sortOrder: 3,
    isActive: true,
    createdAt: now,
  };

  const categories = [catSides, catRolls, catBreads];

  const mkItem = (
    idx: number,
    categoryId: string,
    nameEn: string,
    priceRupees: number,
    opts: Partial<MenuItemDto> = {}
  ): MenuItemDto => ({
    id: `33333333-3333-4333-8333-${String(idx).padStart(12, "0")}`,
    restaurantId: REST_ID,
    categoryId,
    nameEn,
    nameHi: opts.nameHi ?? null,
    nameBn: opts.nameBn ?? null,
    descriptionEn: opts.descriptionEn ?? null,
    descriptionHi: null,
    descriptionBn: null,
    descriptionIsAi: false,
    pricePaise: priceRupees * 100,
    prepMinutes: 15,
    dietaryTag: opts.dietaryTag ?? "non_veg",
    allergenTags: [],
    allergenVerified: false,
    allergenVerifiedBy: null,
    allergenVerifiedByName: null,
    allergenVerifiedAt: null,
    searchAliases: opts.searchAliases ?? [],
    isAvailable: true,
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });

  const sideNames = [
    "Aloo Dum",
    "Butter Chicken",
    "Chana Masala",
    "Chicken Bharta",
    "Chicken Kasha",
    "Dal Makhani",
    "Kadai Paneer",
    "Malai Kofta",
    "Matar Paneer",
    "Mutton Kasha",
    "Palak Paneer",
    "Paneer Butter Masala",
    "Shahi Paneer",
  ];

  const items: MenuItemDto[] = [
    ...sideNames.map((name, i) =>
      mkItem(i + 1, catSides.id, name, 100 + i * 10, {
        dietaryTag: name.includes("Chicken") || name.includes("Mutton") ? "non_veg" : "veg",
      })
    ),
    mkItem(101, catRolls.id, "Chicken Roll", 90, { searchAliases: ["chicken roll"] }),
    mkItem(102, catBreads.id, "Naan", 40, {
      dietaryTag: "veg",
      nameHi: "नान",
      nameBn: "নান",
      searchAliases: ["naan"],
    }),
  ];

  const toPublic = (m: MenuItemDto): PublicMenuItemDto => ({
    id: m.id,
    restaurantId: m.restaurantId,
    categoryId: m.categoryId,
    nameEn: m.nameEn,
    nameHi: m.nameHi,
    nameBn: m.nameBn,
    descriptionEn: m.descriptionEn,
    descriptionHi: m.descriptionHi,
    descriptionBn: m.descriptionBn,
    pricePaise: m.pricePaise,
    prepMinutes: m.prepMinutes,
    dietaryTag: m.dietaryTag,
    verifiedAllergenTags: [],
    allergenVerified: false,
    searchAliases: m.searchAliases,
  });

  return { categories, items, sideNames, publicItems: items.map(toPublic), toPublic };
}

function createTestService(adapter?: AiOrderingModelAdapter, pool?: unknown) {
  const menu = makeMenuWith13Sides();
  const proposals: CartProposalDto[] = [];
  const searchQueries: string[] = [];

  const menuService = {
    getPublicMenu: async () => ({
      restaurantId: REST_ID,
      categories: menu.categories,
      items: menu.publicItems,
    }),
    searchPublicMenu: async (_opts: unknown, query: string) => {
      searchQueries.push(query);
      return {
        restaurantId: REST_ID,
        query,
        items: searchAvailableMenuItems(menu.items, query, [], menu.categories).map(
          menu.toPublic
        ),
      };
    },
  };

  const cartsService = {
    createProposal: async (
      _r: string,
      _s: string,
      input: {
        baseCartVersion: number;
        operations: Array<{ menuItemId: string; quantity?: number }>;
      }
    ) => {
      const p: CartProposalDto = {
        id: `prop-${proposals.length + 1}`,
        tableSessionId: SESSION_ID,
        baseCartVersion: input.baseCartVersion,
        operations: input.operations as CartProposalDto["operations"],
        summaryLines: input.operations.map((op) => `${op.quantity ?? 1}x ${op.menuItemId}`),
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        appliedAt: null,
      };
      proposals.push(p);
      return p;
    },
  };

  const service = new AiOrderingService(
    menuService as never,
    cartsService as never,
    adapter ?? new DummyBenchmarkAiAdapter(),
    undefined,
    pool ? { pool: pool as never } : {}
  );

  return { service, menu, proposals, searchQueries };
}

test("isGreeting and isShowMore match whole message across EN, Hinglish, HI, BN and ignore orders", () => {
  // Greetings
  for (const g of [
    "hello",
    "Hello!!",
    "hi, how are you?",
    "Good Morning!",
    "hello kia haal",
    "namaste kaise ho",
    "kya haal hai?",
    "नमस्ते!",
    "क्या हाल है?",
    "নমস্কার",
    "কেমন আছেন?",
    "kemon acho",
  ]) {
    assert.equal(isGreeting(g), true, `Expected greeting: ${g}`);
  }

  // Not greetings (orders or menu requests)
  for (const nonG of [
    "hello 2 chicken roll dena",
    "hi paneer tikka",
    "hello menu dikhao",
    "2 chicken roll",
  ]) {
    assert.equal(isGreeting(nonG), false, `Expected non-greeting: ${nonG}`);
  }

  // Show more
  for (const m of [
    "more",
    "Show more!",
    "next page",
    "aur dikhao",
    "aur dikhao?",
    "baki dikhao",
    "और दिखाओ",
    "আরও দেখাও",
    "aro dekhao",
  ]) {
    assert.equal(isShowMore(m), true, `Expected show-more: ${m}`);
  }

  // Not show more (orders)
  for (const nonM of [
    "aur ek naan",
    "aur 2 chicken roll",
    "more paneer tikka",
    "side dishes dikhao",
  ]) {
    assert.equal(isShowMore(nonM), false, `Expected non-show-more: ${nonM}`);
  }
});

test("Bug 1: 'hello kia haal' replies with greeting and categories, not 'nahi hai', and respects AI off switch", async () => {
  const { service } = createTestService();
  const res = await service.handleChat(REST_ID, SESSION_ID, {
    message: "hello kia haal",
    language: "hinglish",
    baseCartVersion: 0,
  });

  assert.equal(res.intent, "menu_query");
  assert.equal(res.proposal, null);
  assert.equal(res.fallbackToTapMenu, false);
  assert.ok(!res.reply.toLowerCase().includes("nahi hai"), res.reply);
  assert.ok(res.reply.includes("Side Dishes"), res.reply);
  assert.ok(res.reply.includes("Rolls"), res.reply);

  // Greeting directly through adapter reports uncertain=false
  const adapterOut = await new DummyBenchmarkAiAdapter().generateResponse({
    language: "hinglish",
    userMessage: "hello kia haal",
    retrievedMenuItems: [],
    availableCategories: ["Side Dishes", "Rolls"],
  });
  assert.equal(adapterOut.uncertain, false);
  assert.equal(adapterOut.intent, "menu_query");

  // AI off switch still blocks greetings (no short-circuit in AiOrderingService)
  const disabledPool = {
    connect: async () => ({
      query: async (sql: string) => {
        if (sql.includes("SELECT ai_chat_enabled")) {
          return { rows: [{ ai_chat_enabled: false, timezone: "Asia/Kolkata" }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
      release: () => {},
    }),
    query: async () => ({ rows: [], rowCount: 0 }),
  };
  const { service: disabledSvc } = createTestService(undefined, disabledPool);
  const offRes = await disabledSvc.handleChat(REST_ID, SESSION_ID, {
    message: "hello kia haal",
    language: "hinglish",
    baseCartVersion: 0,
  });
  assert.equal(offRes.intent, "uncertain");
  assert.equal(offRes.fallbackToTapMenu, true);
  assert.ok(offRes.reply.includes("AI chat off"));
});

test("Order examples 'hello 2 chicken roll dena' and 'aur ek naan' are still handled as orders", async () => {
  const { service, proposals } = createTestService();

  const rollRes = await service.handleChat(REST_ID, `${SESSION_ID}-roll`, {
    message: "hello 2 chicken roll dena",
    language: "hinglish",
    baseCartVersion: 0,
  });
  assert.equal(rollRes.intent, "propose_cart");
  assert.ok(rollRes.proposal !== null);
  assert.equal(rollRes.proposal?.operations[0]?.quantity, 2);
  assert.ok(rollRes.reply.includes("Chicken Roll"), rollRes.reply);

  const naanRes = await service.handleChat(REST_ID, `${SESSION_ID}-naan`, {
    message: "aur ek naan",
    language: "hinglish",
    baseCartVersion: 0,
    history: [
      { role: "user", content: "side dishes dikhao" },
      { role: "assistant", content: "Yeh options available hain: ..." },
    ],
  });
  assert.equal(naanRes.intent, "menu_query");
  assert.equal(proposals.length, 1);
  assert.ok(naanRes.reply.includes("Naan"), naanRes.reply);
  assert.ok(!naanRes.reply.includes("aur items nahi"), naanRes.reply);
});

test("Bug 2: Paging through 13 side dishes with 'aur dikhao' and handling trimmed history", async () => {
  const { service, menu, proposals } = createTestService();
  const history: AiChatHistoryTurn[] = [];

  // Page 1: "side dishes dikhao" -> items 0..5 (6 items, 7 more)
  const p1 = await service.handleChat(REST_ID, `${SESSION_ID}-page`, {
    message: "side dishes dikhao",
    language: "hinglish",
    baseCartVersion: 0,
    history,
  });
  assert.equal(p1.intent, "menu_query");
  assert.equal(p1.proposal, null);
  assert.ok(!p1.reply.toLowerCase().includes("nahi hai"), p1.reply);
  for (const name of menu.sideNames.slice(0, 6)) {
    assert.ok(p1.reply.includes(name), `Page 1 missing ${name}: ${p1.reply}`);
  }
  assert.ok(!p1.reply.includes(menu.sideNames[6]!), p1.reply);
  assert.ok(p1.reply.includes("and 7 more"), p1.reply);
  history.push({ role: "user", content: "side dishes dikhao" });
  history.push({ role: "assistant", content: p1.reply });

  // Page 2: "aur dikhao" -> items 6..11 (6 items, 1 more), no proposal
  const p2 = await service.handleChat(REST_ID, `${SESSION_ID}-page`, {
    message: "aur dikhao",
    language: "hinglish",
    baseCartVersion: 0,
    history,
  });
  assert.equal(p2.intent, "menu_query");
  assert.equal(p2.proposal, null);
  assert.ok(!p2.reply.toLowerCase().includes("nahi hai"), p2.reply);
  for (const name of menu.sideNames.slice(6, 12)) {
    assert.ok(p2.reply.includes(name), `Page 2 missing ${name}: ${p2.reply}`);
  }
  assert.ok(!p2.reply.includes(menu.sideNames[0]!), p2.reply);
  assert.ok(p2.reply.includes("and 1 more"), p2.reply);
  history.push({ role: "user", content: "aur dikhao" });
  history.push({ role: "assistant", content: p2.reply });

  // Page 3: "aur dikhao" -> item 12 (13th item), no proposal
  const p3 = await service.handleChat(REST_ID, `${SESSION_ID}-page`, {
    message: "aur dikhao",
    language: "hinglish",
    baseCartVersion: 0,
    history,
  });
  assert.equal(p3.intent, "menu_query");
  assert.equal(p3.proposal, null);
  assert.ok(p3.reply.includes(menu.sideNames[12]!), p3.reply);
  assert.ok(!p3.reply.includes(menu.sideNames[11]!), p3.reply);
  assert.ok(!p3.reply.includes("more"), p3.reply);
  history.push({ role: "user", content: "aur dikhao" });
  history.push({ role: "assistant", content: p3.reply });

  // Page 4: "aur dikhao" (history still has original request at index 0 of 6) -> no more items
  const p4 = await service.handleChat(REST_ID, `${SESSION_ID}-page`, {
    message: "aur dikhao",
    language: "hinglish",
    baseCartVersion: 0,
    history,
  });
  assert.equal(p4.intent, "menu_query");
  assert.equal(p4.proposal, null);
  assert.ok(p4.reply.includes("aur items nahi"), p4.reply);
  history.push({ role: "user", content: "aur dikhao" });
  history.push({ role: "assistant", content: p4.reply });

  // Page 5: original request dropped out of last 6 turns -> asks which category instead of guessing
  const trimmedHistory = history.slice(-6);
  assert.deepEqual(resolveShowMoreContext(trimmedHistory), {
    originalQuery: null,
    pagesAlreadyShown: 0,
  });
  const p5 = await service.handleChat(REST_ID, `${SESSION_ID}-page`, {
    message: "aur dikhao",
    language: "hinglish",
    baseCartVersion: 0,
    history: trimmedHistory,
  });
  assert.equal(p5.intent, "menu_query");
  assert.equal(p5.proposal, null);
  assert.ok(p5.reply.toLowerCase().includes("category"), p5.reply);
  assert.ok(p5.reply.includes("Side Dishes"), p5.reply);

  assert.equal(proposals.length, 0);
});

test("Single-item reply localizes 'Would you like to add it?' in all 4 languages", async () => {
  const { service } = createTestService();

  const cases = [
    { language: "en" as const, expected: "Would you like to add it?" },
    { language: "hinglish" as const, expected: "Kya aap ise add karna chahenge?" },
    { language: "hi" as const, expected: "क्या आप इसे जोड़ना चाहेंगे?" },
    { language: "bn" as const, expected: "আপনি কি এটি যোগ করতে চান?" },
  ];

  for (const c of cases) {
    const res = await service.handleChat(REST_ID, `${SESSION_ID}-single-${c.language}`, {
      message: "naan",
      language: c.language,
      baseCartVersion: 0,
    });
    assert.equal(res.intent, "menu_query");
    assert.ok(res.reply.includes(c.expected), `${c.language}: ${res.reply}`);
    if (c.language !== "en") {
      assert.ok(!res.reply.includes("Would you like to add it?"), `${c.language}: ${res.reply}`);
    }
  }
});

test("Sarvam receives search results for the original request on 'aur dikhao'", async () => {
  let seenItems: PublicMenuItemDto[] = [];
  const sarvamStub: AiOrderingModelAdapter = {
    providerName: "sarvam",
    generateResponse: async (input) => {
      seenItems = input.retrievedMenuItems;
      return {
        intent: "menu_query",
        reply: "More side dishes listed.",
        candidates: [],
        allergyMentioned: false,
        uncertain: false,
      };
    },
  };

  const { service, searchQueries } = createTestService(sarvamStub);
  await service.handleChat(REST_ID, `${SESSION_ID}-sarvam`, {
    message: "aur dikhao",
    language: "hinglish",
    baseCartVersion: 0,
    history: [
      { role: "user", content: "side dishes dikhao" },
      { role: "assistant", content: "Yeh options available hain: ..." },
    ],
  });

  assert.deepEqual(searchQueries, ["side dishes dikhao"]);
  assert.equal(seenItems.length, 13);
});

test("Allergy detection and table allergy hold run before greetings ('hi, I have a peanut allergy')", async () => {
  assert.equal(isGreeting("hi, I have a peanut allergy"), false);

  // 1. DummyBenchmarkAiAdapter returns allergy_question, never a greeting
  const adapterOut = await new DummyBenchmarkAiAdapter().generateResponse({
    language: "en",
    userMessage: "hi, I have a peanut allergy",
    retrievedMenuItems: [],
    availableCategories: ["Side Dishes", "Rolls"],
  });
  assert.equal(adapterOut.intent, "allergy_question");
  assert.equal(adapterOut.allergyMentioned, true);
  assert.ok(!adapterOut.reply.includes("Hello! What would you like to order"), adapterOut.reply);

  // 2. AiOrderingService sets table allergy hold BEFORE checking greetings or calling the model
  let holdSet = false;
  let modelCalled = false;
  const mockPool = {
    connect: async () => ({
      query: async (sql: string) => {
        if (sql.includes("UPDATE table_sessions") && sql.includes("SET allergy_hold = true")) {
          holdSet = true;
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes("SELECT id, table_id FROM table_sessions")) {
          return { rows: [{ id: SESSION_ID, table_id: "table-1" }], rowCount: 1 };
        }
        if (sql.includes("FROM orders")) {
          return { rows: [{ cnt: "0" }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
      release: () => {},
    }),
    query: async () => ({ rows: [], rowCount: 0 }),
  };

  const spyAdapter: AiOrderingModelAdapter = {
    providerName: "spy",
    generateResponse: async () => {
      modelCalled = true;
      throw new Error("Model must not be called when allergy keyword is detected");
    },
  };

  const { service } = createTestService(spyAdapter, mockPool);
  const res = await service.handleChat(REST_ID, SESSION_ID, {
    message: "hi, I have a peanut allergy",
    language: "en",
    baseCartVersion: 0,
  });
  assert.equal(res.intent, "allergy_question");
  assert.equal(holdSet, true);
  assert.equal(modelCalled, false);
  assert.ok(res.reply.toLowerCase().includes("allergy hold"), res.reply);
});

test("'show more' preserves earlier dietary filter (veg side dishes)", async () => {
  const { service } = createTestService();
  const history: AiChatHistoryTurn[] = [
    { role: "user", content: "veg side dishes dikhao" },
    { role: "assistant", content: "Yeh options available hain: ..." },
  ];

  const page2 = await service.handleChat(REST_ID, `${SESSION_ID}-veg-more`, {
    message: "aur dikhao",
    language: "hinglish",
    baseCartVersion: 0,
    history,
  });

  assert.equal(page2.intent, "menu_query");
  assert.equal(page2.proposal, null);
  assert.ok(!page2.reply.includes("Chicken"), `Expected only veg items: ${page2.reply}`);
  assert.ok(!page2.reply.includes("Mutton"), `Expected only veg items: ${page2.reply}`);
});
