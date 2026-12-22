import crypto from "node:crypto";
import type { NextFunction, Request, Response, RequestHandler } from "express";
import { rateLimit } from "express-rate-limit";
import type { ApiErrorResponse } from "@restaurant/shared";
import { parseCookies, STAFF_SESSION_COOKIE_NAME } from "./staff-auth.middleware.js";
import { GUEST_SESSION_COOKIE_NAME } from "./guest-auth.middleware.js";

const FIFTEEN_MIN_MS = 15 * 60 * 1000;
const ONE_HOUR_MS = 60 * 60 * 1000;
const ONE_MIN_MS = 60 * 1000;

export function hashRateLimitKey(value: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(value).digest("hex");
}

function getSessionCookieValue(req: Request): string | null {
  const cookies = parseCookies(req.headers.cookie);
  const staff = cookies[STAFF_SESSION_COOKIE_NAME];
  if (staff && staff.length >= 16) return `staff:${staff}`;
  const guest = cookies[GUEST_SESSION_COOKIE_NAME];
  if (guest && guest.length >= 16) return `guest:${guest}`;
  return null;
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
  global: RequestHandler;
  globalSession: RequestHandler;
  staffRequestOtpIp: RequestHandler;
  staffRequestOtpEmail: RequestHandler;
  staffVerifyOtpIp: RequestHandler;
  loyaltyOtpIp: RequestHandler;
  loyaltyOtpPhone: RequestHandler;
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

  let activeUploads = 0;
  const maxConcurrentUploads = 2;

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
    global: makeLimiter({
      windowMs: FIFTEEN_MIN_MS,
      limit: 3000,
      routeLabel: "global",
      keyGenerator: ipKey,
      skip: (req) =>
        req.path === "/health" ||
        req.path === "/api/health" ||
        getSessionCookieValue(req) !== null,
      onRateLimited: cb,
    }),
    globalSession: makeLimiter({
      windowMs: FIFTEEN_MIN_MS,
      limit: 600,
      routeLabel: "global_session",
      keyGenerator: (req) => {
        const cookieVal = getSessionCookieValue(req);
        return cookieVal
          ? `sess:${hashRateLimitKey(cookieVal, secret)}`
          : `ip:${ipKey(req)}`;
      },
      skip: (req) =>
        req.path === "/health" ||
        req.path === "/api/health" ||
        getSessionCookieValue(req) === null,
      onRateLimited: cb,
    }),
    staffRequestOtpIp: makeLimiter({
      windowMs: FIFTEEN_MIN_MS,
      limit: 5,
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
    loyaltyOtpPhone: makeLimiter({
      windowMs: FIFTEEN_MIN_MS,
      limit: 5,
      routeLabel: "loyalty_otp_phone",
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
