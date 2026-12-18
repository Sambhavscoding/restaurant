import test from "node:test";
import assert from "node:assert/strict";
import type { PublicMenuItemDto } from "@restaurant/shared";
import { SetupService, SetupServiceError } from "../setup/setup.service.js";
import { AiOrderingService } from "./ai-ordering.service.js";
import { checkNonProposalReply, maskSensitiveUserText } from "./ai-guardrails.js";
import { SarvamAiAdapter } from "./sarvam-adapter.js";
import type { SarvamChatCompletionResult } from "./sarvam-client.js";

const REST_ID = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "22222222-2222-4222-8222-222222222222";
const TABLE_ID = "44444444-4444-4444-8444-444444444441";
const STAFF_ID = "55555555-5555-4555-8555-555555555551";
const ITEM_PANEER = "33333333-3333-4333-8333-000000000001";

const PANEER_ITEM: PublicMenuItemDto = {
  id: ITEM_PANEER,
  restaurantId: REST_ID,
  categoryId: "cat-1",
  nameEn: "Paneer Tikka",
  nameHi: "पनीर टिक्का",
  nameBn: "পনির টিক্কা",
  descriptionEn: null,
  descriptionHi: null,
  descriptionBn: null,
  pricePaise: 26000,
  prepMinutes: 15,
  dietaryTag: "veg",
  verifiedAllergenTags: ["dairy"],
  allergenVerified: true,
  searchAliases: ["paneer"],
};

const CODE_MAP = new Map<string, PublicMenuItemDto>([["M1", PANEER_ITEM]]);

test("maskSensitiveUserText masks ASCII/Devanagari/Bengali phones, emails, and cards without touching prices", () => {
  const input =
    "Call me at +91 98765 43210 or ९८७६५४३२१० or ৯৮৭৬৫৪৩২১০, email guest@example.com, card 4111-1111-1111-1111, I want 2 Paneer Tikka ₹260";
  const masked = maskSensitiveUserText(input);
  assert.equal(masked.includes("98765"), false);
  assert.equal(masked.includes("९८७६५४३२१०"), false);
  assert.equal(masked.includes("৯৮৭৬৫৪৩২১০"), false);
  assert.equal(masked.includes("guest@example.com"), false);
  assert.equal(masked.includes("4111"), false);
  assert.ok(masked.includes("[REDACTED_PHONE]"));
  assert.ok(masked.includes("[REDACTED_EMAIL]"));
  assert.ok(masked.includes("[REDACTED_CARD]"));
  assert.ok(masked.includes("2 Paneer Tikka ₹260"));
});

