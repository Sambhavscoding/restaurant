import { type PaymentMode, PROTOTYPE_MODES } from "@restaurant/shared";

export interface WebEnvConfig {
  dataMode: typeof PROTOTYPE_MODES.DATA_MODE;
  paymentMode: PaymentMode;
  wsUrl: string;
  appUrl: string | null;
}

/**
 * Client-safe prototype configuration.
 * Never defaults to any production host or test payment simulator.
 */
export function getWebEnvConfig(): WebEnvConfig {
  const dataMode = process.env.NEXT_PUBLIC_PROTOTYPE_DATA_MODE ?? PROTOTYPE_MODES.DATA_MODE;
  const rawPaymentMode = (process.env.NEXT_PUBLIC_PAYMENT_MODE ?? "").trim();

  if (dataMode !== PROTOTYPE_MODES.DATA_MODE) {
    throw new Error(`Invalid NEXT_PUBLIC_PROTOTYPE_DATA_MODE: ${dataMode}`);
  }

  const paymentMode: PaymentMode =
    rawPaymentMode === PROTOTYPE_MODES.PAYMENT_MODE
      ? "test_only"
      : rawPaymentMode === "gateway"
        ? "gateway"
        : "disabled";

  const rawAppUrl = (process.env.NEXT_PUBLIC_APP_URL ?? "").trim().replace(/\/+$/, "");

  return {
    dataMode: PROTOTYPE_MODES.DATA_MODE,
    paymentMode,
    wsUrl: process.env.NEXT_PUBLIC_WS_URL ?? "ws://127.0.0.1:4000",
    appUrl: rawAppUrl || null,
  };
}
