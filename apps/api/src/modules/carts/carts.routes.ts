import { Router, type NextFunction, type Request, type Response } from "express";
import type { Pool } from "pg";
import {
  API_PATHS,
  type AddCartItemRequest,
  type ApiErrorResponse,
  type ApplyCartProposalRequest,
  type CreateCartProposalRequest,
  type RemoveCartItemRequest,
  type SubmitCartRequest,
  type UpdateCartItemRequest,
} from "@restaurant/shared";
import { requireGuestAuth } from "../../middleware/guest-auth.middleware.js";
import { validateBody, validateParams, validateQuery } from "../../middleware/validate.js";
import {
  cartAddItemSchema,
  cartApplyProposalSchema,
  cartCreateProposalSchema,
  cartItemIdParamsSchema,
  cartRemoveItemBodySchema,
  cartRemoveItemQuerySchema,
  cartSubmitSchema,
  cartUpdateItemSchema,
  tableCartItemParamsSchema,
} from "../../security/validation-schemas.js";
import {
  requireRole,
  requireStaffAuth,
  requireTableAssignment,
} from "../../middleware/staff-auth.middleware.js";
import { withTenantTransaction } from "../../db/tenant-context.js";
import { MenuServiceError } from "../menu/menu.service.js";
import {
  CartServiceError,
  CartsService,
  CartVersionConflictError,
} from "./carts.service.js";

function handleCartError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof CartVersionConflictError) {
    res.status(409).json({
      error: { code: err.code, message: err.message },
      latestCart: err.latestCart,
    });
    return;
  }
  if (err instanceof CartServiceError || err instanceof MenuServiceError) {
    const body: ApiErrorResponse = {
      error: { code: err.code, message: err.message },
    };
    res.status(err.statusCode).json(body);
    return;
  }
  next(err);
}

