import type { Pool } from "pg";
import type {
  CreateMenuCategoryRequest,
  CreateMenuItemRequest,
  DietaryTag,
  FailedAvailabilityItem,
  MenuCategoryDto,
  MenuItemDto,
  MenuSearchResponse,
  PublicMenuItemDto,
  PublicMenuResponse,
  UpdateMenuCategoryRequest,
  UpdateMenuItemRequest,
  VerifyAllergensRequest,
} from "@restaurant/shared";
import { withTenantTransaction, type QueryableClient } from "../../db/tenant-context.js";
import {
  MenuValidationError,
  normalizeAllergenTags,
  normalizeMenuText,
  searchAvailableMenuItems,
  validateAndNormalizeAliases,
} from "./menu-search.js";

export class MenuServiceError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
  }
}

export class ItemsUnavailableError extends MenuServiceError {
  public readonly failedItemIds: string[];

  constructor(public readonly failedItems: FailedAvailabilityItem[]) {
    super(
      "ITEMS_UNAVAILABLE",
      `One or more menu items are unavailable (${failedItems.map((f) => `${f.itemId}:${f.reason}`).join(", ")}).`,
      409
    );
    this.failedItemIds = failedItems.map((f) => f.itemId);
  }
}

interface MenuCategoryRow {
  id: string;
  restaurant_id: string;
  name_en: string;
  name_hi: string | null;
  name_bn: string | null;
  sort_order: number;
  is_active: boolean;
  created_at: Date;
}

interface MenuItemRow {
  id: string;
  restaurant_id: string;
  category_id: string;
  name_en: string;
  name_hi: string | null;
  name_bn: string | null;
  description_en: string | null;
  description_hi: string | null;
  description_bn: string | null;
  price_paise: number;
  prep_minutes: number;
  dietary_tag: DietaryTag;
  allergen_tags: string[];
  allergen_verified: boolean;
  allergen_verified_by: string | null;
  allergen_verified_by_name?: string | null;
  allergen_verified_at: Date | null;
  search_aliases: string[];
  is_available: boolean;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

const VALID_DIETARY_TAGS = new Set<DietaryTag>(["veg", "non_veg", "jain"]);

function mapCategoryRow(row: MenuCategoryRow): MenuCategoryDto {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    nameEn: row.name_en,
    nameHi: row.name_hi,
    nameBn: row.name_bn,
    sortOrder: row.sort_order,
    isActive: row.is_active,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

function mapMenuItemRow(row: MenuItemRow): MenuItemDto {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    categoryId: row.category_id,
    nameEn: row.name_en,
    nameHi: row.name_hi,
    nameBn: row.name_bn,
    descriptionEn: row.description_en,
    descriptionHi: row.description_hi,
    descriptionBn: row.description_bn,
    pricePaise: row.price_paise,
    prepMinutes: row.prep_minutes,
    dietaryTag: row.dietary_tag,
    allergenTags: row.allergen_tags ?? [],
    allergenVerified: row.allergen_verified,
    allergenVerifiedBy: row.allergen_verified_by,
    allergenVerifiedByName: row.allergen_verified_by_name ?? null,
    allergenVerifiedAt: row.allergen_verified_at
      ? new Date(row.allergen_verified_at).toISOString()
      : null,
    searchAliases: row.search_aliases ?? [],
    isAvailable: row.is_available,
    isActive: row.is_active,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function toPublicMenuItem(item: MenuItemDto): PublicMenuItemDto {
  return {
    id: item.id,
    restaurantId: item.restaurantId,
    categoryId: item.categoryId,
    nameEn: item.nameEn,
    nameHi: item.nameHi,
    nameBn: item.nameBn,
    descriptionEn: item.descriptionEn,
    descriptionHi: item.descriptionHi,
    descriptionBn: item.descriptionBn,
    pricePaise: item.pricePaise,
    prepMinutes: item.prepMinutes,
    dietaryTag: item.dietaryTag,
    verifiedAllergenTags: item.allergenVerified ? item.allergenTags : [],
    allergenVerified: item.allergenVerified,
    searchAliases: item.searchAliases,
  };
}

function normalizeOptionalText(val: string | null | undefined): string | null {
  if (val === undefined || val === null) return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function arraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((v, idx) => v === b[idx]);
}

function wrapValidation<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof MenuValidationError) {
      throw new MenuServiceError(err.code, err.message, err.statusCode);
    }
    throw err;
  }
}

