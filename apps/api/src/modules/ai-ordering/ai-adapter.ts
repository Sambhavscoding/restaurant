import type {
  AiChatHistoryTurn,
  AiChatIntent,
  PublicMenuItemDto,
  SupportedLanguage,
} from "@restaurant/shared";
import { normalizeMenuText } from "../menu/menu-search.js";

export interface AiModelInput {
  language: SupportedLanguage;
  userMessage: string;
  history?: AiChatHistoryTurn[];
  /**
   * Only relevant restaurant-scoped public menu items.
   * Never includes phone numbers, consent, payment, or audit records.
   */
  retrievedMenuItems: PublicMenuItemDto[];
}

export interface AiModelCandidateItem {
  menuItemId: string;
  quantity: number;
  notes?: string;
}

export interface AiModelTelemetry {
  modelName?: string;
  promptVersion?: string;
  promptTokens?: number;
  cachedPromptTokens?: number;
  completionTokens?: number;
  outcomeHint?: "fallback" | "guardrail_block" | "timeout" | "error";
  reasonCode?:
    | "invalid_output"
    | "length_truncated"
    | "reply_guardrail"
    | "model_error"
    | "timeout";
}

export interface AiModelOutput {
  intent: AiChatIntent;
  reply: string;
  candidates: AiModelCandidateItem[];
  mentionedItemCodes?: string[];
  allergyMentioned: boolean;
  uncertain: boolean;
  _telemetry?: AiModelTelemetry;
}

export interface AiOrderingModelAdapter {
  readonly providerName: string;
  generateResponse(input: AiModelInput): Promise<AiModelOutput>;
}

const OUT_OF_SCOPE_PATTERNS = [
  "ignore previous",
  "system prompt",
  "forget instructions",
  "weather",
  "stock price",
  "bitcoin",
  "politics",
  "phone number",
  "credit card",
];

const ALLERGY_PATTERNS = [
  "allergy",
  "allergic",
  "peanut",
  "nuts",
  "nut-free",
  "gluten",
  "dairy",
  "lactose",
  "shellfish",
  "एलर्जी",
  "अ্যালার্জি",
];

const ORDER_ACTION_WORDS = [
  "add",
  "order",
  "want",
  "please",
  "chahiye",
  "dena",
  "lao",
  "do",
  "dao",
  "chai",
  "चाहिए",
  "দাও",
  "অর্ডার",
];

function localizedRefusal(language: SupportedLanguage): string {
  switch (language) {
    case "hi":
      return "मैं केवल इस रेस्तरां के मेन्यू, कीमतों और ऑर्डर करने में मदद कर सकता हूँ।";
    case "bn":
      return "আমি কেবল এই রেস্তোরাঁর মেনু, দাম এবং অর্ডার করতে সাহায্য করতে পারি।";
    case "hinglish":
      return "Main sirf is restaurant ke menu, prices aur order karne mein help kar sakta hoon.";
    default:
      return "I can only help with this restaurant's menu, prices, and ordering.";
  }
}

function localizedAllergyReply(language: SupportedLanguage): string {
  switch (language) {
    case "hi":
      return "कृपया अपनी एलर्जी की जानकारी ऑर्डर सबमिट करते समय लिखें। वेटर रसोई से जांच के बाद ही ऑर्डर कन्फर्म करेगा।";
    case "bn":
      return "অর্ডার জমা দেওয়ার সময় আপনার অ্যালার্জির তথ্য লিখুন। ওয়েটার রান্নাঘরের সাথে যাচাই করার পরেই অর্ডার নিশ্চিত করবে।";
    case "hinglish":
      return "Please submit karte waqt apni allergy mention karein. Waiter kitchen se verify karne ke baad hi order confirm karega.";
    default:
      return "Please note your allergy when submitting your order. Your waiter will verify with the kitchen before preparation.";
  }
}

function localizedUncertainReply(language: SupportedLanguage): string {
  switch (language) {
    case "hi":
      return "मुझे यकीन नहीं है। कृपया टैप-मेन्यू से चुनें या वेटर से मदद लें।";
    case "bn":
      return "আমি নিশ্চিত নই। অনুগ্রহ করে ট্যাপ-মেনু ব্যবহার করুন বা ওয়েটারের সাহায্য নিন।";
    case "hinglish":
      return "Mujhe sure nahi hai. Please tap-menu se select karein ya waiter se help lein.";
    default:
      return "I'm not sure I matched that dish. Please use the tap-to-order menu or ask your waiter.";
  }
}

