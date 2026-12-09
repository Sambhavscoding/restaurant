import { Router, type NextFunction, type Request, type Response } from "express";
import type { Pool } from "pg";
import { API_PATHS, type ApiErrorResponse } from "@restaurant/shared";
import {
  parseCookies,
  requireStaffAuth,
  STAFF_SESSION_COOKIE_NAME,
} from "../../middleware/staff-auth.middleware.js";
import {
  GUEST_SESSION_COOKIE_NAME,
  requireGuestAuth,
} from "../../middleware/guest-auth.middleware.js";
import { WsTicketError, WsTicketsService } from "./ws-tickets.service.js";

function runMiddleware(
  middleware: (req: Request, res: Response, next: NextFunction) => Promise<void> | void,
  req: Request,
  res: Response
): Promise<boolean> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (ok: boolean) => {
      if (!settled) {
        settled = true;
        resolve(ok);
      }
    };
    res.once("finish", () => done(false));
    Promise.resolve(
      middleware(req, res, (err?: unknown) => {
        if (err) {
          if (!settled) {
            settled = true;
            reject(err);
          }
          return;
        }
        done(true);
      })
    ).catch((err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

export function createWsTicketsRouter(
  pool: Pick<Pool, "connect" | "query">,
  service: WsTicketsService
): Router {
  const router = Router();
  const staffAuth = requireStaffAuth(pool);
  const guestAuth = requireGuestAuth(pool);

  router.post(API_PATHS.WS_TICKETS, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const cookies = parseCookies(req.headers.cookie);
      const hasStaffCookie = Boolean(cookies[STAFF_SESSION_COOKIE_NAME]);
      const hasGuestCookie = Boolean(cookies[GUEST_SESSION_COOKIE_NAME]);

      if (!hasStaffCookie && !hasGuestCookie) {
        const body: ApiErrorResponse = {
          error: { code: "UNAUTHORIZED", message: "Authentication required." },
        };
        res.status(401).json(body);
        return;
      }

      if (hasStaffCookie) {
        const ok = await runMiddleware(staffAuth, req, res);
        if (!ok || !req.staffSession || !req.staffSession.sessionId) return;

        const ticket = await service.issueTicket({
          actorType: "staff",
          restaurantId: req.staffSession.restaurantId,
          role: req.staffSession.role,
          staffId: req.staffSession.staffId,
          staffSessionId: req.staffSession.sessionId,
          ip: req.ip || "unknown",
        });
        res.status(201).json(ticket);
        return;
      }

      const ok = await runMiddleware(guestAuth, req, res);
      if (!ok || !req.guestSession) return;

      const ticket = await service.issueTicket({
        actorType: "guest",
        restaurantId: req.guestSession.restaurantId,
        tableSessionId: req.guestSession.tableSessionId,
        tableId: req.guestSession.tableId,
        ip: req.ip || "unknown",
      });
      res.status(201).json(ticket);
    } catch (err) {
      if (err instanceof WsTicketError) {
        const body: ApiErrorResponse = {
          error: { code: err.code, message: err.message },
        };
        res.status(err.statusCode).json(body);
        return;
      }
      next(err);
    }
  });

  return router;
}
