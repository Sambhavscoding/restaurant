import test from "node:test";
import assert from "node:assert/strict";
import type { PublicMenuItemDto } from "@restaurant/shared";
import { AiMetricsService, computeEstimatedCostPaise } from "./ai-metrics.service.js";
import { AiOrderingService } from "./ai-ordering.service.js";

const REST_ID = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "22222222-2222-4222-8222-222222222222";
const TABLE_ID = "44444444-4444-4444-8444-444444444441";

const SAMPLE_ITEM: PublicMenuItemDto = {
  id: "33333333-3333-4333-8333-000000000001",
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
  verifiedAllergenTags: [],
  allergenVerified: false,
  searchAliases: [],
};

test("computeEstimatedCostPaise calculates ₹10/M input, ₹0.25/M cached, ₹25/M output", () => {
  const cost = computeEstimatedCostPaise(1_000_000, 900_000, 100_000, {
    inputPerMPaise: 1000,
    cachedPerMPaise: 25,
    outputPerMPaise: 2500,
  });
  // Uncached: 100k * 1000 / 1M = 100 paise; Cached: 900k * 25 / 1M = 22.5 paise; Output: 100k * 2500 / 1M = 250 paise
  assert.equal(cost, 372.5);
});

test("AiOrderingService records allergy as intent='other' with no reasonCode, and survives logging failure", async () => {
  const recorded: Array<{ intent: string; outcome: string; reasonCode: string | null }> = [];
  const fakePool = {
    connect: async () => ({
      query: async (sql: string) => {
        if (sql.includes("FROM table_sessions WHERE id = $1 FOR UPDATE")) {
          return { rows: [{ id: SESSION_ID, table_id: TABLE_ID }], rowCount: 1 };
        }
        if (sql.includes("SELECT ai_chat_enabled, timezone FROM restaurants")) {
          return { rows: [{ ai_chat_enabled: true, timezone: "Asia/Kolkata" }], rowCount: 1 };
        }
        if (sql.includes("UPDATE table_sessions") && sql.includes("ai_message_count")) {
          return { rows: [{ ai_message_count: 1 }], rowCount: 1 };
        }
        if (sql.includes("INSERT INTO restaurant_ai_daily_usage")) {
          return { rows: [{ message_count: 1 }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
      release: () => {},
    }),
    query: async () => ({ rows: [], rowCount: 0 }),
  };

  const metricsService = new AiMetricsService(fakePool as never, 1200, {
    inputPerMPaise: 1000,
    cachedPerMPaise: 25,
    outputPerMPaise: 2500,
  });
  metricsService.recordRequest = async (input) => {
    recorded.push({
      intent: input.intent,
      outcome: input.outcome,
      reasonCode: input.reasonCode ?? null,
    });
  };

  const service = new AiOrderingService(
    {
      getPublicMenu: async () => ({ restaurantId: REST_ID, categories: [], items: [SAMPLE_ITEM] }),
      searchPublicMenu: async () => ({ restaurantId: REST_ID, query: "", items: [SAMPLE_ITEM] }),
    } as never,
    { createProposal: async () => ({} as never) } as never,
    {
      providerName: "ok_test",
      generateResponse: async () => ({
        intent: "menu_query",
        reply: "Paneer Tikka is ₹260.",
        candidates: [],
        allergyMentioned: false,
        uncertain: false,
      }),
    },
    undefined,
    { pool: fakePool as never, metricsService }
  );

  const allergyRes = await service.handleChat(REST_ID, SESSION_ID, {
    message: "I have a peanut allergy",
    language: "en",
    baseCartVersion: 0,
  });
  assert.equal(allergyRes.intent, "allergy_question");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(recorded.length, 1);
  assert.deepEqual(recorded[0], { intent: "other", outcome: "ok", reasonCode: null });

  // Simulate logging failure: chat must still succeed
  metricsService.recordRequest = async () => {
    throw new Error("Metrics DB down");
  };
  const okRes = await service.handleChat(REST_ID, SESSION_ID, {
    message: "Tell me about Paneer Tikka",
    language: "en",
    baseCartVersion: 0,
  });
  assert.equal(okRes.intent, "menu_query");
});

test("AiMetricsService logs alert warning once on transition and computes 7-day summary", async () => {
  const warnings: string[] = [];
  const fakePool = {
    connect: async () => ({
      query: async (sql: string) => {
        if (sql.includes("SELECT timezone FROM restaurants")) {
          return { rows: [{ timezone: "Asia/Kolkata" }], rowCount: 1 };
        }
        if (sql.includes("PERCENTILE_CONT")) {
          return {
            rows: [
              {
                total_requests: 30,
                errors: 3,
                fallbacks: 1,
                clarifications: 2,
                p50_ms: 280,
                p95_ms: 610,
              },
            ],
            rowCount: 1,
          };
        }
        if (sql.includes("GROUP BY")) {
          return {
            rows: [
              {
                day: "2026-12-10",
                requests: 30,
                errors: 2,
                timeouts: 1,
                fallbacks: 1,
                clarifications: 2,
                guardrail_blocks: 0,
                prompt_tokens: 100_000,
                cached_prompt_tokens: 90_000,
                completion_tokens: 3_000,
              },
            ],
            rowCount: 1,
          };
        }
        if (sql.includes("interval '15 minutes'")) {
          return { rows: [{ total: 25, bad: 3 }], rowCount: 1 }; // 12% > 5% with >= 20
        }
        if (sql.includes("FROM restaurant_ai_daily_usage")) {
          return { rows: [{ message_count: 1000 }], rowCount: 1 }; // 1000/1200 = 83% >= 80%
        }
        return { rows: [], rowCount: 0 };
      },
      release: () => {},
    }),
    query: async () => ({ rows: [], rowCount: 0 }),
  };

  const svc = new AiMetricsService(
    fakePool as never,
    1200,
    { inputPerMPaise: 1000, cachedPerMPaise: 25, outputPerMPaise: 2500 },
    { warn: (msg: string) => warnings.push(msg) }
  );

  const m1 = await svc.getAdminMetrics(REST_ID);
  assert.equal(m1.totalRequests, 30);
  assert.equal(m1.p50LatencyMs, 280);
  assert.equal(m1.p95LatencyMs, 610);
  assert.equal(m1.alerts.length, 2);
  assert.equal(warnings.length, 2);

  // Calling again does not repeat warnings
  await svc.getAdminMetrics(REST_ID);
  assert.equal(warnings.length, 2);
});
