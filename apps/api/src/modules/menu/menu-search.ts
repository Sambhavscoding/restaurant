import type {
  MenuCategoryDto,
  MenuItemDto,
  UnavailableIngredientMatch,
} from "@restaurant/shared";

export const MAX_SEARCH_ALIASES = 15;
export const MAX_ALIAS_LENGTH = 40;

export class MenuValidationError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode = 400
  ) {
    super(message);
  }
}

/**
 * Normalizes menu text / Hinglish queries by NFKD-decomposing diacritics,
 * lowercasing, removing punctuation (while preserving Indic combining marks),
 * and collapsing whitespace.
 */
export function normalizeMenuText(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const FOOD_SPELLING_CANONICAL: Record<string, string> = {
  biriyani: "biryani",
  briyani: "biryani",
  biryani: "biryani",
  tanduri: "tandoori",
  tandoori: "tandoori",
  kabab: "kabab",
  kebab: "kabab",
  kosha: "kasha",
  kasha: "kasha",
  mughli: "mughlai",
  mughlai: "mughlai",
  parota: "paratha",
  paratha: "paratha",
  polao: "pulao",
  pulao: "pulao",
  vegetarian: "veg",
  veggie: "veg",
  veg: "veg",
};

export const MAIN_INGREDIENT_WORDS = new Set([
  "mutton", "chicken", "fish", "prawn", "prawns", "shrimp", "egg", "eggs",
  "paneer", "lamb", "beef", "pork", "crab", "lobster", "duck", "goat",
  "मटन", "चिकन", "मछली", "झींगा", "अंडा", "पनीर",
  "মাটন", "চিকেন", "মাছ", "চিংড়ি", "ডিম", "পনির",
]);

const SEARCH_STOP_WORDS = new Set([
  "hey", "hi", "hello", "i", "want", "to", "have", "eat", "something", "with",
  "what", "do", "you", "in", "for", "anything", "some", "please", "pls",
  "give", "me", "add", "order", "would", "like", "can", "get", "any",
  "of", "on", "the", "a", "an", "is", "are", "there", "show", "list",
  "menu", "dish", "dishes", "item", "items", "recommend", "suggest",
  "wala", "wali", "wale", "kuch", "chahiye", "hai", "kya", "mein", "me",
  "একটা", "কিছু", "দাও", "চাই", "कुछ", "चाहिए",
]);

export function extractQueriedMainIngredients(rawQuery: string): string[] {
  const q = normalizeMenuText(rawQuery);
  if (!q) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const rawTok of q.split(" ")) {
    const tok = canonicalizeFoodToken(rawTok);
    if (tok && MAIN_INGREDIENT_WORDS.has(tok) && !seen.has(tok)) {
      seen.add(tok);
      out.push(tok);
    }
  }
  return out;
}

export function canonicalizeFoodToken(token: string): string {
  return FOOD_SPELLING_CANONICAL[token] ?? token;
}

function canonicalizePhrase(phrase: string): string {
  return phrase
    .split(" ")
    .filter(Boolean)
    .map(canonicalizeFoodToken)
    .join(" ");
}

export function validateAndNormalizeAliases(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new MenuValidationError("INVALID_ALIASES", "searchAliases must be an array of strings.");
  }

  const seen = new Set<string>();
  const normalizedList: string[] = [];

  for (const entry of raw) {
    if (typeof entry !== "string") {
      throw new MenuValidationError("INVALID_ALIASES", "Each search alias must be a string.");
    }
    const normalized = normalizeMenuText(entry);
    if (!normalized) continue;
    if (normalized.length > MAX_ALIAS_LENGTH) {
      throw new MenuValidationError(
        "ALIAS_TOO_LONG",
        `Each search alias must be at most ${MAX_ALIAS_LENGTH} characters after normalization.`
      );
    }
    if (!seen.has(normalized)) {
      seen.add(normalized);
      normalizedList.push(normalized);
    }
  }

  if (normalizedList.length > MAX_SEARCH_ALIASES) {
    throw new MenuValidationError(
      "TOO_MANY_ALIASES",
      `A menu item can have at most ${MAX_SEARCH_ALIASES} search aliases.`
    );
  }

  return normalizedList;
}

