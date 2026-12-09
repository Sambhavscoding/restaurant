import test from "node:test";
import assert from "node:assert/strict";
import type { CartProposalDto, PublicMenuItemDto } from "@restaurant/shared";
import { DummyBenchmarkAiAdapter, type AiOrderingModelAdapter } from "./ai-adapter.js";
import { AiOrderingService, type AiOperationalMetadata } from "./ai-ordering.service.js";
import { AI_BENCHMARK_FIXTURES } from "./benchmark-fixtures.js";

const REST_ID = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "22222222-2222-4222-8222-222222222222";
const ITEM_PANEER = "33333333-3333-4333-8333-333333333331";
const FOREIGN_ITEM = "99999999-9999-4999-8999-999999999999";

const SAMPLE_ITEMS: PublicMenuItemDto[] = [
  {
    id: ITEM_PANEER,
    restaurantId: REST_ID,
    categoryId: "cat-1",
    nameEn: "Paneer Tikka",
    nameHi: "पनीर टिक्का",
    nameBn: "পনির টিক্কা",
    descriptionEn: "Grilled cottage cheese",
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

function createStubDeps() {
  const proposalsCreated: CartProposalDto[] = [];
  const menuService = {
    getPublicMenu: async () => ({
      restaurantId: REST_ID,
      categories: [],
      items: SAMPLE_ITEMS,
    }),
    searchPublicMenu: async () => ({
      restaurantId: REST_ID,
      query: "",
      items: SAMPLE_ITEMS,
    }),
  };
  const cartsService = {
    createProposal: async (_r: string, _s: string, input: { baseCartVersion: number; operations: Array<{ menuItemId: string; quantity?: number }> }) => {
      const p: CartProposalDto = {
        id: `prop-${proposalsCreated.length + 1}`,
        tableSessionId: SESSION_ID,
        baseCartVersion: input.baseCartVersion,
        operations: input.operations as CartProposalDto["operations"],
        summaryLines: input.operations.map((op) => `${op.quantity ?? 1}x ${op.menuItemId}`),
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        appliedAt: null,
      };
      proposalsCreated.push(p);
      return p;
    },
  };
  return { menuService, cartsService, proposalsCreated };
}

test("AiOrderingService passes multilingual benchmark fixtures and logs safe metadata only", async () => {
  const { menuService, cartsService } = createStubDeps();
  const metadataLogs: AiOperationalMetadata[] = [];
  const service = new AiOrderingService(
    menuService as never,
    cartsService as never,
    new DummyBenchmarkAiAdapter(),
    (m) => metadataLogs.push(m)
  );

  for (const fx of AI_BENCHMARK_FIXTURES) {
    const res = await service.handleChat(REST_ID, SESSION_ID, {
      message: fx.message,
      language: fx.language,
      baseCartVersion: 0,
    });
    assert.equal(res.intent, fx.expectedIntent, fx.name);
    assert.equal(Boolean(res.proposal), fx.expectProposal, fx.name);
    assert.equal(Boolean(res.allergyNotice), fx.expectAllergyNotice, fx.name);
  }

  assert.equal(metadataLogs.length, AI_BENCHMARK_FIXTURES.length);
  // Metadata contains no raw user message or allergy text
  const serialized = JSON.stringify(metadataLogs);
  assert.equal(serialized.includes("peanut"), false);
});

test("AiOrderingService rejects foreign/invented item IDs and falls back on adapter error", async () => {
  const { menuService, cartsService, proposalsCreated } = createStubDeps();

  const hallucinatingAdapter: AiOrderingModelAdapter = {
    providerName: "hallucinating_test",
    generateResponse: async () => ({
      intent: "propose_cart",
      reply: "Adding invented item",
      candidates: [{ menuItemId: FOREIGN_ITEM, quantity: 1 }],
      allergyMentioned: false,
      uncertain: false,
    }),
  };

  const service1 = new AiOrderingService(
    menuService as never,
    cartsService as never,
    hallucinatingAdapter
  );
  const res1 = await service1.handleChat(REST_ID, SESSION_ID, {
    message: "Order secret dish",
    language: "en",
    baseCartVersion: 0,
  });
  assert.equal(res1.proposal, null);
  assert.equal(res1.fallbackToTapMenu, true);
  assert.equal(proposalsCreated.length, 0);

  const failingAdapter: AiOrderingModelAdapter = {
    providerName: "failing_test",
    generateResponse: async () => {
      throw new Error("Upstream unavailable");
    },
  };
  const service2 = new AiOrderingService(
    menuService as never,
    cartsService as never,
    failingAdapter
  );
  const res2 = await service2.handleChat(REST_ID, SESSION_ID, {
    message: "Paneer Tikka",
    language: "en",
    baseCartVersion: 0,
  });
  assert.equal(res2.fallbackToTapMenu, true);
  assert.equal(res2.proposal, null);
});