export interface MenuEventListener {
  onItemAvailabilityChanged?: (event: {
    restaurantId: string;
    itemId: string;
    nameEn: string;
    isAvailable: boolean;
  }) => void | Promise<void>;
}

export class MenuService {
  constructor(
    private readonly pool: Pick<Pool, "connect" | "query">,
    private readonly events: MenuEventListener = {}
  ) {}

  /**
   * Transaction-safe availability guard for RO-06 cart/order submission.
   * Uses ONLY the caller-provided QueryableClient (never opens/commits/rolls back)
   * and locks checked rows with `SELECT ... FOR SHARE`.
   */
  async assertItemsAvailable(
    client: QueryableClient,
    restaurantId: string,
    itemIds: string[]
  ): Promise<void> {
    const uniqueIds = Array.from(
      new Set(itemIds.map((id) => id.trim()).filter(Boolean))
    );
    if (uniqueIds.length === 0) {
      throw new MenuServiceError(
        "EMPTY_ITEMS",
        "At least one menu item ID is required.",
        400
      );
    }

    const res = await client.query<{
      id: string;
      is_active: boolean;
      is_available: boolean;
    }>(
      `SELECT id, is_active, is_available
       FROM menu_items
       WHERE restaurant_id = $1 AND id = ANY($2::uuid[])
       FOR SHARE`,
      [restaurantId, uniqueIds]
    );

    const byId = new Map(res.rows.map((r) => [r.id, r]));
    const failedItems: FailedAvailabilityItem[] = [];

    for (const itemId of uniqueIds) {
      const row = byId.get(itemId);
      if (!row) {
        failedItems.push({ itemId, reason: "not_found" });
      } else if (!row.is_active) {
        failedItems.push({ itemId, reason: "inactive" });
      } else if (!row.is_available) {
        failedItems.push({ itemId, reason: "sold_out" });
      }
    }

    if (failedItems.length > 0) {
      throw new ItemsUnavailableError(failedItems);
    }
  }

  private async resolveRestaurantId(opts: {
    restaurantId?: string;
    restaurantSlug?: string;
  }): Promise<string> {
    if (opts.restaurantId) return opts.restaurantId;
    const slug = opts.restaurantSlug?.trim();
    if (!slug) {
      throw new MenuServiceError(
        "MISSING_RESTAURANT",
        "restaurantId or restaurantSlug is required.",
        400
      );
    }
    const res = await this.pool.query<{ id: string }>(
      `SELECT id FROM restaurants WHERE slug = $1 AND is_active = true LIMIT 1`,
      [slug]
    );
    const row = res.rows[0];
    if (!row) {
      throw new MenuServiceError("RESTAURANT_NOT_FOUND", "Restaurant not found.", 404);
    }
    return row.id;
  }

