import { PROTOTYPE_MODES } from "@restaurant/shared";

export interface WebEnvConfig {
  dataMode: typeof PROTOTYPE_MODES.DATA_MODE;
  paymentMode: typeof PROTOTYPE_MODES.PAYMENT_MODE;
  wsUrl: string;
}

/**
 * Client-safe prototype configuration.
 * Never defaults to any production host or live payment mode.
 */
export function getWebEnvConfig(): WebEnvConfig {
  const dataMode = process.env.NEXT_PUBLIC_PROTOTYPE_DATA_MODE ?? PROTOTYPE_MODES.DATA_MODE;
  const paymentMode = process.env.NEXT_PUBLIC_PAYMENT_MODE ?? PROTOTYPE_MODES.PAYMENT_MODE;

  if (dataMode !== PROTOTYPE_MODES.DATA_MODE) {
    throw new Error(`Invalid NEXT_PUBLIC_PROTOTYPE_DATA_MODE: ${dataMode}`);
  }
  if (paymentMode !== PROTOTYPE_MODES.PAYMENT_MODE) {
    throw new Error(`Invalid NEXT_PUBLIC_PAYMENT_MODE: ${paymentMode}`);
  }

  return {
    dataMode: PROTOTYPE_MODES.DATA_MODE,
    paymentMode: PROTOTYPE_MODES.PAYMENT_MODE,
    wsUrl: process.env.NEXT_PUBLIC_WS_URL ?? "ws://127.0.0.1:4000",
  };
}
