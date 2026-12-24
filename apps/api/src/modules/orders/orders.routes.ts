import { Router, type NextFunction, type Request, type Response } from "express";
import type { Pool } from "pg";
import {
  API_PATHS,
  type AddOrderItemRequest,
  type ApiErrorResponse,
  type CancelOrderRequest,
  type UpdateOrderItemRequest,
} from "@restaurant/shared";
import { requireGuestAuth } from "../../middleware/guest-auth.middleware.js";
import { validateBody, validateParams } from "../../middleware/validate.js";
import {
  orderAddItemSchema,
  orderCancelSchema,
  orderIdParamsSchema,
  orderItemParamsSchema,
  orderUpdateItemSchema,
} from "../../security/validation-schemas.js";
import { requireRole, requireStaffAuth } from "../../middleware/staff-auth.middleware.js";
import { MenuServiceError } from "../menu/menu.service.js";
import { OrderServiceError, OrdersService } from "./orders.service.js";

function handleOrderError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof OrderServiceError || err instanceof MenuServiceError) {
    const body: ApiErrorResponse = {
      error: { code: err.code, message: err.message },
    };
    res.status(err.statusCode).json(body);
    return;
  }
  next(err);
}

export function createOrdersRouter(
  pool: Pick<Pool, "connect" | "query">,
  ordersService: OrdersService
): Router {
  const router = Router();
  const guestAuth = requireGuestAuth(pool);
  const staffAuth = requireStaffAuth(pool);
  const waiterOnly = requireRole("waiter");
  const waiterOrAdmin = requireRole("waiter", "admin");
  const adminOnly = requireRole("admin");

  // --- Guest order status list ---
  router.get(
    API_PATHS.ORDERS_GUEST,
    guestAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const orders = await ordersService.listGuestOrders(
          req.guestSession!.restaurantId,
          req.guestSession!.tableSessionId
        );
        res.json({ orders });
      } catch (err) {
        handleOrderError(err, res, next);
      }
    }
  );

  // --- Staff order lists ---
  router.get(
    API_PATHS.ORDERS_WAITER,
    staffAuth,
    waiterOrAdmin,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const orders = await ordersService.listStaffOrders(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          req.staffSession!.role
        );
        res.json({ orders });
      } catch (err) {
        handleOrderError(err, res, next);
      }
    }
  );

  router.get(
    API_PATHS.ORDERS_ADMIN,
    staffAuth,
    adminOnly,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const orders = await ordersService.listStaffOrders(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          "admin"
        );
        res.json({ orders });
      } catch (err) {
        handleOrderError(err, res, next);
      }
    }
  );

  // --- Waiter-only order acceptance & allergy check ---
  router.post(
    `${API_PATHS.ORDERS_GUEST}/:orderId/accept`,
    staffAuth,
    waiterOnly,
    validateParams(orderIdParamsSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const order = await ordersService.acceptOrder(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          String(req.params.orderId ?? "")
        );
        res.json({ order });
      } catch (err) {
        handleOrderError(err, res, next);
      }
    }
  );

  router.post(
    `${API_PATHS.ORDERS_GUEST}/:orderId/allergy-check`,
    staffAuth,
    waiterOrAdmin,
    validateParams(orderIdParamsSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const order = await ordersService.recordAllergyCheckAndAccept(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          String(req.params.orderId ?? ""),
          req.staffSession!.role
        );
        res.json({ order });
      } catch (err) {
        handleOrderError(err, res, next);
      }
    }
  );

  router.post(
    `${API_PATHS.ORDERS_GUEST}/:orderId/served`,
    staffAuth,
    waiterOrAdmin,
    validateParams(orderIdParamsSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        await ordersService.markOrderServed(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          String(req.params.orderId ?? ""),
          req.staffSession!.role
        );
        res.json({ ok: true });
      } catch (err) {
        handleOrderError(err, res, next);
      }
    }
  );

  // --- Pre-preparation order item edits (assigned waiter or admin) ---
  router.post(
    `${API_PATHS.ORDERS_GUEST}/:orderId/items`,
    staffAuth,
    waiterOrAdmin,
    validateParams(orderIdParamsSchema),
    validateBody(orderAddItemSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as Partial<AddOrderItemRequest>;
        const order = await ordersService.addOrderItem(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          req.staffSession!.role,
          String(req.params.orderId ?? ""),
          {
            menuItemId: String(body.menuItemId ?? ""),
            quantity: Number(body.quantity ?? 1),
            notes: body.notes,
          }
        );
        res.status(201).json({ order });
      } catch (err) {
        handleOrderError(err, res, next);
      }
    }
  );

  router.patch(
    `${API_PATHS.ORDERS_GUEST}/:orderId/items/:orderItemId`,
    staffAuth,
    waiterOrAdmin,
    validateParams(orderItemParamsSchema),
    validateBody(orderUpdateItemSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as Partial<UpdateOrderItemRequest>;
        const order = await ordersService.updateOrderItem(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          req.staffSession!.role,
          String(req.params.orderId ?? ""),
          String(req.params.orderItemId ?? ""),
          {
            quantity: Number(body.quantity ?? 1),
            notes: body.notes,
          }
        );
        res.json({ order });
      } catch (err) {
        handleOrderError(err, res, next);
      }
    }
  );

  router.delete(
    `${API_PATHS.ORDERS_GUEST}/:orderId/items/:orderItemId`,
    staffAuth,
    waiterOrAdmin,
    validateParams(orderItemParamsSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const order = await ordersService.removeOrderItem(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          req.staffSession!.role,
          String(req.params.orderId ?? ""),
          String(req.params.orderItemId ?? "")
        );
        res.json({ order });
      } catch (err) {
        handleOrderError(err, res, next);
      }
    }
  );

  // --- Admin-only pre-preparation cancellation ---
  router.post(
    `${API_PATHS.ORDERS_GUEST}/:orderId/cancel`,
    staffAuth,
    adminOnly,
    validateParams(orderIdParamsSchema),
    validateBody(orderCancelSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as Partial<CancelOrderRequest>;
        const order = await ordersService.cancelOrder(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          String(req.params.orderId ?? ""),
          String(body.reason ?? "")
        );
        res.json({ order });
      } catch (err) {
        handleOrderError(err, res, next);
      }
    }
  );

  return router;
}
