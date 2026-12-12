import test from "node:test";
import assert from "node:assert/strict";
import type { PublicMenuItemDto } from "@restaurant/shared";
import { loadApiConfig } from "../../config/env.js";
import { CartServiceError, CartsService } from "../carts/carts.service.js";
import { KitchenService, KitchenServiceError } from "../kitchen/kitchen.service.js";
import { OrderServiceError, OrdersService } from "../orders/orders.service.js";
import { TableSessionsService } from "../tables/table-sessions.service.js";
import { AiOrderingService } from "./ai-ordering.service.js";
import { containsAllergyMention } from "./allergy-detector.js";
import { verifyProposalAgainstMessage } from "./proposal-verifier.js";
import {
  SarvamAiAdapter,
  sanitizeChatHistory,
  validateWaiterModelJson,
} from "./sarvam-adapter.js";
import { createSarvamChatClient, SarvamClientError } from "./sarvam-client.js";
import {
  WAITER_SYSTEM_PROMPT_VERSION,
  buildWaiterSystemPrompt,
} from "./waiter-system-prompt.js";

const REST_ID = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "22222222-2222-4222-8222-222222222222";
const TABLE_ID = "44444444-4444-4444-8444-444444444441";
const WAITER_ID = "55555555-5555-4555-8555-555555555551";
const ITEM_PANEER = "33333333-3333-4333-8333-333333333331";

const SAMPLE_MENU: PublicMenuItemDto[] = [
  {
    id: ITEM_PANEER,
    restaurantId: REST_ID,
    categoryId: "cat-1",
    nameEn: "Paneer Tikka",
    nameHi: "पनीर टिक्का",
    nameBn: "পনির টিক্কা",
    descriptionEn: "Char-grilled cottage cheese",
    descriptionHi: null,
    descriptionBn: null,
    pricePaise: 25000,
    prepMinutes: 15,
    dietaryTag: "veg",
    verifiedAllergenTags: ["dairy"],
    allergenVerified: true,
    searchAliases: ["paneer", "tikka"],
  },
];

test("loadApiConfig defaults AI_PROVIDER to dummy and accepts sarvam", () => {
  const baseEnv = {
    APP_ENV: "test",
    PROTOTYPE_DATA_MODE: "dummy",
    PAYMENT_MODE: "test_only",
  };
  assert.equal(loadApiConfig(baseEnv).aiProvider, "dummy");
  assert.equal(loadApiConfig({ ...baseEnv, AI_PROVIDER: "sarvam" }).aiProvider, "sarvam");
  assert.throws(() => loadApiConfig({ ...baseEnv, AI_PROVIDER: "openai" }), /Unsupported AI_PROVIDER/);
});

test("buildWaiterSystemPrompt puts fixed rules first and menu last with short codes", () => {
  assert.equal(WAITER_SYSTEM_PROMPT_VERSION, "v4");
  const prompt = buildWaiterSystemPrompt(SAMPLE_MENU);
  const rulesIdx = prompt.indexOf("STRICT RULES:");
  const menuIdx = prompt.indexOf("MENU JSON:");
  assert.ok(rulesIdx >= 0 && menuIdx > rulesIdx);
  assert.ok(prompt.includes('"code":"M1"'));
  assert.equal(prompt.includes(ITEM_PANEER), false);
});

