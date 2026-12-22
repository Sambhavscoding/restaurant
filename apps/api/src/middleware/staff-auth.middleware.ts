import type { NextFunction, Request, Response } from "express";
import type { Pool } from "pg";
import type { ApiErrorResponse, StaffRole, StaffSessionDto } from "@restaurant/shared";
import { hashToken } from "../auth/otp-crypto.js";
import { withTenantTransaction } from "../db/tenant-context.js";
import { logSecurityEvent } from "../security/security-log.js";

export const STAFF_SESSION_COOKIE_NAME = "ro_staff_session";

declare global {
  namespace Express {
    interface Request {
      staffSession?: StaffSessionDto;
    }
  }
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) return {};
  const result: Record<string, string> = {};
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

interface SessionLookupRow {
  session_id: string;
  restaurant_id: string;
  staff_id: string;
  email: string;
  display_name: string;
  role: StaffRole;
  is_active: boolean;
  expires_at: Date;
  revoked_at: Date | null;
}

function unauthorized(res: Response, message = "Authentication required."): void {
  const body: ApiErrorResponse = {
    error: { code: "UNAUTHORIZED", message },
  };
  res.status(401).json(body);
}

function forbidden(res: Response, message = "Insufficient permissions."): void {
  const body: ApiErrorResponse = {
    error: { code: "FORBIDDEN", message },
  };
  res.status(403).json(body);
}

export function requireStaffAuth(pool: Pick<Pool, "query">) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const cookies = parseCookies(req.headers.cookie);
      const token = cookies[STAFF_SESSION_COOKIE_NAME];
      if (!token) {
        unauthorized(res);
        return;
      }

      const tokenHash = hashToken(token);
      const cached =
        req._staffLookupCache && req._staffLookupCache.tokenHash === tokenHash
          ? req._staffLookupCache
          : null;
      const row = cached
        ? cached.row
        : (
            await pool.query<SessionLookupRow>(
              "SELECT * FROM app.lookup_staff_session_by_token_hash($1)",
              [tokenHash]
            )
          ).rows[0];
      if (
        !row ||
        !row.is_active ||
        row.revoked_at !== null ||
        new Date(row.expires_at).getTime() <= Date.now()
      ) {
        logSecurityEvent({
          event: "session_invalid_or_revoked",
          requestId: (req as Request & { requestId?: string }).requestId,
          ip: req.ip || "unknown",
          actorType: "staff",
          ...(row ? { actorId: row.staff_id, restaurantId: row.restaurant_id } : {}),
          route: `${req.method} ${req.path}`,
          outcome: !row ? "not_found" : !row.is_active ? "inactive" : row.revoked_at ? "revoked" : "expired",
        });
        unauthorized(res, "Session expired or revoked.");
        return;
      }

      req.staffSession = {
        sessionId: row.session_id,
        staffId: row.staff_id,
        restaurantId: row.restaurant_id,
        email: row.email,
        displayName: row.display_name,
        role: row.role,
        expiresAt: new Date(row.expires_at).toISOString(),
      };
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requireRole(...allowedRoles: StaffRole[]) {
  const allowed = new Set<StaffRole>(allowedRoles);
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.staffSession) {
      unauthorized(res);
      return;
    }
    if (!allowed.has(req.staffSession.role)) {
      forbidden(res, "Your role is not permitted for this action.");
      return;
    }
    next();
  };
}

export function requireTableAssignment(
  pool: Pick<Pool, "connect">,
  options: { allowAdminOverride?: boolean } = {}
) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const session = req.staffSession;
      if (!session) {
        unauthorized(res);
        return;
      }

      if (options.allowAdminOverride && session.role === "admin") {
        next();
        return;
      }

      const rawTableId = req.params.tableId;
      const tableId = Array.isArray(rawTableId) ? rawTableId[0] : rawTableId;
      if (!tableId) {
        forbidden(res, "Table identifier is required.");
        return;
      }

      const assigned = await withTenantTransaction(
        pool,
        session.restaurantId,
        async (client) => {
          const result = await client.query<{ assigned_waiter_id: string | null }>(
            "SELECT assigned_waiter_id FROM tables WHERE id = $1",
            [tableId]
          );
          return result.rows[0]?.assigned_waiter_id ?? null;
        }
      );

      if (assigned !== session.staffId) {
        forbidden(res, "You are not assigned to this table.");
        return;
      }

      next();
    } catch (err) {
      next(err);
    }
  };
}
