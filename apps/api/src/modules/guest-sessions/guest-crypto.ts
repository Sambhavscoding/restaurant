import { createHash, createHmac, randomBytes, randomInt } from "node:crypto";

export class GuestCryptoError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode = 400
  ) {
    super(message);
  }
}

/**
 * Validates and normalizes a phone number to E.164 digits (+91XXXXXXXXXX for Indian 10-digit numbers).
 * Never log the returned `e164` string; only `last4` is safe for display/metadata.
 */
export function normalizePhoneNumber(raw: string): { e164: string; last4: string } {
  const cleaned = raw.trim().replace(/[\s\-().]/g, "");
  if (!cleaned) {
    throw new GuestCryptoError("INVALID_PHONE", "Phone number is required.", 400);
  }

  let digits = cleaned.startsWith("+") ? cleaned.slice(1) : cleaned;
  if (!/^\d+$/.test(digits)) {
    throw new GuestCryptoError(
      "INVALID_PHONE",
      "Phone number must contain digits only (with optional leading +).",
      400
    );
  }

  // Normalize 10-digit Indian mobile or leading 0 + 10-digit mobile to 91XXXXXXXXXX
  if (digits.length === 11 && digits.startsWith("0")) {
    digits = digits.slice(1);
  }
  if (digits.length === 10 && /^[6-9]\d{9}$/.test(digits)) {
    digits = `91${digits}`;
  }

  if (digits.length < 10 || digits.length > 15) {
    throw new GuestCryptoError(
      "INVALID_PHONE",
      "Enter a valid 10-digit mobile number or E.164 phone number.",
      400
    );
  }

  const e164 = `+${digits}`;
  return {
    e164,
    last4: digits.slice(-4),
  };
}

/**
 * Restaurant-salted HMAC-SHA256 so the same phone produces distinct hashes across restaurants.
 * Uses dedicated PHONE_HMAC_SECRET (never OTP_HMAC_SECRET).
 */
export function hashPhoneForRestaurant(
  e164: string,
  restaurantId: string,
  phoneHmacSecret: string
): string {
  return createHmac("sha256", phoneHmacSecret)
    .update(`${restaurantId}:${e164}`)
    .digest("hex");
}

export function generateFourDigitCode(): string {
  return randomInt(0, 10000).toString().padStart(4, "0");
}

export function generateOpaqueToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashOpaqueToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
