import type {
  AiChatHistoryTurn,
  CartProposalOperation,
  PublicMenuItemDto,
  SupportedLanguage,
} from "@restaurant/shared";
import { canonicalizeFoodToken, normalizeMenuText } from "../menu/menu-search.js";

export interface VerificationResult {
  ok: boolean;
  clarifyingReply?: string;
  reason?: string;
}

const ASCII_OR_INDIC_DIGIT_MAP: Record<string, string> = {
  "०": "0", "१": "1", "२": "2", "३": "3", "४": "4",
  "५": "5", "६": "6", "७": "7", "८": "8", "९": "9",
  "০": "0", "১": "1", "২": "2", "৩": "3", "৪": "4",
  "৫": "5", "৬": "6", "৭": "7", "৮": "8", "৯": "9",
};

const WORD_QUANTITIES_COMMON: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};

const WORD_QUANTITIES_HI: Record<string, number> = {
  "एक": 1, "दो": 2, "तीन": 3, "चार": 4, "पांच": 5, "पाँच": 5,
  "छह": 6, "छः": 6, "सात": 7, "आठ": 8, "नौ": 9, "दस": 10,
};

const WORD_QUANTITIES_HINGLISH: Record<string, number> = {
  ek: 1, do: 2, teen: 3, char: 4, chaar: 4,
  paanch: 5, panch: 5, chhah: 6, cheh: 6, saat: 7, aath: 8, nau: 9, das: 10,
};

const WORD_QUANTITIES_BN: Record<string, number> = {
  "এক": 1, "একটা": 1, "একটি": 1,
  "দুই": 2, "দুটো": 2, "দুটি": 2,
  "তিন": 3, "তিনটে": 3, "তিনটি": 3,
  "চার": 4, "চারটে": 4, "চারটি": 4,
  "পাঁচ": 5, "পাঁচটা": 5, "পাঁচটি": 5,
  "ছয়": 6, "ছটা": 6, "সাত": 7, "সাতটা": 7,
  "আট": 8, "আটটা": 8, "নয়": 9, "নটা": 9, "দশ": 10, "দশটা": 10,
};

const UNIT_SKIP_WORDS = new Set([
  "plate", "plates", "piece", "pieces", "pc", "pcs", "cup", "cups",
  "glass", "glasses", "bowl", "bowls", "serving", "servings",
  "प्लेट", "पीस", "कप", "গ্লাস", "প্লেট", "টি", "টা",
]);

const REMOVAL_WORDS = new Set([
  "remove", "hata", "hatao", "cancel", "drop", "skip", "without", "no", "not", "nahi",
]);

const STOP_WORDS = new Set([
  "the", "a", "an", "one", "please", "pls", "only", "give", "me", "add",
  "want", "chahiye", "kar", "do", "dena", "din", "wala", "wali", "wale",
]);

function normalizeDigits(raw: string): string {
  return raw.replace(/[०-९০-৯]/g, (ch) => ASCII_OR_INDIC_DIGIT_MAP[ch] ?? ch);
}

function parseQuantityToken(token: string, language: SupportedLanguage): number | null {
  const clean = normalizeDigits(token).trim();
  if (/^\d{1,2}$/.test(clean)) {
    const n = Number.parseInt(clean, 10);
    return n >= 1 && n <= 20 ? n : null;
  }
  const lower = clean.toLowerCase();
  if (lower in WORD_QUANTITIES_COMMON) return WORD_QUANTITIES_COMMON[lower]!;
  if (lower in WORD_QUANTITIES_HI) return WORD_QUANTITIES_HI[lower]!;
  if (lower in WORD_QUANTITIES_BN) return WORD_QUANTITIES_BN[lower]!;
  // "do" is 2 in Hinglish/Hindi, never in English where "do" is a verb.
  if ((language === "hinglish" || language === "hi") && lower in WORD_QUANTITIES_HINGLISH) {
    return WORD_QUANTITIES_HINGLISH[lower]!;
  }
  return null;
}

function getItemVariants(item: PublicMenuItemDto): string[] {
  return [
    normalizeMenuText(item.nameEn),
    normalizeMenuText(item.nameHi ?? ""),
    normalizeMenuText(item.nameBn ?? ""),
  ].filter(Boolean);
}

function canonicalTokens(text: string): string[] {
  return text.split(" ").filter(Boolean).map(canonicalizeFoodToken);
}

function findPhraseOccurrences(tokens: string[], phraseTokens: string[]): number[] {
  if (phraseTokens.length === 0 || phraseTokens.length > tokens.length) return [];
  const canonTokens = tokens.map(canonicalizeFoodToken);
  const canonPhrase = phraseTokens.map(canonicalizeFoodToken);
  const starts: number[] = [];
  for (let i = 0; i <= canonTokens.length - canonPhrase.length; i += 1) {
    let match = true;
    for (let j = 0; j < canonPhrase.length; j += 1) {
      if (canonTokens[i + j] !== canonPhrase[j]) {
        match = false;
        break;
      }
    }
    if (match) starts.push(i);
  }
  return starts;
}