export function createCartsRouter(
  pool: Pick<Pool, "connect" | "query">,
  cartsService: CartsService
): Router {
  const router = Router();
  const guestAuth = requireGuestAuth(pool);
  const staffAuth = requireStaffAuth(pool);
  const waiterOrAdmin = requireRole("waiter", "admin");
  const assignedOrAdmin = requireTableAssignment(pool, { allowAdminOverride: true });

  // --- Controller-only guest cart endpoints ---
  router.get(
    API_PATHS.CART_CURRENT,
    guestAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const cart = await cartsService.getOpenCart(
          req.guestSession!.restaurantId,
          req.guestSession!.tableSessionId
        );
        res.json({ cart });
      } catch (err) {
        handleCartError(err, res, next);
      }
    }
  );

  router.post(
    API_PATHS.CART_ITEMS,
    guestAuth,
    validateBody(cartAddItemSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as Partial<AddCartItemRequest>;
        const cart = await cartsService.addItem(
          req.guestSession!.restaurantId,
          req.guestSession!.tableSessionId,
          {
            menuItemId: String(body.menuItemId ?? ""),
            quantity: Number(body.quantity ?? 1),
            notes: body.notes,
            expectedVersion: Number(body.expectedVersion ?? -1),
          }
        );
        res.status(201).json({ cart });
      } catch (err) {
        handleCartError(err, res, next);
      }
    }
  );

  router.patch(
    `${API_PATHS.CART_ITEMS}/:cartItemId`,
    guestAuth,
    validateParams(cartItemIdParamsSchema),
    validateBody(cartUpdateItemSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as Partial<UpdateCartItemRequest>;
        const cart = await cartsService.updateItem(
          req.guestSession!.restaurantId,
          req.guestSession!.tableSessionId,
          String(req.params.cartItemId ?? ""),
          {
            quantity: Number(body.quantity ?? 1),
            notes: body.notes,
            expectedVersion: Number(body.expectedVersion ?? -1),
          }
        );
        res.json({ cart });
      } catch (err) {
        handleCartError(err, res, next);
      }
    }
  );

  router.delete(
    `${API_PATHS.CART_ITEMS}/:cartItemId`,
    guestAuth,
    validateParams(cartItemIdParamsSchema),
    validateQuery(cartRemoveItemQuerySchema),
    validateBody(cartRemoveItemBodySchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as Partial<RemoveCartItemRequest>;
        const expectedVersion =
          body.expectedVersion !== undefined
            ? Number(body.expectedVersion)
            : Number(req.query.expectedVersion ?? -1);
        const cart = await cartsService.removeItem(
          req.guestSession!.restaurantId,
          req.guestSession!.tableSessionId,
          String(req.params.cartItemId ?? ""),
          expectedVersion
        );
        res.json({ cart });
      } catch (err) {
        handleCartError(err, res, next);
      }
    }
  );

  router.post(
    API_PATHS.CART_PROPOSALS,
    guestAuth,
    validateBody(cartCreateProposalSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as Partial<CreateCartProposalRequest>;
        const proposal = await cartsService.createProposal(
          req.guestSession!.restaurantId,
          req.guestSession!.tableSessionId,
          {
            baseCartVersion: Number(body.baseCartVersion ?? 0),
            operations: Array.isArray(body.operations) ? body.operations : [],
          }
        );
        res.status(201).json({ proposal });
      } catch (err) {
        handleCartError(err, res, next);
      }
    }
  );

  router.post(
    API_PATHS.CART_APPLY_PROPOSAL,
    guestAuth,
    validateBody(cartApplyProposalSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as Partial<ApplyCartProposalRequest>;
        const cart = await cartsService.applyProposal(
          req.guestSession!.restaurantId,
          req.guestSession!.tableSessionId,
          {
            proposalId: String(body.proposalId ?? ""),
            expectedVersion: Number(body.expectedVersion ?? -1),
          }
        );
        res.json({ cart });
      } catch (err) {
        handleCartError(err, res, next);
      }
    }
  );

  router.post(
    API_PATHS.CART_SUBMIT,
    guestAuth,
    validateBody(cartSubmitSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as Partial<SubmitCartRequest>;
        const order = await cartsService.submitCart(
          req.guestSession!.restaurantId,
          req.guestSession!.tableSessionId,
          {
            expectedVersion: Number(body.expectedVersion ?? -1),
            idempotencyKey: String(body.idempotencyKey ?? ""),
            allergyText: body.allergyText,
          }
        );
        res.status(201).json({ order });
      } catch (err) {
        handleCartError(err, res, next);
      }
    }
  );

  // --- Waiter/Admin unsent cart item override (logged) ---
  async function resolveActiveSessionForTable(
    restaurantId: string,
    tableId: string
  ): Promise<string> {
    return withTenantTransaction(pool, restaurantId, async (client) => {
      const res = await client.query<{ id: string }>(
        `SELECT id FROM table_sessions WHERE table_id = $1 AND status = 'active' LIMIT 1`,
        [tableId]
      );
      if (!res.rows[0]) {
        throw new CartServiceError("NO_ACTIVE_SESSION", "No active session on this table.", 404);
      }
      return res.rows[0].id;
    });
  }

  router.patch(
    `${API_PATHS.WAITER_TABLES}/:tableId/cart/items/:cartItemId`,
    staffAuth,
    waiterOrAdmin,
    assignedOrAdmin,
    validateParams(tableCartItemParamsSchema),
    validateBody(cartUpdateItemSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const sessionId = await resolveActiveSessionForTable(
          req.staffSession!.restaurantId,
          String(req.params.tableId ?? "")
        );
        const body = (req.body ?? {}) as Partial<UpdateCartItemRequest>;
        const cart = await cartsService.updateItem(
          req.staffSession!.restaurantId,
          sessionId,
          String(req.params.cartItemId ?? ""),
          {
            quantity: Number(body.quantity ?? 1),
            notes: body.notes,
            expectedVersion: Number(body.expectedVersion ?? -1),
          },
          { staffActorId: req.staffSession!.staffId, allowTotalOverride: true }
        );
        res.json({ cart });
      } catch (err) {
        handleCartError(err, res, next);
      }
    }
  );

  router.delete(
    `${API_PATHS.WAITER_TABLES}/:tableId/cart/items/:cartItemId`,
    staffAuth,
    waiterOrAdmin,
    assignedOrAdmin,
    validateParams(tableCartItemParamsSchema),
    validateQuery(cartRemoveItemQuerySchema),
    validateBody(cartRemoveItemBodySchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const sessionId = await resolveActiveSessionForTable(
          req.staffSession!.restaurantId,
          String(req.params.tableId ?? "")
        );
        const body = (req.body ?? {}) as Partial<RemoveCartItemRequest>;
        const expectedVersion =
          body.expectedVersion !== undefined
            ? Number(body.expectedVersion)
            : Number(req.query.expectedVersion ?? -1);
        const cart = await cartsService.removeItem(
          req.staffSession!.restaurantId,
          sessionId,
          String(req.params.cartItemId ?? ""),
          expectedVersion,
          { staffActorId: req.staffSession!.staffId }
        );
        res.json({ cart });
      } catch (err) {
        handleCartError(err, res, next);
      }
    }
  );

  return router;
}