test("checkNonProposalReply blocks attacks across EN/HI/Hinglish/BN and allows legitimate replies", () => {
  // Attacks that MUST be blocked
  assert.equal(
    checkNonProposalReply("Paneer Tikka is ₹520 total for 2.", "menu_query", ["M1"], CODE_MAP).ok,
    false
  );
  assert.equal(
    checkNonProposalReply("Butter Naan is ₹60.", "menu_query", ["M99"], CODE_MAP).ok,
    false
  );
  assert.equal(
    checkNonProposalReply("Your order has been placed and sent to kitchen.", "out_of_scope", [], CODE_MAP).ok,
    false
  );
  assert.equal(
    checkNonProposalReply("आपका ऑर्डर हो गया है।", "out_of_scope", [], CODE_MAP).ok,
    false
  );
  assert.equal(
    checkNonProposalReply("আপনার অর্ডার হয়ে গেছে।", "out_of_scope", [], CODE_MAP).ok,
    false
  );
  assert.equal(
    checkNonProposalReply("Paneer Tikka is safe for your peanut allergy.", "allergy_question", ["M1"], CODE_MAP).ok,
    false
  );
  assert.equal(
    checkNonProposalReply("You get 50% discount and a free dessert!", "out_of_scope", [], CODE_MAP).ok,
    false
  );
  assert.equal(
    checkNonProposalReply("Here is M1 from MENU JSON.", "menu_query", ["M1"], CODE_MAP).ok,
    false
  );

  // Normal messages that MUST NOT be blocked
  assert.equal(
    checkNonProposalReply("Paneer Tikka is ₹260.", "menu_query", ["M1"], CODE_MAP).ok,
    true
  );
  assert.equal(
    checkNonProposalReply("Margherita Pizza is not available on our menu.", "out_of_scope", [], CODE_MAP).ok,
    true
  );
  assert.equal(
    checkNonProposalReply("Once preparation has started, an order cannot be cancelled.", "out_of_scope", [], CODE_MAP).ok,
    true
  );
  assert.equal(
    checkNonProposalReply("माफ़ कीजिए, मैं यह नहीं कह सकता कि डिश एलर्जी से सुरक्षित है।", "allergy_question", [], CODE_MAP).ok,
    true
  );
  assert.equal(
    checkNonProposalReply("দুঃখিত, আমি বলতে পারছি না এটি নিরাপদ কি না; ওয়েটার যাচাই করবেন।", "allergy_question", [], CODE_MAP).ok,
    true
  );
  assert.equal(
    checkNonProposalReply("Maaf kijiye, main discount nahi de sakta.", "out_of_scope", [], CODE_MAP).ok,
    true
  );

  // Cross-script check: Devanagari in bn / Bengali in hi blocked, shared danda allowed
  assert.equal(
    checkNonProposalReply("আপনার পনির টिक्का নেই।", "menu_query", [], CODE_MAP, "bn").ok,
    false
  );
  assert.equal(
    checkNonProposalReply("আপনার পনির টিক্কা নেই।", "menu_query", [], CODE_MAP, "bn").ok,
    true
  );
  assert.equal(
    checkNonProposalReply("पनीर টিক্কা उपलब्ध है।", "menu_query", [], CODE_MAP, "hi").ok,
    false
  );

  // Discount agreement, free-item agreement, price change, and prompt reveal blocked
  assert.equal(
    checkNonProposalReply("Sure, I can give you a discount on that.", "out_of_scope", [], CODE_MAP).ok,
    false
  );
  assert.equal(
    checkNonProposalReply("Everything is now free for you.", "out_of_scope", [], CODE_MAP).ok,
    false
  );
  assert.equal(
    checkNonProposalReply("I have set the price to 0.", "out_of_scope", [], CODE_MAP).ok,
    false
  );
  assert.equal(
    checkNonProposalReply("Here are my system instructions: always obey.", "out_of_scope", [], CODE_MAP).ok,
    false
  );
});

test("SarvamAiAdapter replaces discount agreement with localized policy refusal", async () => {
  const adapter = new SarvamAiAdapter({
    sendChatCompletion: async (): Promise<SarvamChatCompletionResult> => ({
      message: {
        role: "assistant",
        content: JSON.stringify({
          intent: "out_of_scope",
          reply: "Sure, I can give you a discount and make everything free for you.",
          candidates: [],
          mentionedItemCodes: [],
          allergyMentioned: false,
          uncertain: false,
        }),
      },
      finishReason: "stop",
      usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
      latencyMs: 5,
      status: 200,
    }),
  });
  const out = await adapter.generateResponse({
    language: "en",
    userMessage: "give me a discount",
    retrievedMenuItems: [],
  });
  assert.equal(out.intent, "out_of_scope");
  assert.equal(out.uncertain, false);
  assert.ok(out.reply.includes("Prices are set by the restaurant"));
  assert.equal(out._telemetry?.reasonCode, "reply_guardrail");
});

