import type { NextFunction, Request, Response } from "express";
import type { Pool } from "pg";
import type { ApiErrorResponse, GuestSessionDto } from "@restaurant/shared";
import { parseCookies } from "./staff-auth.middleware.js";
import { hashOpaqueToken } from "../modules/guest-sessions/guest-crypto.js";

export const GUEST_SESSION_COOKIE_NAME = "ro_guest_session";
export const GUEST_DEVICE_COOKIE_NAME = "ro_device_id";

declare global {
  namespace Express {
    interface Request {
      guestSession?: GuestSessionDto;
    }
  }
}

interface GuestLookupRow {
  restaurant_id: string;
  table_session_id: string;
  table_id: string;
  table_number: string;
  session_status: "active" | "closed";
  primary_diner_id: string | null;
  controller_revoked_at: Date | null;
}

export function requireGuestAuth(pool: Pick<Pool, "query">) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const cookies = parseCookies(req.headers.cookie);
      const token = cookies[GUEST_SESSION_COOKIE_NAME];
      if (!token) {
        const body: ApiErrorResponse = {
          error: { code: "GUEST_UNAUTHORIZED", message: "Table controller session required." },
        };
        res.status(401).json(body);
        return;
      }

      const tokenHash = hashOpaqueToken(token);
      const lookup = await pool.query<GuestLookupRow>(
        "SELECT * FROM app.lookup_guest_session_by_token_hash($1)",
        [tokenHash]
      );
      const row = lookup.rows[0];
      if (!row || row.session_status !== "active") {
        const body: ApiErrorResponse = {
          error: {
            code: "GUEST_SESSION_EXPIRED",
            message: "Your table session has ended.",
          },
        };
        res.status(401).json(body);
        return;
      }

      if (row.controller_revoked_at !== null) {
        const body: ApiErrorResponse = {
          error: {
            code: "CONTROLLER_TRANSFERRED",
            message: "Control was transferred. Please ask the waiter.",
          },
        };
        res.status(401).json(body);
        return;
      }

      req.guestSession = {
        restaurantId: row.restaurant_id,
        tableSessionId: row.table_session_id,
        tableId: row.table_id,
        tableNumber: row.table_number,
        primaryDinerId: row.primary_diner_id,
      };
      next();
    } catch (err) {
      next(err);
    }
  };
}
