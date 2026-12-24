import crypto from "node:crypto";

export type SecurityLogEvent =
  | "otp_request_unknown_or_limited"
  | "otp_verify_failed"
  | "otp_locked"
  | "session_invalid_or_revoked"
  | "access_denied_401"
  | "access_denied_403"
  | "csrf_rejected"
  | "webhook_signature_invalid"
  | "rate_limited"
  | "guest_table_locked"
  | "ws_auth_failed"
  | "ws_oversize_or_rate_closed"
  | "upload_rejected"
  | "billing_deadlock_retry";

export type SecurityLogActorType = "staff" | "guest" | "system" | "anonymous" | "webhook";

export interface SecurityLogRecord {
  ts: string;
  event: SecurityLogEvent;
  requestId: string;
  ipHash: string;
  actorType: SecurityLogActorType;
  actorId?: string;
  restaurantId?: string;
  route: string;
  outcome: string;
}

export interface LogSecurityEventInput {
  event: SecurityLogEvent;
  requestId?: string;
  ip?: string;
  actorType?: SecurityLogActorType;
  actorId?: string;
  restaurantId?: string;
  route: string;
  outcome: string;
}

let configuredSecret = "test-only-log-hash-secret-do-not-use-in-prod";
let logWriter: (line: string) => void = (line) => {
  process.stdout.write(line);
};

export function configureSecurityLogSecret(secret: string): void {
  if (secret.trim()) {
    configuredSecret = secret.trim();
  }
}

export function setSecurityLogWriter(writer: (line: string) => void): void {
  logWriter = writer;
}

export function resetSecurityLogWriter(): void {
  logWriter = (line) => {
    process.stdout.write(line);
  };
}

export function hashForSecurityLog(value: string, secret = configuredSecret): string {
  return crypto
    .createHmac("sha256", secret)
    .update(value || "unknown")
    .digest("hex");
}

/**
 * Writes a single JSON line security audit event to stdout.
 * NEVER pass raw emails, phone numbers, OTP codes, session tokens, cookies, or request bodies.
 */
export function logSecurityEvent(input: LogSecurityEventInput): void {
  const record: SecurityLogRecord = {
    ts: new Date().toISOString(),
    event: input.event,
    requestId: input.requestId || crypto.randomUUID(),
    ipHash: hashForSecurityLog(input.ip || "unknown"),
    actorType: input.actorType ?? "anonymous",
    ...(input.actorId ? { actorId: input.actorId } : {}),
    ...(input.restaurantId ? { restaurantId: input.restaurantId } : {}),
    route: input.route,
    outcome: input.outcome,
  };
  logWriter(`${JSON.stringify(record)}\n`);
}