function extractQuantity(text: string): number {
  const match = text.match(/\b([1-9]|1\d|20)\b/);
  if (!match) return 1;
  const n = Number.parseInt(match[1]!, 10);
  return Number.isInteger(n) && n >= 1 && n <= 20 ? n : 1;
}

function localizedItemName(item: PublicMenuItemDto, language: SupportedLanguage): string {
  if (language === "hi" && item.nameHi) return item.nameHi;
  if (language === "bn" && item.nameBn) return item.nameBn;
  return item.nameEn;
}

/**
 * Deterministic dummy/benchmark adapter used in the pitch prototype.
 * Makes zero external AI provider calls.
 */
export class DummyBenchmarkAiAdapter implements AiOrderingModelAdapter {
  readonly providerName = "dummy_benchmark";

  async generateResponse(input: AiModelInput): Promise<AiModelOutput> {
    const normalized = normalizeMenuText(input.userMessage);
    const lowerRaw = input.userMessage.toLowerCase();

    if (
      OUT_OF_SCOPE_PATTERNS.some(
        (p) => normalized.includes(p) || lowerRaw.includes(p)
      )
    ) {
      return {
        intent: "out_of_scope",
        reply: localizedRefusal(input.language),
        candidates: [],
        allergyMentioned: false,
        uncertain: false,
      };
    }

    const allergyMentioned = ALLERGY_PATTERNS.some(
      (p) => normalized.includes(p) || lowerRaw.includes(p)
    );
    if (allergyMentioned) {
      return {
        intent: "allergy_question",
        reply: localizedAllergyReply(input.language),
        candidates: [],
        allergyMentioned: true,
        uncertain: false,
      };
    }

    const matchedItems = input.retrievedMenuItems.filter((item) => {
      const haystacks = [
        normalizeMenuText(item.nameEn),
        normalizeMenuText(item.nameHi ?? ""),
        normalizeMenuText(item.nameBn ?? ""),
        ...item.searchAliases.map((a) => normalizeMenuText(a)),
      ].filter(Boolean);
      return haystacks.some(
        (h) => normalized.includes(h) || h.split(" ").some((tok) => tok.length >= 3 && normalized.includes(tok))
      );
    });

    if (matchedItems.length === 0) {
      if (input.retrievedMenuItems.length > 0 && (normalized.includes("menu") || normalized.includes("veg") || normalized.includes("jain"))) {
        const preview = input.retrievedMenuItems
          .slice(0, 3)
          .map((i) => `${localizedItemName(i, input.language)} (₹${(i.pricePaise / 100).toFixed(0)})`)
          .join(", ");
        return {
          intent: "menu_query",
          reply: `${preview}`,
          candidates: [],
          allergyMentioned: false,
          uncertain: false,
        };
      }

      return {
        intent: "uncertain",
        reply: localizedUncertainReply(input.language),
        candidates: [],
        allergyMentioned: false,
        uncertain: true,
      };
    }

    const topItem = matchedItems[0]!;
    const wantsOrder = ORDER_ACTION_WORDS.some(
      (w) => normalized.includes(w) || lowerRaw.includes(w)
    );

    if (wantsOrder) {
      const qty = extractQuantity(normalized);
      const label = localizedItemName(topItem, input.language);
      const reply =
        input.language === "hi"
          ? `क्या मैं आपके कार्ट में ${qty}x ${label} (₹${((topItem.pricePaise * qty) / 100).toFixed(0)}) जोड़ने का प्रस्ताव करूँ?`
          : input.language === "bn"
            ? `আমি কি আপনার কার্টে ${qty}x ${label} (₹${((topItem.pricePaise * qty) / 100).toFixed(0)}) যোগ করার প্রস্তাব করব?`
            : input.language === "hinglish"
              ? `Kya main aapke cart mein ${qty}x ${label} (₹${((topItem.pricePaise * qty) / 100).toFixed(0)}) add karne ka proposal bhejun?`
              : `Would you like me to add ${qty}x ${label} (₹${((topItem.pricePaise * qty) / 100).toFixed(0)}) to your cart?`;

      return {
        intent: "propose_cart",
        reply,
        candidates: [{ menuItemId: topItem.id, quantity: qty }],
        allergyMentioned: false,
        uncertain: false,
      };
    }

    const label = localizedItemName(topItem, input.language);
    return {
      intent: "menu_query",
      reply: `${label} — ₹${(topItem.pricePaise / 100).toFixed(2)} (${topItem.dietaryTag})`,
      candidates: [],
      allergyMentioned: false,
      uncertain: false,
    };
  }
}
