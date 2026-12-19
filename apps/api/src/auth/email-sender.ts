import type { ApiConfig } from "../config/env.js";

export interface StaffOtpEmailPayload {
  to: string;
  displayName: string;
  code: string;
  expiresMinutes: number;
}

export interface EmailSender {
  sendStaffOtpEmail(payload: StaffOtpEmailPayload): Promise<void>;
}

export class ResendEmailSender implements EmailSender {
  constructor(
    private readonly apiKey: string,
    private readonly fromEmail: string
  ) {}

  async sendStaffOtpEmail(payload: StaffOtpEmailPayload): Promise<void> {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: this.fromEmail,
        to: [payload.to],
        subject: "Your staff sign-in code",
        text: `Hello ${payload.displayName},\n\nYour one-time sign-in code is: ${payload.code}\n\nThis code expires in ${payload.expiresMinutes} minutes and can only be used once.\n`,
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Resend email delivery failed (${res.status}): ${errText.slice(0, 200)}`);
    }
  }
}

export class DevConsoleEmailSender implements EmailSender {
  constructor(private readonly logToConsole: boolean) {}

  async sendStaffOtpEmail(payload: StaffOtpEmailPayload): Promise<void> {
    if (this.logToConsole) {
      console.log(
        `[dev-otp] to=${payload.to} code=${payload.code} expires=${payload.expiresMinutes}m`
      );
    }
  }
}

export function assertE2eOtpCaptureAllowed(config: ApiConfig): void {
  if (config.environment !== "test") {
    throw new Error(
      `Refusing to enable E2E OTP capture in environment "${config.environment}".`
    );
  }
  if (
    config.dataMode !== "dummy" ||
    config.paymentMode !== "test_only" ||
    config.aiProvider !== "dummy"
  ) {
    throw new Error(
      "Refusing to enable E2E OTP capture without dummy data, test_only payments, and dummy AI."
    );
  }
  const dbUrl = config.supabaseDbUrl ?? config.supabaseDirectUrl;
  if (!dbUrl) {
    throw new Error("Refusing to enable E2E OTP capture without a local test database URL.");
  }
  let parsed: URL;
  try {
    parsed = new URL(dbUrl);
  } catch {
    throw new Error("Refusing to enable E2E OTP capture with invalid database URL.");
  }
  const host = parsed.hostname.toLowerCase();
  const dbName = parsed.pathname.replace(/^\//, "").toLowerCase();
  if (
    (host !== "localhost" && host !== "127.0.0.1") ||
    host.includes("supabase") ||
    !dbName.includes("test")
  ) {
    throw new Error(
      `Refusing to enable E2E OTP capture against non-local or non-test database "${host}/${dbName}".`
    );
  }
}

export class E2eMemoryEmailSender implements EmailSender {
  private readonly captured = new Map<string, StaffOtpEmailPayload[]>();

  constructor(config: ApiConfig) {
    assertE2eOtpCaptureAllowed(config);
  }

  async sendStaffOtpEmail(payload: StaffOtpEmailPayload): Promise<void> {
    const key = payload.to.trim().toLowerCase();
    const list = this.captured.get(key) ?? [];
    list.push(payload);
    this.captured.set(key, list);
  }

  getLatestCode(email: string): string | null {
    const list = this.captured.get(email.trim().toLowerCase());
    if (!list || list.length === 0) return null;
    return list[list.length - 1]!.code;
  }

  clear(): void {
    this.captured.clear();
  }
}

export function createEmailSender(
  config: ApiConfig,
  env: NodeJS.ProcessEnv = process.env
): EmailSender {
  if (env.ENABLE_E2E_OTP_CAPTURE === "true") {
    return new E2eMemoryEmailSender(config);
  }
  if (config.resendApiKey) {
    return new ResendEmailSender(config.resendApiKey, config.resendFromEmail);
  }
  if (config.environment === "prototype") {
    throw new Error(
      "RESEND_API_KEY is required in prototype environment for staff OTP delivery."
    );
  }
  return new DevConsoleEmailSender(config.environment === "development");
}
