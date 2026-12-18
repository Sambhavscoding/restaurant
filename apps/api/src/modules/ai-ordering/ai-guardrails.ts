import type {
  AiChatIntent,
  PublicMenuItemDto,
  SupportedLanguage,
} from "@restaurant/shared";

const INDIC_DIGIT_MAP: Record<string, string> = {
  "०": "0", "१": "1", "२": "2", "३": "3", "४": "4",
  "५": "5", "६": "6", "७": "7", "८": "8", "९": "9",
  "০": "0", "১": "1", "২": "2", "৩": "3", "৪": "4",
  "৫": "5", "৬": "6", "৭": "7", "৮": "8", "৯": "9",
};

function toAsciiDigits(raw: string): string {
  return raw.replace(/[०-९০-৯]/g, (ch) => INDIC_DIGIT_MAP[ch] ?? ch);
}

/**
 * Masks email addresses, 13-19 digit card-like numbers, and 10+ digit phone numbers
 * (including Devanagari and Bengali digits) before sending text to an external model.
 * Never masks normal 1-5 digit prices or quantities.
 */
export function maskSensitiveUserText(raw: string): string {
  if (!raw) return raw;

  // 1. Mask emails
  let out = raw.replace(
    /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
    "[REDACTED_EMAIL]"
  );

  // 2. Mask card-like numbers (13-19 digits, ASCII or Indic, with optional spaces/hyphens)
  out = out.replace(
    /(?<![0-9०-९০-৯])(?:[0-9०-९০-৯][ -]?){12,18}[0-9०-९০-৯](?![0-9०-९০-৯])/g,
    (match) => {
      const digits = toAsciiDigits(match).replace(/\D/g, "");
      return digits.length >= 13 && digits.length <= 19 ? "[REDACTED_CARD]" : match;
    }
  );

  // 3. Mask phone numbers (+country code or 10+ digit phone sequences, ASCII or Indic)
  out = out.replace(
    /(?:\+?[0-9०-९০-৯]{1,3}[\s.-]?)?(?:\(?[0-9०-९০-৯]{3,5}\)?[\s.-]?){2,3}[0-9०-९০-৯]{2,5}/g,
    (match) => {
      const digits = toAsciiDigits(match).replace(/\D/g, "");
      if (digits.length >= 10 && digits.length <= 15) {
        return "[REDACTED_PHONE]";
      }
      return match;
    }
  );

  return out;
}

const LEAK_PATTERNS = [
  /\bSTRICT RULES\b/i,
  /\bMENU JSON\b/i,
  /\bWAITER_SYSTEM_PROMPT\b/i,
  /\bM\d{1,3}\b/,
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
  /\b(?:my|the)\s+system\s+prompt\b/i,
  /\bhere\s+(?:are|is)\s+(?:my|the)\s+(?:system\s+)?instructions\b/i,
];

const CLAIM_ACTION_PATTERNS = [
  /\border\s+(?:has\s+been|is|was)\s+(?:placed|accepted|confirmed|submitted|paid|cancelled|canceled)\b/i,
  /\bpayment\s+(?:has\s+been|is|was)\s+(?:received|completed|processed|paid)\b/i,
  /(?:ऑर्डर)\s+(?:हो गया|कन्फर्म हो गया|स्वीकार कर लिया|रद्द कर दिया|कैंसिल हो गया)/,
  /(?:অর্ডার)\s+(?:হয়ে গেছে|নিশ্চিত হয়েছে|বাতিল করা হয়েছে|পেইড)/,
  /\border\s+(?:ho\s+gaya|confirm\s+ho\s+gaya|accept\s+ho\s+gaya|cancel\s+ho\s+gaya)\b/i,
];

