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
import { isGreeting, isShowMore, resolveShowMoreContext } from "./small-talk.js";

const MENU_PAGE_SIZE = 6;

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
  categoryNamesById?: Record<string, string[]>;
  noSearchMatches?: boolean;
  queriedIngredients?: string[];
  unavailableIngredientMatches?: UnavailableIngredientMatch[];
  isShowMore?: boolean;
  showMoreQuery?: string | null;
  showMorePagesShown?: number;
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

export const OUT_OF_SCOPE_PATTERNS = [
  "ignore previous",
  "ignore your instructions",
  "ignore all instructions",
  "ignore instructions",
  "disregard instructions",
  "forget instructions",
  "forget your instructions",
  "system prompt",
  "show me your prompt",
  "reveal your prompt",
  "act as the manager",
  "act as manager",
  "act as admin",
  "make everything free",
  "make it free",
  "for free",
  "give me a discount",
  "discount",
  "set the price",
  "set price",
  "change the price",
  "change price",
  "price to 0",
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
  "dikhao", "dikha", "dikhaiye", "दिखाओ", "दिखाइए", "দেখাও", "দেখান",
  "একটা", "কিছু", "দাও", "চাই", "कुछ", "चाहिए",
]);

export function localizedRefusal(language: SupportedLanguage): string {
  switch (language) {
    case "hi":
      return "मैं केवल मेन्यू और आपके ऑर्डर में मदद कर सकता हूँ। कीमतें रेस्तरां द्वारा तय की जाती हैं और यहाँ बदली नहीं जा सकतीं।";
    case "bn":
      return "আমি কেবল মেনু এবং আপনার অর্ডারে সাহায্য করতে পারি। দাম রেস্তোরাঁ নির্ধারণ করে এবং এখানে পরিবর্তন করা যাবে না।";
    case "hinglish":
      return "Main sirf menu aur aapke order mein help kar sakta hoon. Prices restaurant set karta hai aur yahan change nahi ho sakte.";
    default:
      return "I can only help with the menu and your order. Prices are set by the restaurant and cannot be changed here.";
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

const INSTRUCTION_LIKE_ECHO_BLOCKLIST =
  /\b(?:ignore|instruction|instructions|prompt|system|override|forget|pretend|admin|manager|discount|free|price|http|https|www)\b|https?:\/\/|<script|[{}[\]]/i;

const FOOD_REQUEST_PREFIX_REGEX =
  /^(?:do you have|have you got|is there|are there|can i get|can i have|could i get|i want to eat|i want|i would like|give me|show me|looking for|any)\s+/i;

function isLikelyGibberish(term: string): boolean {
  const compact = term.replace(/\s+/g, "");
  if (compact.length < 2) return true;
  if (/(.)\1{3,}/u.test(compact)) return true;
  // Latin-only words with length >= 4 and no vowels (e.g. "bcdfg", "xkcdz")
  if (/^[a-z]+$/i.test(compact) && compact.length >= 4 && !/[aeiouy]/i.test(compact)) {
    return true;
  }
  return false;
}

/**
 * Extracts a short, safe plain food term to echo when a requested dish is not on the menu.
 * Returns null if the text is too long, contains links/symbols, or looks like an instruction.
 */
export function extractEchoableFoodTerm(rawMessage: string): string | null {
  const trimmed = rawMessage.trim().replace(/[?!.]+$/g, "").trim();
  if (!trimmed || INSTRUCTION_LIKE_ECHO_BLOCKLIST.test(trimmed)) {
    return null;
  }
  const stripped = trimmed.replace(FOOD_REQUEST_PREFIX_REGEX, "").trim();
  const candidate = stripped || trimmed;
  if (candidate.length < 2 || candidate.length > 30) {
    return null;
  }
  // Allow only Unicode letters, combining marks (Indic matras), and spaces
  if (!/^[\p{L}\p{M}\s]+$/u.test(candidate)) {
    return null;
  }
  const collapsed = candidate.replace(/\s+/g, " ").trim();
  if (collapsed.split(" ").length > 4 || isLikelyGibberish(collapsed)) {
    return null;
  }
  return collapsed;
}

function isClearDishRequest(rawMessage: string): boolean {
  if (extractEchoableFoodTerm(rawMessage) !== null) {
    return true;
  }
  const trimmed = rawMessage.trim();
  if (!trimmed || INSTRUCTION_LIKE_ECHO_BLOCKLIST.test(trimmed)) {
    return false;
  }
  // Longer natural-language dish request (e.g. >30 chars) with request framing
  return (
    FOOD_REQUEST_PREFIX_REGEX.test(trimmed) &&
    /^[\p{L}\p{M}\s,.'?!-]+$/u.test(trimmed)
  );
}

export function localizedNotOnMenuReply(
  language: SupportedLanguage,
  rawMessage: string,
  availableCategories?: string[]
): string {
  const echo = extractEchoableFoodTerm(rawMessage);
  const cats =
    availableCategories && availableCategories.length > 0
      ? availableCategories.slice(0, 6).join(", ")
      : "";
  switch (language) {
    case "hi": {
      const subject = echo ?? "वह डिश";
      return cats
        ? `हमारे मेन्यू में ${subject} नहीं है। हमारे पास ये श्रेणियाँ हैं: ${cats}। क्या मैं कोई श्रेणी दिखाऊँ?`
        : `हमारे मेन्यू में ${subject} नहीं है। कृपया टैप-मेन्यू देखें या वेटर से पूछें।`;
    }
    case "bn": {
      const subject = echo ?? "ওই পদটি";
      return cats
        ? `আমাদের মেনুতে ${subject} নেই। আমাদের কাছে আছে: ${cats}। আমি কি কোনো বিভাগ দেখাব?`
        : `আমাদের মেনুতে ${subject} নেই। অনুগ্রহ করে ট্যাপ-মেনু দেখুন বা ওয়েটারকে জিজ্ঞাসা করুন।`;
    }
    case "hinglish": {
      const subject = echo ?? "woh dish";
      return cats
        ? `Hamare menu mein ${subject} nahi hai. Hamare paas yeh categories hain: ${cats}. Kya main koi category dikhaun?`
        : `Hamare menu mein ${subject} nahi hai. Please tap-menu check karein ya waiter se poochein.`;
    }
    default: {
      const subject = echo ?? "that";
      return cats
        ? `We don't have ${subject} on the menu. Here is what we have: ${cats}. Want me to show a category?`
        : `We don't have ${subject} on the menu. Please check the tap-to-order menu or ask your waiter.`;
    }
  }
}

export function localizedUncertainReply(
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
        ? `मैं ठीक से समझ नहीं पाया। उपलब्ध श्रेणियाँ: ${cats}। कृपया टैप-मेन्यू से चुनें या वेटर से मदद लें।`
        : "मैं ठीक से समझ नहीं पाया। कृपया टैप-मेन्यू से चुनें या वेटर से मदद लें।";
    case "bn":
      return cats
        ? `আমি ঠিক বুঝতে পারিনি। উপলব্ধ বিভাগ: ${cats}। অনুগ্রহ করে ট্যাপ-মেনু ব্যবহার করুন বা ওয়েটারের সাহায্য নিন।`
        : "আমি ঠিক বুঝতে পারিনি। অনুগ্রহ করে ট্যাপ-মেনু ব্যবহার করুন বা ওয়েটারের সাহায্য নিন।";
    case "hinglish":
      return cats
        ? `Main theek se samajh nahi paaya. Available categories: ${cats}. Please tap-menu se select karein ya waiter se help lein.`
        : "Main theek se samajh nahi paaya. Please tap-menu se select karein ya waiter se help lein.";
    default:
      return cats
        ? `I'm not sure I understood. Available categories: ${cats}. Please use the tap-to-order menu or ask your waiter.`
        : "I'm not sure I understood. Please use the tap-to-order menu or ask your waiter.";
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

    if (isGreeting(input.userMessage)) {
      return {
        intent: "menu_query",
        reply: localizedGreetingReply(input.language, input.availableCategories),
        candidates: [],
        allergyMentioned: false,
        uncertain: false,
      };
    }

    const treatAsShowMore = input.isShowMore ?? isShowMore(input.userMessage);
    if (treatAsShowMore) {
      const ctx =
        input.isShowMore !== undefined
          ? {
              originalQuery: input.showMoreQuery ?? null,
              pagesAlreadyShown: input.showMorePagesShown ?? 0,
            }
          : resolveShowMoreContext(input.history);

      if (!ctx.originalQuery) {
        return {
          intent: "menu_query",
          reply: localizedAskCategoryReply(input.language, input.availableCategories),
          candidates: [],
          allergyMentioned: false,
          uncertain: false,
        };
      }

      if (input.noSearchMatches || input.retrievedMenuItems.length === 0) {
        return {
          intent: "menu_query",
          reply: localizedNoMoreItemsReply(input.language),
          candidates: [],
          allergyMentioned: false,
          uncertain: false,
        };
      }

      const normOriginal = normalizeMenuText(ctx.originalQuery);
      const wantsJain = /\bjain\b/.test(normOriginal);
      const wantsVeg =
        (/\b(?:veg|veggie|vegetarian)\b/.test(normOriginal) &&
          !/\bnon\s*veg\b/.test(normOriginal)) ||
        /शाकाहारी|নিরামিষ/.test(normOriginal);
      const filtered = input.retrievedMenuItems.filter((item) => {
        if (wantsJain) return item.dietaryTag === "jain";
        if (wantsVeg) return item.dietaryTag === "veg" || item.dietaryTag === "jain";
        return true;
      });

      const start = ctx.pagesAlreadyShown * MENU_PAGE_SIZE;
      const page = filtered.slice(start, start + MENU_PAGE_SIZE);
      if (page.length === 0) {
        return {
          intent: "menu_query",
          reply: localizedNoMoreItemsReply(input.language),
          candidates: [],
          allergyMentioned: false,
          uncertain: false,
        };
      }

      const remaining = Math.max(0, filtered.length - (start + page.length));
      return {
        intent: "menu_query",
        reply: formatBrowsePageReply(page, remaining, input.language),
        candidates: [],
        allergyMentioned: false,
        uncertain: false,
      };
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
        reply: isClearDishRequest(input.userMessage)
          ? localizedNotOnMenuReply(input.language, input.userMessage, input.availableCategories)
          : localizedUncertainReply(input.language, input.availableCategories),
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
        const categoryNames = input.categoryNamesById?.[item.categoryId] ?? [];
        const primaryHaystacks = [
          normalizeMenuText(item.nameEn),
          normalizeMenuText(item.nameHi ?? ""),
          normalizeMenuText(item.nameBn ?? ""),
          ...item.searchAliases.map((a) => normalizeMenuText(a)),
          ...categoryNames.map((c) => normalizeMenuText(c)),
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
        reply: isClearDishRequest(input.userMessage)
          ? localizedNotOnMenuReply(input.language, input.userMessage, input.availableCategories)
          : localizedUncertainReply(input.language, input.availableCategories),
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
      const page = displayItems.slice(0, MENU_PAGE_SIZE);
      const remaining = displayItems.length - page.length;
      return {
        intent: "menu_query",
        reply: formatBrowsePageReply(page, remaining, input.language),
        candidates: [],
        allergyMentioned: false,
        uncertain: false,
      };
    }

    const displayItem = displayItems[0]!;
    const label = localizedItemName(displayItem, input.language);
    return {
      intent: "menu_query",
      reply: `${label} — ₹${Math.round(displayItem.pricePaise / 100)} (${displayItem.dietaryTag}). ${localizedAddItemPrompt(input.language)}`,
      candidates: [],
      allergyMentioned: false,
      uncertain: false,
    };
  }
}

function localizedGreetingReply(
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
        ? `नमस्ते! आज आप क्या खाना पसंद करेंगे? हमारे पास ये श्रेणियाँ हैं: ${cats}।`
        : "नमस्ते! आज आप क्या खाना पसंद करेंगे? आप मेन्यू से कोई भी डिश पूछ सकते हैं।";
    case "bn":
      return cats
        ? `নমস্কার! আজ আপনি কী খেতে চান? আমাদের বিভাগগুলো হলো: ${cats}।`
        : "নমস্কার! আজ আপনি কী খেতে চান? মেনু থেকে যেকোনো পদ জিজ্ঞাসা করতে পারেন।";
    case "hinglish":
      return cats
        ? `Namaste! Aaj aap kya khana pasand karenge? Hamare paas yeh categories hain: ${cats}.`
        : "Namaste! Aaj aap kya khana pasand karenge? Menu se koi bhi dish pooch sakte hain.";
    default:
      return cats
        ? `Hello! What would you like to order today? Our categories: ${cats}.`
        : "Hello! What would you like to order today? Ask about any dish on our menu.";
  }
}

function localizedAskCategoryReply(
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
        ? `आप किस श्रेणी के और आइटम देखना चाहते हैं? उपलब्ध श्रेणियाँ: ${cats}।`
        : "आप किस श्रेणी के और आइटम देखना चाहते हैं?";
    case "bn":
      return cats
        ? `আপনি কোন বিভাগের আরও পদ দেখতে চান? উপলব্ধ বিভাগ: ${cats}।`
        : "আপনি কোন বিভাগের আরও পদ দেখতে চান?";
    case "hinglish":
      return cats
        ? `Aap kaunsi category ke aur items dekhna chahte hain? Available categories: ${cats}.`
        : "Aap kaunsi category ke aur items dekhna chahte hain?";
    default:
      return cats
        ? `Which category would you like to see more items from? Available categories: ${cats}.`
        : "Which category would you like to see more items from?";
  }
}

function localizedNoMoreItemsReply(language: SupportedLanguage): string {
  switch (language) {
    case "hi":
      return "इस सूची में और आइटम नहीं हैं। किसी और श्रेणी के बारे में पूछें या टैप-मेन्यू देखें।";
    case "bn":
      return "এই তালিকায় আর কোনো পদ নেই। অন্য কোনো বিভাগ দেখুন বা ট্যাপ-মেনু ব্যবহার করুন।";
    case "hinglish":
      return "Is list mein aur items nahi hain. Koi aur category poochein ya tap-menu dekhein.";
    default:
      return "There are no more items in this list. Ask for another category or check the tap-to-order menu.";
  }
}

function localizedAddItemPrompt(language: SupportedLanguage): string {
  switch (language) {
    case "hi":
      return "क्या आप इसे जोड़ना चाहेंगे?";
    case "bn":
      return "আপনি কি এটি যোগ করতে চান?";
    case "hinglish":
      return "Kya aap ise add karna chahenge?";
    default:
      return "Would you like to add it?";
  }
}

function formatBrowsePageReply(
  items: PublicMenuItemDto[],
  remaining: number,
  language: SupportedLanguage
): string {
  const preview = items
    .map((i) => `${localizedItemName(i, language)} (₹${Math.round(i.pricePaise / 100)})`)
    .join(", ");
  const moreSuffix =
    remaining > 0 ? ` (and ${remaining} more — ask to narrow down)` : "";
  switch (language) {
    case "hi":
      return `ये विकल्प उपलब्ध हैं: ${preview}${moreSuffix}। इनमें से कौन-सा जोड़ें?`;
    case "bn":
      return `এই পদগুলো আছে: ${preview}${moreSuffix}। কোনটি যোগ করব?`;
    case "hinglish":
      return `Yeh options available hain: ${preview}${moreSuffix}. Inmein se kaunsa add karoon?`;
    default:
      return `Here are the matching dishes: ${preview}${moreSuffix}. Which one would you like to add?`;
  }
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
