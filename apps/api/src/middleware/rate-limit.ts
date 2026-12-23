import crypto from "node:crypto";
import type { NextFunction, Request, Response, RequestHandler } from "express";
import type { Pool } from "pg";
import { rateLimit } from "express-rate-limit";
import type { ApiErrorResponse, StaffRole } from "@restaurant/shared";
import { hashToken } from "../auth/otp-crypto.js";
import { hashOpaqueToken } from "../modules/guest-sessions/guest-crypto.js";
import { parseCookies, STAFF_SESSION_COOKIE_NAME } from "./staff-auth.middleware.js";
import { GUEST_SESSION_COOKIE_NAME } from "./guest-auth.middleware.js";

const FIFTEEN_MIN_MS = 15 * 60 * 1000;
const ONE_HOUR_MS = 60 * 60 * 1000;
const ONE_MIN_MS = 60 * 1000;

export interface CachedStaffLookupRow {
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

export interface CachedGuestLookupRow {
  restaurant_id: string;
  table_session_id: string;
  table_id: string;
  table_number: string;
  session_status: "active" | "closed";
  primary_diner_id: string | null;
  controller_revoked_at: Date | null;
}

declare global {
  namespace Express {
    interface Request {
      validatedSessionRateLimitKey?: string;
      _staffLookupCache?: { tokenHash: string; row: CachedStaffLookupRow | null };
      _guestLookupCache?: { tokenHash: string; row: CachedGuestLookupRow | null };
    }
  }
}

export function hashRateLimitKey(value: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(value).digest("hex");
}

function getValidatedSessionKey(req: Request): string | null {
  if (req.validatedSessionRateLimitKey) return req.validatedSessionRateLimitKey;
  if (req.staffSession) return `staff:${req.staffSession.sessionId}`;
  if (req.guestSession) return `guest:${req.guestSession.tableSessionId}`;
  return null;
}

function isHealthPath(req: Request): boolean {
  return req.path === "/health" || req.path === "/api/health";
}

function normalizePhoneKey(rawPhone: unknown): string {
  if (typeof rawPhone !== "string") return "";
  let digits = rawPhone.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("0")) {
    digits = digits.slice(1);
  }
  if (digits.length === 10 && /^[6-9]\d{9}$/.test(digits)) {
    digits = `91${digits}`;
  }
  return digits;
}

function sendRateLimitError(
  res: Response,
  retryAfterSeconds: number,
  message = "Too many requests. Please try again later."
): void {
  res.setHeader("Retry-After", String(Math.max(1, Math.ceil(retryAfterSeconds))));
  const body: ApiErrorResponse = {
    error: {
      code: "RATE_LIMITED",
      message,
    },
  };
  res.status(429).json(body);
}

export interface RateLimitSetOptions {
  hashSecret: string;
  pool?: Pick<Pool, "query">;
  onRateLimited?: (req: Request, routeLabel: string) => void;
}

function makeLimiter(opts: {
  windowMs: number;
  limit: number;
  routeLabel: string;
  message?: string;
  keyGenerator: (req: Request) => string;
  skip?: (req: Request) => boolean;
  onRateLimited?: (req: Request, routeLabel: string) => void;
}): RequestHandler {
  const defaultRetrySeconds = Math.ceil(opts.windowMs / 1000);
  return rateLimit({
    windowMs: opts.windowMs,
    limit: opts.limit,
    standardHeaders: true,
    legacyHeaders: false,
    validate: { xForwardedForHeader: false, keyGeneratorIpFallback: false },
    keyGenerator: opts.keyGenerator,
    skip: opts.skip,
    handler: (req: Request, res: Response) => {
      opts.onRateLimited?.(req, opts.routeLabel);
      const resetTime = (req as Request & { rateLimit?: { resetTime?: Date } }).rateLimit
        ?.resetTime;
      const retrySeconds = resetTime
        ? Math.max(1, Math.ceil((resetTime.getTime() - Date.now()) / 1000))
        : defaultRetrySeconds;
      sendRateLimitError(res, retrySeconds, opts.message);
    },
  });
}