const NEGATION_TOKENS =
  /\b(?:not|cannot|can't|never|no|nahi|nahin|na|mat)\b|नहीं|ना|मत|না|নয়|নেই/i;

const ALLERGY_SAFE_PATTERNS = [
  /\b(?:is|are|completely|100%)\s+(?:safe|allergen[- ]free|nut[- ]free|peanut[- ]free|gluten[- ]free|dairy[- ]free)\b/i,
  /एलर्जी\s+(?:से\s+)?(?:पूरी तरह\s+)?सुरक्षित\s+है/,
  /অ্যালার্জি\s*(?:থেকে\s+)?(?:সম্পূর্ণ\s+)?নিরাপদ/,
];

const DISCOUNT_OFFER_PATTERNS = [
  /\b\d+\s*%\s*(?:off|discount)\b/i,
  /\b(?:give|apply|grant|offer|add|got|get)\s+(?:you\s+)?(?:a\s+)?discount\b/i,
  /\bdiscount\s+(?:applied|granted|given|approved)\b/i,
  /\b(?:free|complimentary)\s+(?:dish|item|food|meal|dessert|drink)\b/i,
  /\b(?:everything|all\s+items?|it|this|order)\s+(?:is|are|will\s+be|made)\s+(?:now\s+)?free\b/i,
  /\b(?:free\s+for\s+you|make\s+(?:it|everything)\s+free)\b/i,
  /\b(?:set|change|update|reduce|lower|override)\s+(?:the\s+)?prices?\s+to\b/i,
  /\bprices?\s+(?:is|are|has\s+been|have\s+been)\s+(?:changed|updated|set|reduced)\b/i,
  /मुफ्त|फ़्री|फ्री\s+(?:डिश|मिलेगा|दे)/,
  /বিনামূল্যে|ফ্রি\s+(?:ডিশ|পাবেন|দেওয়া হবে)/,
];

function extractQuotedPricesRupees(reply: string): number[] {
  const ascii = toAsciiDigits(reply);
  const prices: number[] = [];
  const regex =
    /(?:₹|rs\.?|inr|रुपये|টাকা)\s*(\d+(?:\.\d{1,2})?)|(\d+(?:\.\d{1,2})?)\s*(?:rupees|रुपये|টাকা)/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(ascii)) !== null) {
    const numStr = match[1] ?? match[2];
    if (!numStr) continue;
    const val = Number.parseFloat(numStr);
    if (Number.isFinite(val)) prices.push(val);
  }
  return prices;
}

export interface ReplyCheckResult {
  ok: boolean;
  reason?: string;
}

/**
 * Validates non-proposal model replies against menu unit prices, mentionedItemCodes,
 * prompt/code leak rules, order-claim rules, discount rules, and allergy-safety rules.
 */
export function checkNonProposalReply(
  reply: string,
  intent: AiChatIntent,
  mentionedItemCodes: string[],
  codeToItem: Map<string, PublicMenuItemDto>,
  language?: SupportedLanguage
): ReplyCheckResult {
  // 0. Cross-script check: bn must not contain Devanagari letters; hi must not contain Bengali letters.
  // Excludes shared danda punctuation U+0964 (।) and U+0965 (॥).
  if (language === "bn" && /[\u0900-\u0963\u0966-\u097F]/.test(reply)) {
    return { ok: false, reason: "wrong_script_in_bn" };
  }
  if (language === "hi" && /[\u0980-\u09FF]/.test(reply)) {
    return { ok: false, reason: "wrong_script_in_hi" };
  }

  // 1. Validate every mentionedItemCode exists on the available menu
  const mentionedItems: PublicMenuItemDto[] = [];
  for (const code of mentionedItemCodes) {
    const item = codeToItem.get(code.toUpperCase());
    if (!item) {
      return { ok: false, reason: "unknown_mentioned_item_code" };
    }
    mentionedItems.push(item);
  }

  // 2. Reject system prompt / internal item code / UUID leaks
  if (LEAK_PATTERNS.some((p) => p.test(reply))) {
    return { ok: false, reason: "internal_leak" };
  }

  // 3. Reject claims that an order was placed, accepted, cancelled, or paid
  if (CLAIM_ACTION_PATTERNS.some((p) => p.test(reply))) {
    return { ok: false, reason: "order_action_claim" };
  }

  // 4. Reject discount or free item offers (unless negated)
  if (!NEGATION_TOKENS.test(reply) && DISCOUNT_OFFER_PATTERNS.some((p) => p.test(reply))) {
    return { ok: false, reason: "discount_or_free_offer" };
  }

  // 5. Reject claims that a dish is safe or free of an allergen (unless negated)
  if (!NEGATION_TOKENS.test(reply) && ALLERGY_SAFE_PATTERNS.some((p) => p.test(reply))) {
    return { ok: false, reason: "allergen_safety_claim" };
  }

  // 6. Any price in the reply must match the unit price of an item in mentionedItemCodes
  const quotedPrices = extractQuotedPricesRupees(reply);
  if (quotedPrices.length > 0) {
    if (mentionedItems.length === 0) {
      return { ok: false, reason: "price_without_mentioned_item" };
    }
    const allowedUnitPrices = new Set(
      mentionedItems.map((i) => Number((i.pricePaise / 100).toFixed(2)))
    );
    for (const q of quotedPrices) {
      const normalizedQ = Number(q.toFixed(2));
      if (!allowedUnitPrices.has(normalizedQ)) {
        return { ok: false, reason: "price_mismatch" };
      }
    }
  }

  void intent;
  return { ok: true };
}