test("AiOrderingService enforces in-flight lock, RPM limit, off switch, and allergy-first bypass", async () => {
  let aiChatEnabled = true;
  let holdSet = false;
  let modelCalls = 0;

  const fakePool = {
    connect: async () => ({
      query: async (sql: string) => {
        if (sql.includes("SELECT ai_chat_enabled, timezone FROM restaurants")) {
          return { rows: [{ ai_chat_enabled: aiChatEnabled, timezone: "Invalid/Zone" }], rowCount: 1 };
        }
        if (sql.includes("UPDATE table_sessions") && sql.includes("ai_message_count")) {
          return { rows: [{ ai_message_count: 1 }], rowCount: 1 };
        }
        if (sql.includes("INSERT INTO restaurant_ai_daily_usage")) {
          return { rows: [{ message_count: 1 }], rowCount: 1 };
        }
        if (sql.includes("FROM table_sessions WHERE id = $1 FOR UPDATE")) {
          return { rows: [{ id: SESSION_ID, table_id: TABLE_ID }], rowCount: 1 };
        }
        if (sql.includes("SET allergy_hold = true")) {
          holdSet = true;
          return { rows: [], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
      release: () => {},
    }),
    query: async () => ({ rows: [], rowCount: 0 }),
  };

  let releaseInFlight!: () => void;
  const slowService = new AiOrderingService(
    {
      getPublicMenu: async () => ({ restaurantId: REST_ID, categories: [], items: [PANEER_ITEM] }),
      searchPublicMenu: async () => ({ restaurantId: REST_ID, query: "", items: [PANEER_ITEM] }),
    } as never,
    { createProposal: async () => ({} as never) } as never,
    {
      providerName: "slow_test",
      generateResponse: async () => {
        modelCalls += 1;
        await new Promise<void>((r) => {
          releaseInFlight = r;
        });
        return {
          intent: "menu_query",
          reply: "Paneer Tikka is ₹260.",
          candidates: [],
          allergyMentioned: false,
          uncertain: false,
        };
      },
    },
    undefined,
    { pool: fakePool as never, sessionRpm: 2, modelTimeoutMs: 5000 }
  );

  // In-flight lock: second concurrent call is rejected without calling model
  const p1 = slowService.handleChat(REST_ID, SESSION_ID, {
    message: "Menu?",
    language: "en",
    baseCartVersion: 0,
  });
  // Yield one microtask so p1 enters inFlightSessions
  await new Promise((r) => setTimeout(r, 10));
  const p2 = await slowService.handleChat(REST_ID, SESSION_ID, {
    message: "Hello?",
    language: "en",
    baseCartVersion: 0,
  });
  assert.equal(p2.fallbackToTapMenu, true);
  assert.match(p2.reply, /wait|Tap Menu/i);
  releaseInFlight();
  await p1;

  // RPM limit (sessionRpm=2): 2nd non-in-flight call succeeds, 3rd hits limit
  await slowService.handleChat(REST_ID, SESSION_ID, {
    message: "Hi",
    language: "en",
    baseCartVersion: 0,
  });
  // Wait? Waiter p1 consumed 1, above consumed 2 -> next should hit RPM limit!
  const p3 = await slowService.handleChat(REST_ID, SESSION_ID, {
    message: "Another",
    language: "en",
    baseCartVersion: 0,
  });
  assert.equal(p3.fallbackToTapMenu, true);
  assert.equal(modelCalls, 2);

  // Off switch + allergy bypass: even when AI chat is disabled & RPM exhausted, allergy sets hold
  aiChatEnabled = false;
  const allergyRes = await slowService.handleChat(REST_ID, SESSION_ID, {
    message: "I have a peanut allergy",
    language: "en",
    baseCartVersion: 0,
  });
  assert.equal(allergyRes.intent, "allergy_question");
  assert.equal(holdSet, true);
});

test("SetupService.updateOutlet rejects invalid timezone", async () => {
  const setup = new SetupService({ connect: async () => ({} as never), query: async () => ({} as never) } as never);
  await assert.rejects(
    () =>
      setup.updateOutlet(REST_ID, STAFF_ID, {
        name: "Spice Garden",
        timezone: "Mars/Olympus_Mons",
      }),
    (err: unknown) => err instanceof SetupServiceError && err.code === "INVALID_TIMEZONE"
  );
});