export interface ApiRateLimiters {
  resolveSessionBucket: RequestHandler;
  global: RequestHandler;
  globalSession: RequestHandler;
  staffRequestOtpIp: RequestHandler;
  staffRequestOtpEmail: RequestHandler;
  staffVerifyOtpIp: RequestHandler;
  loyaltyOtpIp: RequestHandler;
  loyaltyOtpRequestPhone: RequestHandler;
  loyaltyOtpVerifyPhone: RequestHandler;
  guestJoinIp: RequestHandler;
  paymentsWebhookIp: RequestHandler;
  menuImportUploadIp: RequestHandler;
  menuImportUploadRestaurant: RequestHandler;
  menuImportUploadConcurrency: RequestHandler;
}

export function createApiRateLimiters(options: RateLimitSetOptions): ApiRateLimiters {
  const ipKey = (req: Request) => req.ip || req.socket?.remoteAddress || "unknown";
  const secret = options.hashSecret;
  const cb = options.onRateLimited;
  const pool = options.pool;

  let activeUploads = 0;
  const maxConcurrentUploads = 2;

  const resolveSessionBucket: RequestHandler = async (
    req: Request,
    _res: Response,
    next: NextFunction
  ) => {
    try {
      if (!pool || isHealthPath(req)) {
        next();
        return;
      }

      const cookies = parseCookies(req.headers.cookie);
      const staffToken = cookies[STAFF_SESSION_COOKIE_NAME];
      if (staffToken && staffToken.length >= 16) {
        const tokenHash = hashToken(staffToken);
        const lookup = await pool.query<CachedStaffLookupRow>(
          "SELECT * FROM app.lookup_staff_session_by_token_hash($1)",
          [tokenHash]
        );
        const row = lookup.rows[0] ?? null;
        req._staffLookupCache = { tokenHash, row };
        if (
          row &&
          row.is_active &&
          row.revoked_at === null &&
          new Date(row.expires_at).getTime() > Date.now()
        ) {
          req.validatedSessionRateLimitKey = `staff:${row.session_id}`;
          next();
          return;
        }
      }

      const guestToken = cookies[GUEST_SESSION_COOKIE_NAME];
      if (guestToken && guestToken.length >= 16) {
        const tokenHash = hashOpaqueToken(guestToken);
        const lookup = await pool.query<CachedGuestLookupRow>(
          "SELECT * FROM app.lookup_guest_session_by_token_hash($1)",
          [tokenHash]
        );
        const row = lookup.rows[0] ?? null;
        req._guestLookupCache = { tokenHash, row };
        if (
          row &&
          row.session_status === "active" &&
          row.controller_revoked_at === null
        ) {
          req.validatedSessionRateLimitKey = `guest:${row.table_session_id}`;
          next();
          return;
        }
      }

      next();
    } catch {
      // On lookup failure, fall back safely to the global per-IP bucket.
      next();
    }
  };

  const menuImportUploadConcurrency: RequestHandler = (
    req: Request,
    res: Response,
    next: NextFunction
  ) => {
    if (activeUploads >= maxConcurrentUploads) {
      cb?.(req, "menu_import_upload_concurrency");
      sendRateLimitError(
        res,
        5,
        "Too many concurrent menu uploads. Please retry in a few seconds."
      );
      return;
    }
    activeUploads += 1;
    let released = false;
    const release = () => {
      if (!released) {
        released = true;
        activeUploads = Math.max(0, activeUploads - 1);
      }
    };
    res.once("finish", release);
    res.once("close", release);
    next();
  };

  return {
    resolveSessionBucket,
    global: makeLimiter({
      windowMs: FIFTEEN_MIN_MS,
      limit: 3000,
      routeLabel: "global",
      keyGenerator: ipKey,
      skip: (req) => isHealthPath(req) || getValidatedSessionKey(req) !== null,
      onRateLimited: cb,
    }),
    globalSession: makeLimiter({
      windowMs: FIFTEEN_MIN_MS,
      limit: 600,
      routeLabel: "global_session",
      keyGenerator: (req) => {
        const sessionKey = getValidatedSessionKey(req);
        return sessionKey
          ? `sess:${hashRateLimitKey(sessionKey, secret)}`
          : `ip:${ipKey(req)}`;
      },
      skip: (req) => isHealthPath(req) || getValidatedSessionKey(req) === null,
      onRateLimited: cb,
    }),
    staffRequestOtpIp: makeLimiter({
      windowMs: FIFTEEN_MIN_MS,
      limit: 30,
      routeLabel: "staff_request_otp_ip",
      keyGenerator: ipKey,
      onRateLimited: cb,
    }),
    staffRequestOtpEmail: makeLimiter({
      windowMs: FIFTEEN_MIN_MS,
      limit: 3,
      routeLabel: "staff_request_otp_email",
      keyGenerator: (req) => {
        const rawEmail =
          typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
        return rawEmail
          ? `email:${hashRateLimitKey(rawEmail, secret)}`
          : `ip:${ipKey(req)}`;
      },
      onRateLimited: cb,
    }),
    staffVerifyOtpIp: makeLimiter({
      windowMs: FIFTEEN_MIN_MS,
      limit: 30,
      routeLabel: "staff_verify_otp_ip",
      keyGenerator: ipKey,
      onRateLimited: cb,
    }),
    loyaltyOtpIp: makeLimiter({
      windowMs: FIFTEEN_MIN_MS,
      limit: 30,
      routeLabel: "loyalty_otp_ip",
      keyGenerator: ipKey,
      onRateLimited: cb,
    }),
    loyaltyOtpRequestPhone: makeLimiter({
      windowMs: FIFTEEN_MIN_MS,
      limit: 5,
      routeLabel: "loyalty_otp_request_phone",
      keyGenerator: (req) => {
        const phone = normalizePhoneKey(req.body?.phone);
        return phone
          ? `phone:${hashRateLimitKey(phone, secret)}`
          : `ip:${ipKey(req)}`;
      },
      onRateLimited: cb,
    }),
    loyaltyOtpVerifyPhone: makeLimiter({
      windowMs: FIFTEEN_MIN_MS,
      limit: 10,
      routeLabel: "loyalty_otp_verify_phone",
      keyGenerator: (req) => {
        const phone = normalizePhoneKey(req.body?.phone);
        return phone
          ? `phone:${hashRateLimitKey(phone, secret)}`
          : `ip:${ipKey(req)}`;
      },
      onRateLimited: cb,
    }),
    guestJoinIp: makeLimiter({
      windowMs: FIFTEEN_MIN_MS,
      limit: 400,
      routeLabel: "guest_join_ip",
      keyGenerator: ipKey,
      onRateLimited: cb,
    }),
    paymentsWebhookIp: makeLimiter({
      windowMs: ONE_MIN_MS,
      limit: 300,
      routeLabel: "payments_webhook_ip",
      keyGenerator: ipKey,
      onRateLimited: cb,
    }),
    menuImportUploadIp: makeLimiter({
      windowMs: ONE_HOUR_MS,
      limit: 5,
      routeLabel: "menu_import_upload_ip",
      keyGenerator: ipKey,
      onRateLimited: cb,
    }),
    menuImportUploadRestaurant: makeLimiter({
      windowMs: ONE_HOUR_MS,
      limit: 5,
      routeLabel: "menu_import_upload_restaurant",
      keyGenerator: (req) =>
        req.staffSession?.restaurantId
          ? `rest:${req.staffSession.restaurantId}`
          : `ip:${ipKey(req)}`,
      onRateLimited: cb,
    }),
    menuImportUploadConcurrency,
  };
}