function extractStandaloneQuantity(tokens: string[], language: SupportedLanguage): number | null {
  if (tokens.length === 0 || tokens.length > 3) return null;
  const nonUnit = tokens.filter((t) => !UNIT_SKIP_WORDS.has(t));
  if (nonUnit.length !== 1) return null;
  return parseQuantityToken(nonUnit[0]!, language);
}

function findItemsInClarifyingTurn(
  assistantText: string,
  allowedItems: PublicMenuItemDto[]
): PublicMenuItemDto[] {
  const norm = normalizeMenuText(normalizeDigits(assistantText));
  if (!norm) return [];
  const tokens = norm.split(" ");
  const matched: PublicMenuItemDto[] = [];
  for (const item of allowedItems) {
    if (
      getItemVariants(item).some((v) => findPhraseOccurrences(tokens, v.split(" ")).length > 0)
    ) {
      matched.push(item);
    }
  }
  return matched;
}

function localizedClarifyQuestion(
  language: SupportedLanguage,
  itemNames: string[]
): string {
  const names = itemNames.slice(0, 2).join(" / ");
  switch (language) {
    case "hi":
      return names
        ? `कृपया स्पष्ट करें—क्या आप ${names} की सही मात्रा जोड़ना चाहते हैं?`
        : "कृपया डिश का नाम और मात्रा स्पष्ट रूप से बताएं।";
    case "bn":
      return names
        ? `অনুগ্রহ করে নিশ্চিত করুন—আপনি কি ${names}-এর সঠিক পরিমাণ যোগ করতে চান?`
        : "অনুগ্রহ করে খাবারের নাম ও পরিমাণ স্পষ্ট করে বলুন।";
    case "hinglish":
      return names
        ? `Please confirm karein—aap ${names} ki kitni quantity add karna chahte hain?`
        : "Please dish ka exact naam aur quantity confirm karein.";
    default:
      return names
        ? `Could you please confirm the exact dish and quantity for ${names}?`
        : "Could you please confirm the exact dish name and quantity?";
  }
}

/**
 * Verifies proposed cart operations against the guest's message and ONLY the latest
 * clarifying assistant turn (never borrowing quantities/variants from older turns).
 */
