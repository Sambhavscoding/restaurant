/**
 * Resolves the public web base URL for table QR codes.
 * Uses configured NEXT_PUBLIC_APP_URL when provided, falling back to the
 * runtime origin in development. Never hardcodes any domain.
 */
export function resolveQrBaseUrl(
  configuredAppUrl?: string | null,
  runtimeOrigin?: string | null
): string {
  const configured = (configuredAppUrl ?? "").trim().replace(/\/+$/, "");
  if (configured) {
    return configured;
  }
  return (runtimeOrigin ?? "").trim().replace(/\/+$/, "");
}

/**
 * Builds the guest `/join?table=<token>` URL encoded into a table QR code.
 */
export function buildTableJoinUrl(baseUrl: string, qrToken: string): string {
  const cleanBase = baseUrl.trim().replace(/\/+$/, "");
  const encodedToken = encodeURIComponent(qrToken.trim());
  return cleanBase ? `${cleanBase}/join?table=${encodedToken}` : `/join?table=${encodedToken}`;
}

/**
 * Returns true when the base URL points to localhost or an IP address,
 * so admins are warned before printing QR codes for guests.
 */
export function isLocalOrIpBaseUrl(baseUrl: string): boolean {
  const trimmed = baseUrl.trim();
  if (!trimmed) {
    return false;
  }
  let hostname: string;
  try {
    hostname = new URL(trimmed).hostname.toLowerCase();
  } catch {
    return false;
  }
  const bareHost = hostname.replace(/^\[|\]$/g, "");
  if (bareHost === "localhost" || bareHost.endsWith(".localhost")) {
    return true;
  }
  if (bareHost === "::1" || bareHost === "0:0:0:0:0:0:0:1" || bareHost.includes(":")) {
    return true;
  }
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(bareHost);
}
