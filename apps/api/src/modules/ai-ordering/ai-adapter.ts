import {
  stripPieceCountSuffix,
  type AiChatHistoryTurn,
  type AiChatIntent,
  type PublicMenuItemDto,
  type SupportedLanguage,
  type UnavailableIngredientMatch,
} from "@restaurant/shared";
import {
  canonicalizeFoodToken,
  extractQueriedMainIngredients,
  normalizeMenuText,
} from "../menu/menu-search.js";

export interface AiModelInput {
  language: SupportedLanguage;
  userMessage: string;
  history?: AiChatHistoryTurn[];
  /**
   * Only relevant restaurant-scoped public menu items.
   * Never includes phone numbers, consent, payment, or audit records.
   */
  retrievedMenuItems: PublicMenuItemDto[];
  availableCategories?: string[];
  noSearchMatches?: boolean;
  queriedIngredients?: string[];
  unavailableIngredientMatches?: UnavailableIngredientMatch[];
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
  "please",
  "chahiye",
  "dena",
  "lao",
  "dao",
  "चाहिए",
  "দাও",
  "অর্ডার",
];

const BROWSE_STOP_WORDS = new Set([
  "hey", "hi", "hello", "i", "want", "to", "have", "eat", "something", "with",
  "what", "do", "you", "in", "for", "anything", "some", "please", "pls",
  "give", "me", "add", "order", "would", "like", "can", "get", "any",
  "of", "on", "the", "a", "an", "is", "are", "there", "show", "list",
  "menu", "dish", "dishes", "item", "items", "recommend", "suggest",
  "wala", "wali", "wale", "kuch", "chahiye", "hai", "kya", "mein", "me",
  "একটা", "কিছু", "দাও", "চাই", "कुछ", "चाहिए",
]);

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

function localizedUncertainReply(
  language: SupportedLanguage,
  availableCategories?: string[]
): string {
  const cats =
    availableCategories && availableCategories.length > 0
      ? availableCategories.slice(0, 6).join(", ")
      : "";
  switch (language) {
    case "hi":
      return cats
        ? `मुझे उस डिश से मिलता कोई विकल्प नहीं मिला। उपलब्ध श्रेणियाँ: ${cats}।`
        : "मुझे यकीन नहीं है। कृपया टैप-मेन्यू से चुनें या वेटर से मदद लें।";
    case "bn":
      return cats
        ? `আমি এই খাবারের সাথে মিল খুঁজে পাইনি। উপলব্ধ বিভাগ: ${cats}।`
        : "আমি নিশ্চিত নই। অনুগ্রহ করে ট্যাপ-মেনু ব্যবহার করুন বা ওয়েটারের সাহায্য নিন।";
    case "hinglish":
      return cats
        ? `Mujhe isse match karti dish nahi mili. Available categories: ${cats}.`
        : "Mujhe sure nahi hai. Please tap-menu se select karein ya waiter se help lein.";
    default:
      return cats
        ? `I'm not sure I matched that dish. Available categories: ${cats}.`
        : "I'm not sure I matched that dish. Please use the tap-to-order menu or ask your waiter.";
  }
}

function extractQuantity(text: string): number {
  const match = text.match(/\b([1-9]|1\d|20)\b/);
  if (!match) return 1;
  const n = Number.parseInt(match[1]!, 10);
  return Number.isInteger(n) && n >= 1 && n <= 20 ? n : 1;
}

