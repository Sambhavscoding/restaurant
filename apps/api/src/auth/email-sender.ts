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

export function createEmailSender(config: ApiConfig): EmailSender {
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
