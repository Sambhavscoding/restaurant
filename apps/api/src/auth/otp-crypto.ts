import crypto from "node:crypto";

export function generateSixDigitOtp(): string {
  return crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");
}

export function hmacOtp(code: string, staffId: string, secret: string): string {
  return crypto
    .createHmac("sha256", secret)
    .update(`${staffId}:${code.trim()}`)
    .digest("hex");
}

export function verifyOtpHmac(
  code: string,
  staffId: string,
  expectedHex: string,
  secret: string
): boolean {
  const actualHex = hmacOtp(code, staffId, secret);
  const a = Buffer.from(actualHex, "hex");
  const b = Buffer.from(expectedHex, "hex");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function hashIdentifier(value: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(value).digest("hex");
}