function stripPortionOrSizeSuffix(name: string): string {
  return stripPieceCountSuffix(name)
    .replace(
      /\s*\(\s*(?:\d+\s*pcs?\.?|full|half|quarter|regular|small|medium|large)\s*\)\s*$/i,
      ""
    )
    .trim();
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

function buildNoIngredientMatchReply(
  language: SupportedLanguage,
  ingredients: string[],
  unavailable: UnavailableIngredientMatch[],
  otherItems: PublicMenuItemDto[]
): string {
  const ingText = ingredients.join("/");
  if (unavailable.length > 0) {
    const soldOutNames = unavailable
      .filter((u) => u.reason === "sold_out")
      .slice(0, 4)
      .map((u) =>
        language === "hi" && u.nameHi
          ? u.nameHi
          : language === "bn" && u.nameBn
            ? u.nameBn
            : u.nameEn
      );
    const names = (soldOutNames.length > 0
      ? soldOutNames
      : unavailable.slice(0, 4).map((u) => u.nameEn)
    ).join(", ");
    if (soldOutNames.length > 0) {
      switch (language) {
        case "hi":
          return `${names} अभी सोल्ड आउट है।`;
        case "bn":
          return `${names} এখন সোল্ড আউট।`;
        case "hinglish":
          return `${names} abhi sold out hai.`;
        default:
          return `${names} is sold out right now.`;
      }
    }
    switch (language) {
      case "hi":
        return `${names} अभी उपलब्ध नहीं है।`;
      case "bn":
        return `${names} এখন উপলব্ধ নয়।`;
      case "hinglish":
        return `${names} abhi available nahi hai.`;
      default:
        return `${names} is currently unavailable.`;
    }
  }

  const otherNonVeg = otherItems
    .filter((i) => i.dietaryTag === "non_veg")
    .slice(0, 3)
    .map((i) => `${localizedItemName(i, language)} (₹${Math.round(i.pricePaise / 100)})`)
    .join(", ");

  switch (language) {
    case "hi":
      return otherNonVeg
        ? `अभी मेन्यू में ${ingText} की कोई डिश उपलब्ध नहीं है। अन्य नॉन-वेज विकल्प: ${otherNonVeg}।`
        : `अभी मेन्यू में ${ingText} की कोई डिश उपलब्ध नहीं है।`;
    case "bn":
      return otherNonVeg
        ? `এই মুহূর্তে মেনুতে ${ingText}-এর কোনো পদ নেই। অন্যান্য নন-ভেজ বিকল্প: ${otherNonVeg}।`
        : `এই মুহূর্তে মেনুতে ${ingText}-এর কোনো পদ নেই।`;
    case "hinglish":
      return otherNonVeg
        ? `Abhi menu mein ${ingText} ki koi dish available nahi hai. Doosre non-veg options: ${otherNonVeg}.`
        : `Abhi menu mein ${ingText} ki koi dish available nahi hai.`;
    default:
      return otherNonVeg
        ? `We don't have ${ingText} dishes available right now. Other non-veg options: ${otherNonVeg}.`
        : `We don't have ${ingText} dishes available right now.`;
  }
}

    const queriedIngredients =
      input.queriedIngredients && input.queriedIngredients.length > 0
        ? input.queriedIngredients
        : extractQueriedMainIngredients(input.userMessage);

    if (input.noSearchMatches) {
      if (queriedIngredients.length > 0) {
        return {
          intent: "menu_query",
          reply: buildNoIngredientMatchReply(
            input.language,
            queriedIngredients,
            input.unavailableIngredientMatches ?? [],
            input.retrievedMenuItems
          ),
          candidates: [],
          allergyMentioned: false,
          uncertain: false,
        };
      }
      return {
        intent: "uncertain",
        reply: localizedUncertainReply(input.language, input.availableCategories),
        candidates: [],
        allergyMentioned: false,
        uncertain: true,
      };
    }

    const queryTokens = normalized
      .split(" ")
      .map(canonicalizeFoodToken)
      .filter((t) => t && !BROWSE_STOP_WORDS.has(t) && !/^\d{1,2}$/.test(t));

    const wantsJainOnly = /\bjain\b/.test(normalized);
    const wantsVegOnly =
      (/\b(?:veg|veggie|vegetarian)\b/.test(normalized) && !/\bnon\s*veg\b/.test(normalized)) ||
      /शाकाहारी|নিরামিষ/.test(normalized);

    const eligibleItems = input.retrievedMenuItems.filter((item) => {
      if (wantsJainOnly) return item.dietaryTag === "jain";
      if (wantsVegOnly) return item.dietaryTag === "veg" || item.dietaryTag === "jain";
      return true;
    });

    const nonDietaryTokens = queryTokens.filter(
      (t) => !((wantsVegOnly || wantsJainOnly) && (t === "veg" || t === "jain"))
    );

    const scoredMatches = eligibleItems
      .map((item) => {
        const primaryHaystacks = [
          normalizeMenuText(item.nameEn),
          normalizeMenuText(item.nameHi ?? ""),
          normalizeMenuText(item.nameBn ?? ""),
          ...item.searchAliases.map((a) => normalizeMenuText(a)),
        ]
          .filter(Boolean)
          .map((h) => h.split(" ").map(canonicalizeFoodToken).join(" "));
        const primaryTokenSet = new Set(primaryHaystacks.flatMap((h) => h.split(" ")));

        if (queriedIngredients.length > 0) {
          const hasPrimaryIngredient = queriedIngredients.some(
            (ing) =>
              primaryTokenSet.has(ing) || primaryHaystacks.some((h) => h.includes(ing))
          );
          if (!hasPrimaryIngredient) {
            return { item, hits: 0 };
          }
        }

        const primaryHits = nonDietaryTokens.filter(
          (tok) =>
            primaryTokenSet.has(tok) || primaryHaystacks.some((h) => h.includes(tok))
        ).length;
        const descHaystack = normalizeMenuText(item.descriptionEn ?? "")
          .split(" ")
          .map(canonicalizeFoodToken)
          .join(" ");
        const descHits =
          queriedIngredients.length === 0 && descHaystack
            ? nonDietaryTokens.filter((tok) => descHaystack.includes(tok)).length
            : 0;
        return { item, hits: primaryHits * 10 + descHits };
      })
      .filter((entry) => (nonDietaryTokens.length === 0 ? true : entry.hits > 0))
      .sort((a, b) => b.hits - a.hits || a.item.nameEn.localeCompare(b.item.nameEn));

    const matchedItems = scoredMatches.map((e) => e.item);

    if (matchedItems.length === 0) {
      if (queriedIngredients.length > 0) {
        return {
          intent: "menu_query",
          reply: buildNoIngredientMatchReply(
            input.language,
            queriedIngredients,
            input.unavailableIngredientMatches ?? [],
            input.retrievedMenuItems
          ),
          candidates: [],
          allergyMentioned: false,
          uncertain: false,
        };
      }
      return {
        intent: "uncertain",
        reply: localizedUncertainReply(input.language, input.availableCategories),
        candidates: [],
        allergyMentioned: false,
        uncertain: true,
      };
    }

    const topScore = scoredMatches[0]!.hits;
    const topTiedItems = scoredMatches.filter((e) => e.hits === topScore).map((e) => e.item);
    const topItem = topTiedItems[0]!;

    const isBrowsePhrase =
      /\b(?:something|anything|what do you have|suggest|recommend|options|list|show)\b/i.test(
        normalized
      ) || /\b(?:kuch|wala|wali|wale)\b/i.test(normalized);

    const hasExplicitOrderWord =
      !isBrowsePhrase &&
      (ORDER_ACTION_WORDS.some((w) => normalized.includes(w) || lowerRaw.includes(w)) ||
        (/\bwant\b/i.test(normalized) && !/\b(?:something|anything)\b/i.test(normalized)));

    const sameBasePortionVariants = topTiedItems.filter(
      (i) =>
        normalizeMenuText(stripPortionOrSizeSuffix(i.nameEn)) ===
        normalizeMenuText(stripPortionOrSizeSuffix(topItem.nameEn))
    );

    if (hasExplicitOrderWord && sameBasePortionVariants.length > 1) {
      const portionsList = sameBasePortionVariants
        .map((i) => `${localizedItemName(i, input.language)} (₹${Math.round(i.pricePaise / 100)})`)
        .join(", ");
      const reply =
        input.language === "hi"
          ? `कौन सा पोर्शन चाहिए? ${portionsList}`
          : input.language === "bn"
            ? `কোন পোরশন নেবেন? ${portionsList}`
            : input.language === "hinglish"
              ? `Kaunsa portion chahiye? ${portionsList}`
              : `Which portion would you like? ${portionsList}`;
      return {
        intent: "menu_query",
        reply,
        candidates: [],
        allergyMentioned: false,
        uncertain: false,
      };
    }

    if (hasExplicitOrderWord) {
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

    const displayItems = topScore >= 2 ? topTiedItems : matchedItems;

    if (displayItems.length > 1) {
      const preview = displayItems
        .slice(0, 6)
        .map((i) => `${localizedItemName(i, input.language)} (₹${Math.round(i.pricePaise / 100)})`)
        .join(", ");
      const remaining = displayItems.length - 6;
      const moreSuffix =
        remaining > 0 ? ` (and ${remaining} more — ask to narrow down)` : "";
      const reply =
        input.language === "hi"
          ? `ये विकल्प उपलब्ध हैं: ${preview}${moreSuffix}। इनमें से कौन-सा जोड़ें?`
          : input.language === "bn"
            ? `এই পদগুলো আছে: ${preview}${moreSuffix}। কোনটি যোগ করব?`
            : input.language === "hinglish"
              ? `Yeh options available hain: ${preview}${moreSuffix}. Inmein se kaunsa add karoon?`
              : `Here are the matching dishes: ${preview}${moreSuffix}. Which one would you like to add?`;
      return {
        intent: "menu_query",
        reply,
        candidates: [],
        allergyMentioned: false,
        uncertain: false,
      };
    }

    const displayItem = displayItems[0]!;
    const label = localizedItemName(displayItem, input.language);
    return {
      intent: "menu_query",
      reply: `${label} — ₹${Math.round(displayItem.pricePaise / 100)} (${displayItem.dietaryTag}). Would you like to add it?`,
      candidates: [],
      allergyMentioned: false,
      uncertain: false,
    };
  }
}