export function normalizeAllergenTags(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new MenuValidationError("INVALID_ALLERGENS", "allergenTags must be an array of strings.");
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string") {
      throw new MenuValidationError("INVALID_ALLERGENS", "Each allergen tag must be a string.");
    }
    const clean = normalizeMenuText(entry);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      result.push(clean);
    }
  }
  return result;
}

/**
 * Deterministic menu search across available, active items in a single restaurant:
 * 1. Exact match on normalized name (EN/HI/BN) or searchAliases
 * 2. Prefix match on normalized name or searchAliases
 * 3. Contains match on normalized name, searchAliases, or description
 *
 * When `excludeAllergens` is non-empty, dishes with unverified allergen tags
 * are excluded as unsafe for allergen filtering.
 */
export function searchAvailableMenuItems(
  items: MenuItemDto[],
  rawQuery: string,
  excludeAllergens: string[] = [],
  categories: MenuCategoryDto[] = []
): MenuItemDto[] {
  const q = normalizeMenuText(rawQuery);
  const excludedSet = new Set(excludeAllergens.map(normalizeMenuText).filter(Boolean));
  const activeCategoryById = new Map<string, MenuCategoryDto>();
  const hasCategories = categories.length > 0;
  for (const cat of categories) {
    if (cat.isActive) {
      activeCategoryById.set(cat.id, cat);
    }
  }

  const eligible = items.filter((item) => {
    if (!item.isActive || !item.isAvailable) return false;
    if (hasCategories && !activeCategoryById.has(item.categoryId)) return false;
    if (excludedSet.size > 0) {
      if (!item.allergenVerified) return false;
      for (const tag of item.allergenTags) {
        if (excludedSet.has(normalizeMenuText(tag))) {
          return false;
        }
      }
    }
    return true;
  });

  if (!q) {
    return eligible;
  }

  const rawTokens = q.split(" ").filter(Boolean);
  const canonicalQ = canonicalizePhrase(q);
  const wantsJainOnly = /\bjain\b/.test(q);
  const wantsVegOnly =
    (/\b(?:veg|veggie|vegetarian)\b/.test(q) && !/\bnon\s*veg\b/.test(q)) ||
    /शाकाहारी|নিরামিষ/.test(q);

  const dietaryFiltered = eligible.filter((item) => {
    if (wantsJainOnly) return item.dietaryTag === "jain";
    if (wantsVegOnly) return item.dietaryTag === "veg" || item.dietaryTag === "jain";
    return true;
  });

  const meaningfulTokens = rawTokens
    .map(canonicalizeFoodToken)
    .filter((tok) => {
      if (!tok || SEARCH_STOP_WORDS.has(tok)) return false;
      if (/^\d{1,2}$/.test(tok)) return false;
      if ((wantsVegOnly || wantsJainOnly) && (tok === "veg" || tok === "jain")) return false;
      return true;
    });

  const cleanQ = meaningfulTokens.join(" ");

  // Pure dietary browse (e.g., "something vegetarian") with no other dish keywords
  if (meaningfulTokens.length === 0 && (wantsVegOnly || wantsJainOnly)) {
    return [...dietaryFiltered].sort((a, b) => a.nameEn.localeCompare(b.nameEn));
  }

  // Generic "show menu" browse with no dish keywords
  if (meaningfulTokens.length === 0 && rawTokens.some((t) => t === "menu")) {
    return eligible;
  }

  if (meaningfulTokens.length === 0) {
    return [];
  }

  const queriedIngredients = extractQueriedMainIngredients(rawQuery);
  const scored: Array<{ rank: number; tokenHits: number; item: MenuItemDto }> = [];

  for (const item of dietaryFiltered) {
    const cat = activeCategoryById.get(item.categoryId);
    const primaryCandidates = [
      item.nameEn,
      item.nameHi ?? "",
      item.nameBn ?? "",
      ...item.searchAliases,
      cat?.nameEn ?? "",
      cat?.nameHi ?? "",
      cat?.nameBn ?? "",
    ]
      .map(normalizeMenuText)
      .filter(Boolean)
      .map(canonicalizePhrase);

    const secondaryCandidates = [
      item.descriptionEn ?? "",
      item.descriptionHi ?? "",
      item.descriptionBn ?? "",
    ]
      .map(normalizeMenuText)
      .filter(Boolean)
      .map(canonicalizePhrase);

    const primaryTokenSet = new Set(primaryCandidates.flatMap((c) => c.split(" ")));
    const allTokenSet = new Set([
      ...primaryTokenSet,
      ...secondaryCandidates.flatMap((c) => c.split(" ")),
    ]);

    // For main-ingredient queries (e.g. "mutton", "chicken"), an item qualifies ONLY if
    // the ingredient appears in its name, verified/owner alias, or category — never description-only.
    if (queriedIngredients.length > 0) {
      const hasPrimaryIngredient = queriedIngredients.some(
        (ing) => primaryTokenSet.has(ing) || primaryCandidates.some((c) => c.includes(ing))
      );
      if (!hasPrimaryIngredient) {
        continue;
      }
    }

    const primaryHits = meaningfulTokens.filter((t) =>
      primaryTokenSet.has(t) || primaryCandidates.some((c) => c.includes(t))
    ).length;
    const totalHits = meaningfulTokens.filter((t) =>
      allTokenSet.has(t) ||
      primaryCandidates.some((c) => c.includes(t)) ||
      secondaryCandidates.some((c) => c.includes(t))
    ).length;

    let rank: number | null = null;

    if (primaryCandidates.some((c) => c === canonicalQ || (cleanQ && c === cleanQ))) {
      rank = 1;
    } else if (
      primaryCandidates.some((c) => c.startsWith(canonicalQ) || (cleanQ && c.startsWith(cleanQ)))
    ) {
      rank = 2;
    } else if (
      primaryHits === meaningfulTokens.length ||
      primaryCandidates.some((c) => c.includes(canonicalQ) || (cleanQ && c.includes(cleanQ)))
    ) {
      rank = 3;
    } else if (primaryHits > 0) {
      rank = 4;
    } else if (queriedIngredients.length === 0 && totalHits > 0) {
      rank = 5;
    }

    if (rank !== null) {
      scored.push({ rank, tokenHits: primaryHits * 10 + totalHits, item });
    }
  }

  scored.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (a.tokenHits !== b.tokenHits) return b.tokenHits - a.tokenHits;
    return a.item.nameEn.localeCompare(b.item.nameEn);
  });

  return scored.map((entry) => entry.item);
}