  async listAdminMenu(
    restaurantId: string
  ): Promise<{ categories: MenuCategoryDto[]; items: MenuItemDto[] }> {
    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const catRes = await client.query<MenuCategoryRow>(
        `SELECT id, restaurant_id, name_en, name_hi, name_bn, sort_order, is_active, created_at
         FROM menu_categories
         ORDER BY sort_order ASC, name_en ASC`
      );
      const itemRes = await client.query<MenuItemRow>(
        `SELECT m.id, m.restaurant_id, m.category_id, m.name_en, m.name_hi, m.name_bn,
                m.description_en, m.description_hi, m.description_bn,
                m.price_paise, m.prep_minutes, m.dietary_tag,
                m.allergen_tags, m.allergen_verified, m.allergen_verified_by,
                s.display_name AS allergen_verified_by_name,
                m.allergen_verified_at, m.search_aliases,
                m.is_available, m.is_active, m.created_at, m.updated_at
         FROM menu_items m
         LEFT JOIN staff_memberships s
           ON s.restaurant_id = m.restaurant_id AND s.id = m.allergen_verified_by
         ORDER BY m.is_active DESC, m.name_en ASC`
      );
      return {
        categories: catRes.rows.map(mapCategoryRow),
        items: itemRes.rows.map(mapMenuItemRow),
      };
    });
  }

  async listKitchenMenu(restaurantId: string): Promise<{ items: MenuItemDto[] }> {
    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const itemRes = await client.query<MenuItemRow>(
        `SELECT m.id, m.restaurant_id, m.category_id, m.name_en, m.name_hi, m.name_bn,
                m.description_en, m.description_hi, m.description_bn,
                m.price_paise, m.prep_minutes, m.dietary_tag,
                m.allergen_tags, m.allergen_verified, m.allergen_verified_by,
                s.display_name AS allergen_verified_by_name,
                m.allergen_verified_at, m.search_aliases,
                m.is_available, m.is_active, m.created_at, m.updated_at
         FROM menu_items m
         LEFT JOIN staff_memberships s
           ON s.restaurant_id = m.restaurant_id AND s.id = m.allergen_verified_by
         WHERE m.is_active = true
         ORDER BY m.allergen_verified ASC, m.name_en ASC`
      );
      return { items: itemRes.rows.map(mapMenuItemRow) };
    });
  }

  async getPublicMenu(
    opts: { restaurantId?: string; restaurantSlug?: string },
    excludeAllergens: string[] = []
  ): Promise<PublicMenuResponse> {
    const restaurantId = await this.resolveRestaurantId(opts);
    const excludedSet = new Set(excludeAllergens.map(normalizeMenuText).filter(Boolean));

    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const catRes = await client.query<MenuCategoryRow>(
        `SELECT id, restaurant_id, name_en, name_hi, name_bn, sort_order, is_active, created_at
         FROM menu_categories
         WHERE is_active = true
         ORDER BY sort_order ASC, name_en ASC`
      );
      const itemRes = await client.query<MenuItemRow>(
        `SELECT m.id, m.restaurant_id, m.category_id, m.name_en, m.name_hi, m.name_bn,
                m.description_en, m.description_hi, m.description_bn,
                m.price_paise, m.prep_minutes, m.dietary_tag,
                m.allergen_tags, m.allergen_verified, m.allergen_verified_by,
                m.allergen_verified_at, m.search_aliases,
                m.is_available, m.is_active, m.created_at, m.updated_at
         FROM menu_items m
         INNER JOIN menu_categories c
           ON c.restaurant_id = m.restaurant_id AND c.id = m.category_id AND c.is_active = true
         WHERE m.is_active = true AND m.is_available = true
         ORDER BY m.name_en ASC`
      );

      const items = itemRes.rows
        .map(mapMenuItemRow)
        .filter((item) => {
          if (excludedSet.size === 0) return true;
          if (!item.allergenVerified) return false;
          return !item.allergenTags.some((tag) => excludedSet.has(normalizeMenuText(tag)));
        })
        .map(toPublicMenuItem);

      return {
        restaurantId,
        categories: catRes.rows.map(mapCategoryRow),
        items,
      };
    });
  }

  async searchPublicMenu(
    opts: { restaurantId?: string; restaurantSlug?: string },
    query: string,
    excludeAllergens: string[] = []
  ): Promise<MenuSearchResponse> {
    const restaurantId = await this.resolveRestaurantId(opts);
    const { items } = await this.listAdminMenu(restaurantId);
    const matched = searchAvailableMenuItems(items, query, excludeAllergens).map(
      toPublicMenuItem
    );
    return {
      restaurantId,
      query,
      items: matched,
    };
  }

  async createCategory(
    restaurantId: string,
    actorStaffId: string,
    input: CreateMenuCategoryRequest
  ): Promise<MenuCategoryDto> {
    const nameEn = input.nameEn.trim();
    if (!nameEn || nameEn.length > 100) {
      throw new MenuServiceError(
        "INVALID_CATEGORY_NAME",
        "English category name must be between 1 and 100 characters.",
        400
      );
    }

    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const res = await client.query<MenuCategoryRow>(
        `INSERT INTO menu_categories (restaurant_id, name_en, name_hi, name_bn, sort_order)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, restaurant_id, name_en, name_hi, name_bn, sort_order, is_active, created_at`,
        [
          restaurantId,
          nameEn,
          normalizeOptionalText(input.nameHi),
          normalizeOptionalText(input.nameBn),
          Number.isFinite(input.sortOrder) ? Number(input.sortOrder) : 0,
        ]
      );
      const created = res.rows[0];

      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id)
         VALUES ($1, 'staff', $2, 'menu_category.created', 'menu_category', $3)`,
        [restaurantId, actorStaffId, created.id]
      );

      return mapCategoryRow(created);
    });
  }

  async updateCategory(
    restaurantId: string,
    actorStaffId: string,
    categoryId: string,
    input: UpdateMenuCategoryRequest
  ): Promise<MenuCategoryDto> {
    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const currentRes = await client.query<MenuCategoryRow>(
        `SELECT id, restaurant_id, name_en, name_hi, name_bn, sort_order, is_active, created_at
         FROM menu_categories WHERE id = $1`,
        [categoryId]
      );
      const current = currentRes.rows[0];
      if (!current) {
        throw new MenuServiceError("CATEGORY_NOT_FOUND", "Menu category not found.", 404);
      }

      const nextNameEn =
        input.nameEn !== undefined ? input.nameEn.trim() : current.name_en;
      if (!nextNameEn || nextNameEn.length > 100) {
        throw new MenuServiceError(
          "INVALID_CATEGORY_NAME",
          "English category name must be between 1 and 100 characters.",
          400
        );
      }

      const updated = await client.query<MenuCategoryRow>(
        `UPDATE menu_categories
         SET name_en = $2, name_hi = $3, name_bn = $4, sort_order = $5, is_active = $6
         WHERE id = $1
         RETURNING id, restaurant_id, name_en, name_hi, name_bn, sort_order, is_active, created_at`,
        [
          categoryId,
          nextNameEn,
          input.nameHi !== undefined ? normalizeOptionalText(input.nameHi) : current.name_hi,
          input.nameBn !== undefined ? normalizeOptionalText(input.nameBn) : current.name_bn,
          input.sortOrder !== undefined ? Number(input.sortOrder) : current.sort_order,
          input.isActive !== undefined ? Boolean(input.isActive) : current.is_active,
        ]
      );

      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id)
         VALUES ($1, 'staff', $2, 'menu_category.updated', 'menu_category', $3)`,
        [restaurantId, actorStaffId, categoryId]
      );

      return mapCategoryRow(updated.rows[0]);
    });
  }

  async createMenuItem(
    restaurantId: string,
    actorStaffId: string,
    input: CreateMenuItemRequest
  ): Promise<MenuItemDto> {
    const nameEn = input.nameEn.trim();
    if (!nameEn || nameEn.length > 140) {
      throw new MenuServiceError(
        "INVALID_ITEM_NAME",
        "English item name must be between 1 and 140 characters.",
        400
      );
    }

    const pricePaise = Number(input.pricePaise);
    if (!Number.isInteger(pricePaise) || pricePaise < 0) {
      throw new MenuServiceError(
        "INVALID_PRICE",
        "pricePaise must be a non-negative integer.",
        400
      );
    }

    const prepMinutes = input.prepMinutes !== undefined ? Number(input.prepMinutes) : 15;
    if (!Number.isInteger(prepMinutes) || prepMinutes <= 0) {
      throw new MenuServiceError(
        "INVALID_PREP_TIME",
        "prepMinutes must be a positive integer.",
        400
      );
    }

    const dietaryTag = input.dietaryTag ?? "veg";
    if (!VALID_DIETARY_TAGS.has(dietaryTag)) {
      throw new MenuServiceError("INVALID_DIETARY_TAG", "Invalid dietary tag.", 400);
    }

    const allergenTags = wrapValidation(() => normalizeAllergenTags(input.allergenTags));
    const searchAliases = wrapValidation(() =>
      validateAndNormalizeAliases(input.searchAliases)
    );

    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const catCheck = await client.query<{ id: string }>(
        `SELECT id FROM menu_categories WHERE id = $1`,
        [input.categoryId]
      );
      if (!catCheck.rows[0]) {
        throw new MenuServiceError("CATEGORY_NOT_FOUND", "Menu category not found.", 404);
      }

      const inserted = await client.query<MenuItemRow>(
        `INSERT INTO menu_items (
           restaurant_id, category_id, name_en, name_hi, name_bn,
           description_en, description_hi, description_bn,
           price_paise, prep_minutes, dietary_tag,
           allergen_tags, allergen_verified, allergen_verified_by, allergen_verified_at,
           search_aliases, is_available, is_active
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, false, NULL, NULL, $13, $14, true)
         RETURNING id, restaurant_id, category_id, name_en, name_hi, name_bn,
                   description_en, description_hi, description_bn,
                   price_paise, prep_minutes, dietary_tag,
                   allergen_tags, allergen_verified, allergen_verified_by, allergen_verified_at,
                   search_aliases, is_available, is_active, created_at, updated_at`,
        [
          restaurantId,
          input.categoryId,
          nameEn,
          normalizeOptionalText(input.nameHi),
          normalizeOptionalText(input.nameBn),
          normalizeOptionalText(input.descriptionEn),
          normalizeOptionalText(input.descriptionHi),
          normalizeOptionalText(input.descriptionBn),
          pricePaise,
          prepMinutes,
          dietaryTag,
          allergenTags,
          searchAliases,
          input.isAvailable !== undefined ? Boolean(input.isAvailable) : true,
        ]
      );

      const created = inserted.rows[0];
      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id)
         VALUES ($1, 'staff', $2, 'menu_item.created', 'menu_item', $3)`,
        [restaurantId, actorStaffId, created.id]
      );

      return mapMenuItemRow(created);
    });
  }

  async updateMenuItem(
    restaurantId: string,
    actorStaffId: string,
    itemId: string,
    input: UpdateMenuItemRequest
  ): Promise<MenuItemDto> {
    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const currentRes = await client.query<MenuItemRow>(
        `SELECT id, restaurant_id, category_id, name_en, name_hi, name_bn,
                description_en, description_hi, description_bn,
                price_paise, prep_minutes, dietary_tag,
                allergen_tags, allergen_verified, allergen_verified_by, allergen_verified_at,
                search_aliases, is_available, is_active, created_at, updated_at
         FROM menu_items WHERE id = $1`,
        [itemId]
      );
      const current = currentRes.rows[0];
      if (!current) {
        throw new MenuServiceError("ITEM_NOT_FOUND", "Menu item not found.", 404);
      }

      const nextCategoryId = input.categoryId ?? current.category_id;
      if (input.categoryId !== undefined && input.categoryId !== current.category_id) {
        const catCheck = await client.query<{ id: string }>(
          `SELECT id FROM menu_categories WHERE id = $1`,
          [nextCategoryId]
        );
        if (!catCheck.rows[0]) {
          throw new MenuServiceError("CATEGORY_NOT_FOUND", "Menu category not found.", 404);
        }
      }

      const nextNameEn =
        input.nameEn !== undefined ? input.nameEn.trim() : current.name_en;
      if (!nextNameEn || nextNameEn.length > 140) {
        throw new MenuServiceError(
          "INVALID_ITEM_NAME",
          "English item name must be between 1 and 140 characters.",
          400
        );
      }

      const nextNameHi =
        input.nameHi !== undefined ? normalizeOptionalText(input.nameHi) : current.name_hi;
      const nextNameBn =
        input.nameBn !== undefined ? normalizeOptionalText(input.nameBn) : current.name_bn;
      const nextDescEn =
        input.descriptionEn !== undefined
          ? normalizeOptionalText(input.descriptionEn)
          : current.description_en;
      const nextDescHi =
        input.descriptionHi !== undefined
          ? normalizeOptionalText(input.descriptionHi)
          : current.description_hi;
      const nextDescBn =
        input.descriptionBn !== undefined
          ? normalizeOptionalText(input.descriptionBn)
          : current.description_bn;

      const nextPricePaise =
        input.pricePaise !== undefined ? Number(input.pricePaise) : current.price_paise;
      if (!Number.isInteger(nextPricePaise) || nextPricePaise < 0) {
        throw new MenuServiceError(
          "INVALID_PRICE",
          "pricePaise must be a non-negative integer.",
          400
        );
      }

      const nextPrepMinutes =
        input.prepMinutes !== undefined ? Number(input.prepMinutes) : current.prep_minutes;
      if (!Number.isInteger(nextPrepMinutes) || nextPrepMinutes <= 0) {
        throw new MenuServiceError(
          "INVALID_PREP_TIME",
          "prepMinutes must be a positive integer.",
          400
        );
      }

      const nextDietaryTag = input.dietaryTag ?? current.dietary_tag;
      if (!VALID_DIETARY_TAGS.has(nextDietaryTag)) {
        throw new MenuServiceError("INVALID_DIETARY_TAG", "Invalid dietary tag.", 400);
      }

      const nextAllergens =
        input.allergenTags !== undefined
          ? wrapValidation(() => normalizeAllergenTags(input.allergenTags))
          : current.allergen_tags;

      const nextAliases =
        input.searchAliases !== undefined
          ? wrapValidation(() => validateAndNormalizeAliases(input.searchAliases))
          : current.search_aliases;

      const nextAvailable =
        input.isAvailable !== undefined ? Boolean(input.isAvailable) : current.is_available;
      const nextActive =
        input.isActive !== undefined ? Boolean(input.isActive) : current.is_active;

      // Any change to dish name, description, or allergen tags resets kitchen verification.
      const mustResetVerification =
        nextNameEn !== current.name_en ||
        nextNameHi !== current.name_hi ||
        nextNameBn !== current.name_bn ||
        nextDescEn !== current.description_en ||
        nextDescHi !== current.description_hi ||
        nextDescBn !== current.description_bn ||
        !arraysEqual(nextAllergens, current.allergen_tags);

      const nextVerified = mustResetVerification ? false : current.allergen_verified;
      const nextVerifiedBy = mustResetVerification ? null : current.allergen_verified_by;
      const nextVerifiedAt = mustResetVerification ? null : current.allergen_verified_at;

      const updated = await client.query<MenuItemRow>(
        `UPDATE menu_items
         SET category_id = $2,
             name_en = $3, name_hi = $4, name_bn = $5,
             description_en = $6, description_hi = $7, description_bn = $8,
             price_paise = $9, prep_minutes = $10, dietary_tag = $11,
             allergen_tags = $12,
             allergen_verified = $13, allergen_verified_by = $14, allergen_verified_at = $15,
             search_aliases = $16,
             is_available = $17, is_active = $18,
             updated_at = now()
         WHERE id = $1
         RETURNING id, restaurant_id, category_id, name_en, name_hi, name_bn,
                   description_en, description_hi, description_bn,
                   price_paise, prep_minutes, dietary_tag,
                   allergen_tags, allergen_verified, allergen_verified_by, allergen_verified_at,
                   search_aliases, is_available, is_active, created_at, updated_at`,
        [
          itemId,
          nextCategoryId,
          nextNameEn,
          nextNameHi,
          nextNameBn,
          nextDescEn,
          nextDescHi,
          nextDescBn,
          nextPricePaise,
          nextPrepMinutes,
          nextDietaryTag,
          nextAllergens,
          nextVerified,
          nextVerifiedBy,
          nextVerifiedAt,
          nextAliases,
          nextAvailable,
          nextActive,
        ]
      );

      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id, reason)
         VALUES ($1, 'staff', $2, 'menu_item.updated', 'menu_item', $3, $4)`,
        [
          restaurantId,
          actorStaffId,
          itemId,
          mustResetVerification ? "Allergen verification reset due to dish edit" : null,
        ]
      );

      return mapMenuItemRow(updated.rows[0]);
    });
  }

  async verifyItemAllergens(
    restaurantId: string,
    kitchenStaffId: string,
    itemId: string,
    input: VerifyAllergensRequest
  ): Promise<MenuItemDto> {
    const allergenTags = wrapValidation(() => normalizeAllergenTags(input.allergenTags));
    const verified = Boolean(input.verified);

    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const updated = await client.query<MenuItemRow>(
        `UPDATE menu_items
         SET allergen_tags = $2,
             allergen_verified = $3,
             allergen_verified_by = CASE WHEN $3 THEN $4::uuid ELSE NULL END,
             allergen_verified_at = CASE WHEN $3 THEN now() ELSE NULL END,
             updated_at = now()
         WHERE id = $1 AND is_active = true
         RETURNING id, restaurant_id, category_id, name_en, name_hi, name_bn,
                   description_en, description_hi, description_bn,
                   price_paise, prep_minutes, dietary_tag,
                   allergen_tags, allergen_verified, allergen_verified_by, allergen_verified_at,
                   search_aliases, is_available, is_active, created_at, updated_at`,
        [itemId, allergenTags, verified, kitchenStaffId]
      );
      const row = updated.rows[0];
      if (!row) {
        throw new MenuServiceError("ITEM_NOT_FOUND", "Active menu item not found.", 404);
      }

      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id)
         VALUES ($1, 'staff', $2, $3, 'menu_item', $4)`,
        [
          restaurantId,
          kitchenStaffId,
          verified ? "menu_item.allergens_verified" : "menu_item.allergens_unverified",
          itemId,
        ]
      );

      return mapMenuItemRow(row);
    });
  }

  async toggleItemAvailability(
    restaurantId: string,
    actorStaffId: string,
    itemId: string,
    isAvailable: boolean
  ): Promise<MenuItemDto> {
    const item = await withTenantTransaction(this.pool, restaurantId, async (client) => {
      const updated = await client.query<MenuItemRow>(
        `UPDATE menu_items
         SET is_available = $2, updated_at = now()
         WHERE id = $1 AND is_active = true
         RETURNING id, restaurant_id, category_id, name_en, name_hi, name_bn,
                   description_en, description_hi, description_bn,
                   price_paise, prep_minutes, dietary_tag,
                   allergen_tags, allergen_verified, allergen_verified_by, allergen_verified_at,
                   search_aliases, is_available, is_active, created_at, updated_at`,
        [itemId, Boolean(isAvailable)]
      );
      const row = updated.rows[0];
      if (!row) {
        throw new MenuServiceError("ITEM_NOT_FOUND", "Active menu item not found.", 404);
      }

      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id, reason)
         VALUES ($1, 'staff', $2, 'menu_item.availability_changed', 'menu_item', $3, $4)`,
        [
          restaurantId,
          actorStaffId,
          itemId,
          isAvailable ? "Marked available" : "Marked sold out",
        ]
      );

      return mapMenuItemRow(row);
    });

    if (this.events.onItemAvailabilityChanged) {
      await this.events.onItemAvailabilityChanged({
        restaurantId,
        itemId: item.id,
        nameEn: item.nameEn,
        isAvailable: item.isAvailable,
      });
    }

    return item;
  }
}