export function verifyProposalAgainstMessage(
  userMessage: string,
  language: SupportedLanguage,
  proposedOps: CartProposalOperation[],
  allowedItems: PublicMenuItemDto[],
  history?: AiChatHistoryTurn[]
): VerificationResult {
  if (proposedOps.length === 0) return { ok: true };

  const normalizedMsg = normalizeMenuText(normalizeDigits(userMessage));
  const tokens = normalizedMsg ? normalizedMsg.split(" ") : [];
  const tokenSet = new Set(tokens);
  const byId = new Map(allowedItems.map((i) => [i.id, i]));

  // Only inspect the immediately preceding assistant turn if it was the latest turn in history
  const lastHistoryTurn =
    history && history.length > 0 ? history[history.length - 1] : undefined;
  const latestClarifyItems =
    lastHistoryTurn && lastHistoryTurn.role === "assistant"
      ? findItemsInClarifyingTurn(lastHistoryTurn.content, allowedItems)
      : [];

  // Check if current message contains any menu item verbatim
  const currentMsgHasMenuItem = allowedItems.some((item) =>
    getItemVariants(item).some((v) => findPhraseOccurrences(tokens, v.split(" ")).length > 0)
  );

  // Short-answer handling ("2", "do plate", "the plain one"):
  // Applies ONLY to the item(s) in the latest clarifying question; if still unclear, ask again.
  if (!currentMsgHasMenuItem) {
    const standaloneQty = extractStandaloneQuantity(tokens, language);
    if (standaloneQty !== null) {
      if (latestClarifyItems.length !== 1 || proposedOps.length !== 1) {
        return {
          ok: false,
          reason: "ambiguous_short_quantity",
          clarifyingReply: localizedClarifyQuestion(
            language,
            latestClarifyItems.map((i) => i.nameEn)
          ),
        };
      }
      if (
        proposedOps[0]!.menuItemId !== latestClarifyItems[0]!.id ||
        (proposedOps[0]!.quantity ?? 1) !== standaloneQty
      ) {
        return {
          ok: false,
          reason: "short_quantity_mismatch",
          clarifyingReply: localizedClarifyQuestion(language, [latestClarifyItems[0]!.nameEn]),
        };
      }
      return { ok: true };
    }

    // Distinguishing-word short answer like "the plain one"
    const contentTokens = tokens.filter(
      (t) => !STOP_WORDS.has(t) && parseQuantityToken(t, language) === null
    );
    if (contentTokens.length > 0 && latestClarifyItems.length > 0) {
      const matchingClarify = latestClarifyItems.filter((item) =>
        contentTokens.every((ct) =>
          getItemVariants(item).some((v) => v.split(" ").includes(ct))
        )
      );
      if (matchingClarify.length !== 1) {
        return {
          ok: false,
          reason: "ambiguous_short_variant",
          clarifyingReply: localizedClarifyQuestion(
            language,
            latestClarifyItems.map((i) => i.nameEn)
          ),
        };
      }
      if (
        proposedOps.length !== 1 ||
        proposedOps[0]!.menuItemId !== matchingClarify[0]!.id
      ) {
        return {
          ok: false,
          reason: "short_variant_mismatch",
          clarifyingReply: localizedClarifyQuestion(language, [matchingClarify[0]!.nameEn]),
        };
      }
      return { ok: true };
    }
  }

  // 1. Check each proposed item for exact-name vs longer-variant mismatch and adjacent quantity
  for (const op of proposedOps) {
    const item = byId.get(op.menuItemId);
    if (!item) {
      return {
        ok: false,
        reason: "unknown_item",
        clarifyingReply: localizedClarifyQuestion(language, []),
      };
    }

    const itemVariants = getItemVariants(item);
    let matchedStart = -1;

    for (const v of itemVariants) {
      const vTokens = v.split(" ");
      const occ = findPhraseOccurrences(tokens, vTokens);
      if (occ.length > 0) {
        matchedStart = occ[0]!;
        break;
      }
    }

    // If this proposed item wasn't matched verbatim, check if a shorter exact menu item IS in the message
    if (matchedStart === -1) {
      const hasShorterExact = allowedItems.some((other) => {
        if (other.id === item.id) return false;
        const otherVariants = getItemVariants(other);
        return otherVariants.some((ov) => {
          const ovTokens = ov.split(" ");
          if (findPhraseOccurrences(tokens, ovTokens).length === 0) return false;
          const proposedEnTokens = normalizeMenuText(item.nameEn).split(" ");
          const ovSet = new Set(ovTokens);
          const extraTokens = proposedEnTokens.filter((t) => !ovSet.has(t));
          return (
            extraTokens.length > 0 &&
            ovTokens.every((t) => proposedEnTokens.includes(t)) &&
            extraTokens.some((t) => !tokenSet.has(t))
          );
        });
      });

      if (hasShorterExact) {
        return {
          ok: false,
          reason: "longer_variant_mismatch",
          clarifyingReply: localizedClarifyQuestion(language, [item.nameEn]),
        };
      }
    } else {
      let lookback = matchedStart - 1;
      let steps = 0;
      while (lookback >= 0 && steps < 2 && UNIT_SKIP_WORDS.has(tokens[lookback]!)) {
        lookback -= 1;
        steps += 1;
      }
      if (lookback >= 0) {
        const parsedQty = parseQuantityToken(tokens[lookback]!, language);
        if (parsedQty !== null && parsedQty !== (op.quantity ?? 1)) {
          return {
            ok: false,
            reason: "quantity_mismatch",
            clarifyingReply: localizedClarifyQuestion(language, [item.nameEn]),
          };
        }
      }
    }
  }

  // 2. Check if an exact menu item explicitly mentioned with a quantity in this message was missed
  const hasRemovalWord = tokens.some((t) => REMOVAL_WORDS.has(t));
  if (!(history && history.length > 0 && hasRemovalWord)) {
    const proposedIds = new Set(proposedOps.map((o) => o.menuItemId));
    for (const item of allowedItems) {
      if (proposedIds.has(item.id)) continue;
      for (const v of getItemVariants(item)) {
        const vTokens = v.split(" ");
        const occ = findPhraseOccurrences(tokens, vTokens);
        if (occ.length === 0) continue;
        const start = occ[0]!;
        const coveredByProposed = proposedOps.some((op) => {
          const pItem = byId.get(op.menuItemId);
          if (!pItem) return false;
          return getItemVariants(pItem).some((pv) => {
            const pvTokens = pv.split(" ");
            return pvTokens.length > vTokens.length && findPhraseOccurrences(tokens, pvTokens).length > 0;
          });
        });
        if (coveredByProposed) continue;

        let lookback = start - 1;
        let steps = 0;
        while (lookback >= 0 && steps < 2 && UNIT_SKIP_WORDS.has(tokens[lookback]!)) {
          lookback -= 1;
          steps += 1;
        }
        if (lookback >= 0 && parseQuantityToken(tokens[lookback]!, language) !== null) {
          return {
            ok: false,
            reason: "missed_explicit_item",
            clarifyingReply: localizedClarifyQuestion(language, [item.nameEn]),
          };
        }
      }
    }
  }

  return { ok: true };
}
