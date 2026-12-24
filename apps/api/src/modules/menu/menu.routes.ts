import { Router, type NextFunction, type Request, type Response } from "express";
import type { Pool } from "pg";
import {
  API_PATHS,
  type ApiErrorResponse,
  type CreateMenuCategoryRequest,
  type CreateMenuItemRequest,
  type ToggleAvailabilityRequest,
  type UpdateMenuCategoryRequest,
  type UpdateMenuItemRequest,
  type VerifyAllergensRequest,
} from "@restaurant/shared";
import { requireRole, requireStaffAuth } from "../../middleware/staff-auth.middleware.js";
import { validateBody, validateParams } from "../../middleware/validate.js";
import {
  menuCategoryIdParamsSchema,
  menuCreateCategorySchema,
  menuCreateItemSchema,
  menuItemIdParamsSchema,
  menuToggleAvailabilitySchema,
  menuUpdateCategorySchema,
  menuUpdateItemSchema,
  menuVerifyAllergensSchema,
} from "../../security/validation-schemas.js";
import { MenuService, MenuServiceError } from "./menu.service.js";

function handleMenuError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof MenuServiceError) {
    const body: ApiErrorResponse = {
      error: { code: err.code, message: err.message },
    };
    res.status(err.statusCode).json(body);
    return;
  }
  next(err);
}

