import type { MenuItemDto } from "@restaurant/shared";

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
 * lowercasing, removing punctuation, and collapsing whitespace.
 */
export function normalizeMenuText(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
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
  excludeAllergens: string[] = []
): MenuItemDto[] {
  const q = normalizeMenuText(rawQuery);
  const excludedSet = new Set(excludeAllergens.map(normalizeMenuText).filter(Boolean));

  const eligible = items.filter((item) => {
    if (!item.isActive || !item.isAvailable) return false;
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

  const scored: Array<{ rank: number; item: MenuItemDto }> = [];

  for (const item of eligible) {
    const primaryCandidates = [
      item.nameEn,
      item.nameHi ?? "",
      item.nameBn ?? "",
      ...item.searchAliases,
    ]
      .map(normalizeMenuText)
      .filter(Boolean);

    const secondaryCandidates = [
      item.descriptionEn ?? "",
      item.descriptionHi ?? "",
      item.descriptionBn ?? "",
    ]
      .map(normalizeMenuText)
      .filter(Boolean);

    let rank: number | null = null;

    if (primaryCandidates.some((c) => c === q)) {
      rank = 1;
    } else if (primaryCandidates.some((c) => c.startsWith(q))) {
      rank = 2;
    } else if (
      primaryCandidates.some((c) => c.includes(q)) ||
      secondaryCandidates.some((c) => c.includes(q))
    ) {
      rank = 3;
    }

    if (rank !== null) {
      scored.push({ rank, item });
    }
  }

  scored.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    return a.item.nameEn.localeCompare(b.item.nameEn);
  });

  return scored.map((entry) => entry.item);
}