/**
 * Finds sold-out or inactive items whose name, aliases, or category match a queried main ingredient.
 */
export function findUnavailableIngredientMatches(
  items: MenuItemDto[],
  rawQuery: string,
  categories: MenuCategoryDto[] = []
): UnavailableIngredientMatch[] {
  const queriedIngredients = extractQueriedMainIngredients(rawQuery);
  if (queriedIngredients.length === 0) return [];

  const categoryById = new Map(categories.map((c) => [c.id, c]));
  const hasCategories = categories.length > 0;
  const matches: UnavailableIngredientMatch[] = [];

  for (const item of items) {
    const cat = categoryById.get(item.categoryId);
    const catActive = !hasCategories || Boolean(cat?.isActive);
    const isCurrentlyAvailable = item.isActive && item.isAvailable && catActive;
    if (isCurrentlyAvailable) continue;

    const primaryCandidates = [
      item.nameEn,
      item.nameHi ?? "",
      item.nameBn ?? "",
      ...item.searchAliases,
      cat?.nameEn ?? "",
      cat?.nameHi ?? "",
      cat?.nameBn ?? "",
    ]
      .map(normalizeMenuText)
      .filter(Boolean)
      .map(canonicalizePhrase);

    const primaryTokenSet = new Set(primaryCandidates.flatMap((c) => c.split(" ")));
    const hasIngredient = queriedIngredients.some(
      (ing) => primaryTokenSet.has(ing) || primaryCandidates.some((c) => c.includes(ing))
    );
    if (!hasIngredient) continue;

    matches.push({
      nameEn: item.nameEn,
      nameHi: item.nameHi,
      nameBn: item.nameBn,
      reason: !item.isActive || !catActive ? "inactive" : "sold_out",
    });
  }

  return matches.sort((a, b) => a.nameEn.localeCompare(b.nameEn));
}