function parseExcludeAllergens(raw: unknown): string[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.flatMap((v) => String(v).split(",")).map((s) => s.trim()).filter(Boolean);
  }
  return String(raw)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function createMenuRouter(
  pool: Pick<Pool, "connect" | "query">,
  menuService: MenuService
): Router {
  const router = Router();
  const auth = requireStaffAuth(pool);
  const adminOnly = requireRole("admin");
  const kitchenOnly = requireRole("kitchen");
  const adminOrKitchen = requireRole("admin", "kitchen");

  // --- Admin menu endpoints ---
  router.get(
    API_PATHS.ADMIN_MENU_CATEGORIES,
    auth,
    adminOnly,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const result = await menuService.listAdminMenu(req.staffSession!.restaurantId);
        res.json(result);
      } catch (err) {
        handleMenuError(err, res, next);
      }
    }
  );

  router.post(
    API_PATHS.ADMIN_MENU_CATEGORIES,
    auth,
    adminOnly,
    validateBody(menuCreateCategorySchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as Partial<CreateMenuCategoryRequest>;
        const category = await menuService.createCategory(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          {
            nameEn: String(body.nameEn ?? ""),
            nameHi: body.nameHi ?? null,
            nameBn: body.nameBn ?? null,
            sortOrder: body.sortOrder,
          }
        );
        res.status(201).json({ category });
      } catch (err) {
        handleMenuError(err, res, next);
      }
    }
  );

  router.patch(
    `${API_PATHS.ADMIN_MENU_CATEGORIES}/:categoryId`,
    auth,
    adminOnly,
    validateParams(menuCategoryIdParamsSchema),
    validateBody(menuUpdateCategorySchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as Partial<UpdateMenuCategoryRequest>;
        const category = await menuService.updateCategory(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          String(req.params.categoryId ?? ""),
          body
        );
        res.json({ category });
      } catch (err) {
        handleMenuError(err, res, next);
      }
    }
  );

  router.get(
    API_PATHS.ADMIN_MENU_ITEMS,
    auth,
    adminOnly,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const result = await menuService.listAdminMenu(req.staffSession!.restaurantId);
        res.json(result);
      } catch (err) {
        handleMenuError(err, res, next);
      }
    }
  );

  router.post(
    API_PATHS.ADMIN_MENU_ITEMS,
    auth,
    adminOnly,
    validateBody(menuCreateItemSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as Partial<CreateMenuItemRequest>;
        const item = await menuService.createMenuItem(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          {
            categoryId: String(body.categoryId ?? ""),
            nameEn: String(body.nameEn ?? ""),
            nameHi: body.nameHi ?? null,
            nameBn: body.nameBn ?? null,
            descriptionEn: body.descriptionEn ?? null,
            descriptionHi: body.descriptionHi ?? null,
            descriptionBn: body.descriptionBn ?? null,
            pricePaise: Number(body.pricePaise),
            prepMinutes: body.prepMinutes,
            dietaryTag: body.dietaryTag,
            allergenTags: body.allergenTags,
            searchAliases: body.searchAliases,
            isAvailable: body.isAvailable,
          }
        );
        res.status(201).json({ item });
      } catch (err) {
        handleMenuError(err, res, next);
      }
    }
  );

  router.patch(
    `${API_PATHS.ADMIN_MENU_ITEMS}/:itemId`,
    auth,
    adminOnly,
    validateParams(menuItemIdParamsSchema),
    validateBody(menuUpdateItemSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as Partial<UpdateMenuItemRequest>;
        const item = await menuService.updateMenuItem(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          String(req.params.itemId ?? ""),
          body
        );
        res.json({ item });
      } catch (err) {
        handleMenuError(err, res, next);
      }
    }
  );

  // --- Kitchen allergen verification endpoints (kitchen-only) ---
  router.get(
    API_PATHS.KITCHEN_MENU_ITEMS,
    auth,
    kitchenOnly,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const result = await menuService.listKitchenMenu(req.staffSession!.restaurantId);
        res.json(result);
      } catch (err) {
        handleMenuError(err, res, next);
      }
    }
  );

  router.patch(
    `${API_PATHS.KITCHEN_MENU_ITEMS}/:itemId/allergens`,
    auth,
    kitchenOnly,
    validateParams(menuItemIdParamsSchema),
    validateBody(menuVerifyAllergensSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as Partial<VerifyAllergensRequest>;
        const item = await menuService.verifyItemAllergens(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          String(req.params.itemId ?? ""),
          {
            allergenTags: Array.isArray(body.allergenTags) ? body.allergenTags : [],
            verified: Boolean(body.verified),
          }
        );
        res.json({ item });
      } catch (err) {
        handleMenuError(err, res, next);
      }
    }
  );

  // --- Shared admin + kitchen sold-out toggle ---
  router.patch(
    `${API_PATHS.MENU_ITEMS_AVAILABILITY}/:itemId/availability`,
    auth,
    adminOrKitchen,
    validateParams(menuItemIdParamsSchema),
    validateBody(menuToggleAvailabilitySchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as Partial<ToggleAvailabilityRequest>;
        const item = await menuService.toggleItemAvailability(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          String(req.params.itemId ?? ""),
          Boolean(body.isAvailable)
        );
        res.json({ item });
      } catch (err) {
        handleMenuError(err, res, next);
      }
    }
  );

  // --- Guest-facing public menu & deterministic Hinglish search ---
  router.get(
    API_PATHS.MENU_PUBLIC,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const restaurantId =
          typeof req.query.restaurantId === "string" ? req.query.restaurantId : undefined;
        const restaurantSlug =
          typeof req.query.restaurantSlug === "string" ? req.query.restaurantSlug : undefined;
        const excludeAllergens = parseExcludeAllergens(req.query.excludeAllergens);
        const menu = await menuService.getPublicMenu(
          { restaurantId, restaurantSlug },
          excludeAllergens
        );
        res.json(menu);
      } catch (err) {
        handleMenuError(err, res, next);
      }
    }
  );

  router.get(
    API_PATHS.MENU_SEARCH,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const restaurantId =
          typeof req.query.restaurantId === "string" ? req.query.restaurantId : undefined;
        const restaurantSlug =
          typeof req.query.restaurantSlug === "string" ? req.query.restaurantSlug : undefined;
        const q = typeof req.query.q === "string" ? req.query.q : "";
        const excludeAllergens = parseExcludeAllergens(req.query.excludeAllergens);
        const result = await menuService.searchPublicMenu(
          { restaurantId, restaurantSlug },
          q,
          excludeAllergens
        );
        res.json(result);
      } catch (err) {
        handleMenuError(err, res, next);
      }
    }
  );

  return router;
}