test("sanitizeChatHistory keeps last 6 user/assistant turns and caps length", () => {
  const history = [
    { role: "system" as unknown as "user", content: "hack" },
    ...Array.from({ length: 8 }, (_, idx) => ({
      role: (idx % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      content: `turn-${idx}-` + "x".repeat(500),
    })),
  ];
  const sanitized = sanitizeChatHistory(history);
  assert.equal(sanitized.length, 6);
  assert.equal(sanitized[0]!.content?.startsWith("turn-2-"), true);
  assert.equal(sanitized[0]!.content?.length, 400);
});

test("validateWaiterModelJson falls back safely on truncated or invalid output", () => {
  const truncated = validateWaiterModelJson('{"intent":"propose_cart","reply":"ok"', "length", "hi");
  assert.equal(truncated.uncertain, true);
  assert.equal(truncated.intent, "uncertain");
  assert.deepEqual(truncated.candidates, []);

  const malformed = validateWaiterModelJson("not json", "stop", "bn");
  assert.equal(malformed.uncertain, true);
  assert.equal(malformed.intent, "uncertain");

  const valid = validateWaiterModelJson(
    JSON.stringify({
      intent: "propose_cart",
      reply: "Adding 2x Paneer Tikka.",
      candidates: [{ menuItemId: ITEM_PANEER, quantity: 2 }],
      mentionedItemCodes: ["M1"],
      allergyMentioned: false,
      uncertain: false,
    }),
    "stop",
    "en"
  );
  assert.equal(valid.intent, "propose_cart");
  assert.equal(valid.candidates.length, 1);
  assert.equal(valid.candidates[0]!.quantity, 2);
});

test("SarvamAiAdapter supports two-turn order with history and json_schema", async () => {
  let seenMessagesCount = 0;
  let seenSchemaName = "";
  const adapter = new SarvamAiAdapter({
    sendChatCompletion: async (input) => {
      seenMessagesCount = input.messages.length;
      seenSchemaName =
        input.responseFormat?.type === "json_schema"
          ? input.responseFormat.json_schema.name
          : "";
      return {
        status: 200,
        latencyMs: 50,
        finishReason: "stop",
        usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
        message: {
          role: "assistant",
          content: JSON.stringify({
            intent: "propose_cart",
            reply: "Model sentence that backend should replace.",
            candidates: [{ menuItemId: "M1", quantity: 2 }],
            mentionedItemCodes: ["M1"],
            allergyMentioned: false,
            uncertain: false,
          }),
        },
      };
    },
  });

  const out = await adapter.generateResponse({
    language: "hinglish",
    userMessage: "2 plate kar do",
    history: [
      { role: "user", content: "Paneer tikka chahiye" },
      { role: "assistant", content: "Kitni plates chahiye?" },
    ],
    retrievedMenuItems: SAMPLE_MENU,
  });

  assert.equal(seenMessagesCount, 4); // system + 2 history + current user
  assert.equal(seenSchemaName, "waiter_ai_output");
  assert.equal(out.intent, "propose_cart");
  assert.equal(out.candidates[0]!.menuItemId, ITEM_PANEER);
  assert.equal(out.candidates[0]!.quantity, 2);
  assert.match(out.reply, /2x Paneer Tikka/);
  assert.match(out.reply, /Kya main aapke cart mein/);
});

test("SarvamAiAdapter rejects unknown short item codes", async () => {
  const adapter = new SarvamAiAdapter({
    sendChatCompletion: async () => ({
      status: 200,
      latencyMs: 20,
      finishReason: "stop",
      usage: { promptTokens: 5, completionTokens: 5, totalTokens: 10 },
      message: {
        role: "assistant",
        content: JSON.stringify({
          intent: "propose_cart",
          reply: "Adding unknown item",
          candidates: [{ menuItemId: "M999", quantity: 1 }],
          mentionedItemCodes: ["M999"],
          allergyMentioned: false,
          uncertain: false,
        }),
      },
    }),
  });

  const out = await adapter.generateResponse({
    language: "en",
    userMessage: "Add M999",
    retrievedMenuItems: SAMPLE_MENU,
  });
  assert.equal(out.intent, "uncertain");
  assert.equal(out.uncertain, true);
  assert.deepEqual(out.candidates, []);
});

test("sarvam-client enforces totalTimeoutMs across retries", async () => {
  let attempts = 0;
  const client = createSarvamChatClient({
    apiKey: "test-key",
    totalTimeoutMs: 40,
    baseBackoffMs: 60,
    logger: { info: () => {}, warn: () => {} },
    fetchImpl: async () => {
      attempts += 1;
      return new Response("busy", { status: 503 });
    },
  });

  await assert.rejects(
    () => client.sendChatCompletion({ messages: [{ role: "user", content: "Hi" }] }),
    (err: unknown) => err instanceof SarvamClientError && err.code === "TIMEOUT"
  );
  assert.equal(attempts, 1);
});

test("containsAllergyMention detects English, Hindi, Hinglish, and Bengali (native & Roman)", () => {
  assert.equal(containsAllergyMention("I have a peanut allergy"), true);
  assert.equal(containsAllergyMention("मुझे मूंगफली से एलर्जी है"), true);
  assert.equal(containsAllergyMention("Mujhe kaju aur badam se elergy hai"), true);
  assert.equal(containsAllergyMention("আমার চিনাবাদামে অ্যালার্জি আছে"), true);
  assert.equal(containsAllergyMention("Amar chingri te elerji ache"), true);
  assert.equal(containsAllergyMention("2 plate paneer tikka please"), false);
});

test("AiOrderingService sets session allergy hold even when model times out, and re-sets after clear", async () => {
  let sessionHeld = false;
  let openWaiterReqExists = false;
  let waiterNotifyCount = 0;
  const sqlLog: string[] = [];

  const fakePool = {
    connect: async () => ({
      query: async (sql: string) => {
        sqlLog.push(sql);
        if (sql.includes("FROM table_sessions WHERE id = $1 FOR UPDATE")) {
          return { rows: [{ id: SESSION_ID, table_id: TABLE_ID }], rowCount: 1 };
        }
        if (sql.includes("SET allergy_hold = true")) {
          sessionHeld = true;
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes("FROM service_requests")) {
          return { rows: openWaiterReqExists ? [{ id: "req-1" }] : [], rowCount: openWaiterReqExists ? 1 : 0 };
        }
        return { rows: [], rowCount: 0 };
      },
      release: () => {},
    }),
    query: async () => ({ rows: [], rowCount: 0 }),
  };

  const service = new AiOrderingService(
    {
      getPublicMenu: async () => ({ restaurantId: REST_ID, categories: [], items: SAMPLE_MENU }),
      searchPublicMenu: async () => ({ restaurantId: REST_ID, query: "", items: SAMPLE_MENU }),
    } as never,
    { createProposal: async () => { throw new Error("Must not create proposal on allergy"); } } as never,
    {
      providerName: "timeout_adapter",
      generateResponse: async () => new Promise(() => {}),
    },
    undefined,
    {
      pool: fakePool as never,
      serviceRequests: {
        createRequest: async () => {
          waiterNotifyCount += 1;
          openWaiterReqExists = true;
          return {} as never;
        },
      },
      modelTimeoutMs: 20,
    }
  );

  // First mention: sets hold and notifies waiter even though model timed out
  const res1 = await service.handleChat(REST_ID, SESSION_ID, {
    message: "I am allergic to peanuts",
    language: "en",
    baseCartVersion: 0,
  });
  assert.equal(res1.intent, "allergy_question");
  assert.equal(res1.proposal, null);
  assert.ok(res1.allergyNotice);
  assert.equal(sessionHeld, true);
  assert.equal(waiterNotifyCount, 1);

  // Repeat mention while call_waiter is already open: still sets hold, no duplicate call_waiter
  sessionHeld = false; // simulate cleared by waiter
  const res2 = await service.handleChat(REST_ID, SESSION_ID, {
    message: "Actually also kaju elergy",
    language: "hinglish",
    baseCartVersion: 0,
  });
  assert.equal(res2.intent, "allergy_question");
  assert.equal(sessionHeld, true);
  assert.equal(waiterNotifyCount, 1);

  // Never logs or stores allergy text
  assert.equal(sqlLog.join(" ").includes("peanut"), false);
  assert.equal(sqlLog.join(" ").includes("kaju"), false);
});

test("AiOrderingService creates no proposal and tells guest to call waiter if saving hold fails", async () => {
  let proposalCalled = false;
  const failingPool = {
    connect: async () => ({
      query: async (sql: string) => {
        if (sql.includes("SET allergy_hold = true")) {
          throw new Error("DB write failed");
        }
        if (sql.includes("SELECT id FROM table_sessions")) {
          return { rows: [{ id: SESSION_ID }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
      release: () => {},
    }),
    query: async () => ({ rows: [], rowCount: 0 }),
  };

  const service = new AiOrderingService(
    {
      getPublicMenu: async () => ({ restaurantId: REST_ID, categories: [], items: SAMPLE_MENU }),
      searchPublicMenu: async () => ({ restaurantId: REST_ID, query: "", items: SAMPLE_MENU }),
    } as never,
    {
      createProposal: async () => {
        proposalCalled = true;
        return {} as never;
      },
    } as never,
    {
      providerName: "ok_adapter",
      generateResponse: async () => ({
        intent: "propose_cart",
        reply: "Adding paneer",
        candidates: [{ menuItemId: ITEM_PANEER, quantity: 1 }],
        allergyMentioned: false,
        uncertain: false,
      }),
    },
    undefined,
    { pool: failingPool as never }
  );

  const res = await service.handleChat(REST_ID, SESSION_ID, {
    message: "Paneer tikka without nuts, I have nut allergy",
    language: "en",
    baseCartVersion: 0,
  });
  assert.equal(proposalCalled, false);
  assert.equal(res.proposal, null);
  assert.equal(res.fallbackToTapMenu, true);
  assert.match(res.reply, /waiter/i);
});

test("CartsService and OrdersService block submit, proposals, and accept while session held; waiter can edit & clear", async () => {
  const heldPool = {
    connect: async () => ({
      query: async (sql: string) => {
        if (sql.includes("SELECT allergy_hold FROM table_sessions WHERE id = $1 FOR UPDATE")) {
          return { rows: [{ allergy_hold: true }], rowCount: 1 };
        }
        if (sql.includes("FROM orders o") && sql.includes("FOR UPDATE OF o")) {
          return {
            rows: [
              {
                id: "ord-1",
                restaurant_id: REST_ID,
                table_session_id: SESSION_ID,
                cart_id: null,
                cart_version: null,
                status: "Sent",
                allergy_hold: false,
                allergy_checked_by: null,
                allergy_checked_at: null,
                cancel_reason: null,
                subtotal_paise: 25000,
                tax_paise: 1250,
                total_paise: 26250,
                created_at: new Date(),
                table_id: TABLE_ID,
                table_number: "T1",
                assigned_waiter_id: WAITER_ID,
                session_allergy_hold: true,
                allergy_details: null,
              },
            ],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      },
      release: () => {},
    }),
    query: async () => ({ rows: [], rowCount: 0 }),
  };

  const cartsService = new CartsService(heldPool as never, {} as never);
  await assert.rejects(
    () => cartsService.submitCart(REST_ID, SESSION_ID, { expectedVersion: 1, idempotencyKey: "k1" }),
    (err: unknown) => err instanceof CartServiceError && err.code === "ALLERGY_HOLD_ACTIVE"
  );
  await assert.rejects(
    () =>
      cartsService.createProposal(REST_ID, SESSION_ID, {
        baseCartVersion: 1,
        operations: [{ op: "add", menuItemId: ITEM_PANEER, quantity: 1 }],
      }),
    (err: unknown) => err instanceof CartServiceError && err.code === "ALLERGY_HOLD_ACTIVE"
  );
  await assert.rejects(
    () => cartsService.applyProposal(REST_ID, SESSION_ID, { proposalId: "prop-1", expectedVersion: 1 }),
    (err: unknown) => err instanceof CartServiceError && err.code === "ALLERGY_HOLD_ACTIVE"
  );

  const ordersService = new OrdersService(heldPool as never, {} as never);
  await assert.rejects(
    () => ordersService.acceptOrder(REST_ID, WAITER_ID, "ord-1"),
    (err: unknown) => err instanceof OrderServiceError && err.code === "ALLERGY_HOLD_ACTIVE"
  );

  // Staff clearAllergyHold clears flag and writes audit event
  let cleared = false;
  let audited = false;
  const clearPool = {
    connect: async () => ({
      query: async (sql: string) => {
        if (sql.includes("SELECT id FROM table_sessions")) {
          return { rows: [{ id: SESSION_ID }], rowCount: 1 };
        }
        if (sql.includes("SET allergy_hold = false")) {
          cleared = true;
          return {
            rows: [
              {
                id: SESSION_ID,
                restaurant_id: REST_ID,
                table_id: TABLE_ID,
                join_code: "1234",
                status: "active",
                primary_diner_id: null,
                controller_token_hash: null,
                controller_revoked_at: null,
                control_claim_expires_at: null,
                join_locked_at: null,
                join_alert_acknowledged_at: null,
                join_alert_acknowledged_by: null,
                allergy_hold: false,
                allergy_hold_set_at: new Date(),
                allergy_hold_cleared_at: new Date(),
                opened_at: new Date(),
                closed_at: null,
              },
            ],
            rowCount: 1,
          };
        }
        if (sql.includes("table_session.allergy_hold_cleared")) {
          audited = true;
        }
        return { rows: [], rowCount: 0 };
      },
      release: () => {},
    }),
    query: async () => ({ rows: [], rowCount: 0 }),
  };
  const tableService = new TableSessionsService(clearPool as never, "test-secret");
  const sessionDto = await tableService.clearAllergyHold(REST_ID, WAITER_ID, TABLE_ID);
  assert.equal(cleared, true);
  assert.equal(audited, true);
  assert.equal(sessionDto.allergyHold, false);
});

test("verifyProposalAgainstMessage catches longer-variant mismatch, language-aware 'do', and missed items", () => {
  const ITEM_JEERA = "33333333-3333-4333-8333-000000000034";
  const ITEM_JAIN_JEERA = "33333333-3333-4333-8333-000000000064";
  const ITEM_DAL = "33333333-3333-4333-8333-000000000018";

  const items: PublicMenuItemDto[] = [
    {
      ...SAMPLE_MENU[0]!,
      id: ITEM_JEERA,
      nameEn: "Jeera Rice",
      nameHi: "जीरा राइस",
      nameBn: "জিরা রাইস",
      searchAliases: [],
    },
    {
      ...SAMPLE_MENU[0]!,
      id: ITEM_JAIN_JEERA,
      nameEn: "Jain Jeera Rice",
      nameHi: "जैन जीरा राइस",
      nameBn: "জৈন জিরা রাইস",
      searchAliases: [],
    },
    {
      ...SAMPLE_MENU[0]!,
      id: ITEM_DAL,
      nameEn: "Dal Tadka",
      nameHi: "दाल तड़का",
      nameBn: "ডাল তড়কা",
      searchAliases: [],
    },
  ];

  // Exact name "Jeera Rice" must beat longer variant "Jain Jeera Rice"
  const v1 = verifyProposalAgainstMessage(
    "1 Jeera Rice please",
    "en",
    [{ op: "add", menuItemId: ITEM_JAIN_JEERA, quantity: 1 }],
    items
  );
  assert.equal(v1.ok, false);
  assert.equal(v1.reason, "longer_variant_mismatch");

  // When guest explicitly says "Jain", Jain Jeera Rice is allowed
  const v2 = verifyProposalAgainstMessage(
    "1 Jain Jeera Rice please",
    "en",
    [{ op: "add", menuItemId: ITEM_JAIN_JEERA, quantity: 1 }],
    items
  );
  assert.equal(v2.ok, true);

  // "Do" in Hinglish = 2, so qty=1 disagrees
  const v3 = verifyProposalAgainstMessage(
    "Do plate Dal Tadka kar do",
    "hinglish",
    [{ op: "add", menuItemId: ITEM_DAL, quantity: 1 }],
    items
  );
  assert.equal(v3.ok, false);
  assert.equal(v3.reason, "quantity_mismatch");

  // "Do" in English is a normal verb, NOT 2
  const v4 = verifyProposalAgainstMessage(
    "Do add 1 Dal Tadka please",
    "en",
    [{ op: "add", menuItemId: ITEM_DAL, quantity: 1 }],
    items
  );
  assert.equal(v4.ok, true);
});

test("AiOrderingService sets allergy hold BEFORE menu lookup/model call and alerts waiter on accepted order", async () => {
  const callOrder: string[] = [];
  let acceptedAlertAudited = false;
  let waiterAlerted = false;

  const fakePool = {
    connect: async () => ({
      query: async (sql: string) => {
        if (sql.includes("FROM table_sessions WHERE id = $1 FOR UPDATE")) {
          callOrder.push("db_lock_session");
          return { rows: [{ id: SESSION_ID, table_id: TABLE_ID }], rowCount: 1 };
        }
        if (sql.includes("SET allergy_hold = true")) {
          callOrder.push("db_set_hold");
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes("FROM orders")) {
          return { rows: [{ id: "ord-accepted" }], rowCount: 1 };
        }
        if (sql.includes("allergy_hold_accepted_order_alert")) {
          acceptedAlertAudited = true;
          return { rows: [], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
      release: () => {},
    }),
    query: async () => ({ rows: [], rowCount: 0 }),
  };

  const service = new AiOrderingService(
    {
      getPublicMenu: async () => {
        callOrder.push("menu_lookup");
        return { restaurantId: REST_ID, categories: [], items: SAMPLE_MENU };
      },
      searchPublicMenu: async () => ({ restaurantId: REST_ID, query: "", items: SAMPLE_MENU }),
    } as never,
    { createProposal: async () => { throw new Error("No proposal"); } } as never,
    {
      providerName: "should_not_run",
      generateResponse: async () => {
        callOrder.push("model_call");
        throw new Error("Should not call model on keyword match");
      },
    },
    undefined,
    {
      pool: fakePool as never,
      serviceRequests: {
        createRequest: async () => {
          waiterAlerted = true;
          return {} as never;
        },
      },
    }
  );

  const res = await service.handleChat(REST_ID, SESSION_ID, {
    message: "Actually I have a peanut allergy",
    language: "en",
    baseCartVersion: 1,
  });

  assert.equal(res.intent, "allergy_question");
  assert.equal(res.proposal, null);
  assert.deepEqual(callOrder, ["db_lock_session", "db_set_hold"]);
  assert.equal(acceptedAlertAudited, true);
  assert.equal(waiterAlerted, true);
});

test("End-to-end multi-turn clarifying follow-ups ('2', 'do plate', 'the plain one') and topic change isolation", async () => {
  const ITEM_BUTTER_NAAN = "33333333-3333-4333-8333-000000000009";
  const ITEM_PLAIN_NAAN = "33333333-3333-4333-8333-000000000011";
  const multiMenu: PublicMenuItemDto[] = [
    ...SAMPLE_MENU,
    {
      ...SAMPLE_MENU[0]!,
      id: ITEM_BUTTER_NAAN,
      nameEn: "Butter Naan",
      nameHi: "बटर नान",
      nameBn: "বাটার নান",
      pricePaise: 6000,
      searchAliases: ["naan"],
    },
    {
      ...SAMPLE_MENU[0]!,
      id: ITEM_PLAIN_NAAN,
      nameEn: "Plain Naan",
      nameHi: "प्लेन नान",
      nameBn: "প্লেন নান",
      pricePaise: 4500,
      searchAliases: ["naan"],
    },
  ];

  const createdProposals: Array<{ menuItemId: string; quantity: number }> = [];
  const fakeCarts = {
    createProposal: async (
      _r: string,
      _s: string,
      input: { baseCartVersion: number; operations: Array<{ menuItemId: string; quantity?: number }> }
    ) => {
      const op = input.operations[0]!;
      createdProposals.push({ menuItemId: op.menuItemId, quantity: op.quantity ?? 1 });
      return {
        id: `prop-${createdProposals.length}`,
        tableSessionId: SESSION_ID,
        baseCartVersion: input.baseCartVersion,
        operations: input.operations,
        summaryLines: [`${op.quantity ?? 1}x item`],
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        appliedAt: null,
      };
    },
  };

  let nextAdapterOutput = {
    intent: "propose_cart" as const,
    reply: "ok",
    candidates: [{ menuItemId: ITEM_PLAIN_NAAN, quantity: 1 }],
    allergyMentioned: false,
    uncertain: false,
  };

  const service = new AiOrderingService(
    {
      getPublicMenu: async () => ({ restaurantId: REST_ID, categories: [], items: multiMenu }),
      searchPublicMenu: async () => ({ restaurantId: REST_ID, query: "", items: multiMenu }),
    } as never,
    fakeCarts as never,
    {
      providerName: "mock_multiturn",
      generateResponse: async () => nextAdapterOutput,
    }
  );

  // 1. Short answer "the plain one" after clarifying question about Butter Naan vs Plain Naan
  const rPlain = await service.handleChat(REST_ID, SESSION_ID, {
    message: "the plain one",
    language: "en",
    baseCartVersion: 1,
    history: [
      { role: "user", content: "I want 3 Paneer Tikka" },
      { role: "assistant", content: "Added Paneer Tikka. What else?" },
      { role: "user", content: "I want naan" },
      { role: "assistant", content: "Would you like Butter Naan or Plain Naan?" },
    ],
  });
  assert.equal(rPlain.intent, "propose_cart");
  assert.equal(rPlain.proposal?.operations[0]?.menuItemId, ITEM_PLAIN_NAAN);
  assert.equal(rPlain.proposal?.operations[0]?.quantity, 1);

  // 2. Short answer "do plate" in Hinglish after clarifying question about Paneer Tikka
  nextAdapterOutput = {
    intent: "propose_cart",
    reply: "ok",
    candidates: [{ menuItemId: ITEM_PANEER, quantity: 2 }],
    allergyMentioned: false,
    uncertain: false,
  };
  const rDoPlate = await service.handleChat(REST_ID, SESSION_ID, {
    message: "do plate",
    language: "hinglish",
    baseCartVersion: 1,
    history: [
      { role: "user", content: "Paneer Tikka chahiye" },
      { role: "assistant", content: "Aap Paneer Tikka ki kitni plates chahte hain?" },
    ],
  });
  assert.equal(rDoPlate.intent, "propose_cart");
  assert.equal(rDoPlate.proposal?.operations[0]?.menuItemId, ITEM_PANEER);
  assert.equal(rDoPlate.proposal?.operations[0]?.quantity, 2);

  // 3. Short answer "2" after clarifying question about Paneer Tikka
  const rDigit = await service.handleChat(REST_ID, SESSION_ID, {
    message: "2",
    language: "en",
    baseCartVersion: 1,
    history: [
      { role: "user", content: "Paneer Tikka" },
      { role: "assistant", content: "How many plates of Paneer Tikka would you like?" },
    ],
  });
  assert.equal(rDigit.intent, "propose_cart");
  assert.equal(rDigit.proposal?.operations[0]?.quantity, 2);

  // 4. Still unclear short answer ("the spicy one") asks again without creating proposal
  const rUnclear = await service.handleChat(REST_ID, SESSION_ID, {
    message: "the spicy one",
    language: "en",
    baseCartVersion: 1,
    history: [
      { role: "user", content: "I want naan" },
      { role: "assistant", content: "Would you like Butter Naan or Plain Naan?" },
    ],
  });
  assert.equal(rUnclear.intent, "menu_query");
  assert.equal(rUnclear.proposal, null);
});

test("KitchenService.startTicket and OrdersService.markOrderServed block while session allergy_hold is true", async () => {
  const heldPool = {
    connect: async () => ({
      query: async (sql: string) => {
        if (sql.includes("SELECT allergy_hold FROM table_sessions WHERE id = $1 FOR UPDATE")) {
          return { rows: [{ allergy_hold: true }], rowCount: 1 };
        }
        if (sql.includes("FROM orders o") && sql.includes("FOR UPDATE OF o")) {
          return {
            rows: [
              {
                id: "ord-1",
                restaurant_id: REST_ID,
                order_id: "ord-1",
                table_session_id: SESSION_ID,
                table_id: TABLE_ID,
                table_number: "T1",
                is_updated: false,
                allergy_hold: false,
                session_allergy_hold: true,
                allergy_details: null,
                order_status: "Accepted",
                status: "Ready",
                expected_ready_at: null,
                cancel_acknowledged_at: null,
                created_at: new Date(),
                updated_at: new Date(),
                assigned_waiter_id: WAITER_ID,
                cart_id: null,
                cart_version: null,
                allergy_checked_by: null,
                allergy_checked_at: null,
                cancel_reason: null,
                subtotal_paise: 25000,
                tax_paise: 1250,
                total_paise: 26250,
              },
            ],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      },
      release: () => {},
    }),
    query: async () => ({ rows: [], rowCount: 0 }),
  };

  const kitchenService = new KitchenService(heldPool as never);
  await assert.rejects(
    () => kitchenService.startTicket(REST_ID, WAITER_ID, "ord-1"),
    (err: unknown) => err instanceof KitchenServiceError && err.code === "ALLERGY_HOLD_ACTIVE"
  );

  const ordersService = new OrdersService(heldPool as never, {} as never);
  await assert.rejects(
    () => ordersService.markOrderServed(REST_ID, WAITER_ID, "ord-1"),
    (err: unknown) => err instanceof OrderServiceError && err.code === "ALLERGY_HOLD_ACTIVE"
  );
});
