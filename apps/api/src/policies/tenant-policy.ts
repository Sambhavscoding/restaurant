const UUID_V4_OR_ANY_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class TenantScopeError extends Error {
  readonly code = "TENANT_SCOPE_ERROR";

  constructor(message: string) {
    super(message);
    this.name = "TenantScopeError";
  }
}

/**
 * Validates that a restaurantId is a well-formed UUID before binding to DB context.
 */
export function assertValidRestaurantId(restaurantId: string): string {
  const trimmed = restaurantId?.trim() ?? "";
  if (!UUID_V4_OR_ANY_REGEX.test(trimmed)) {
    throw new TenantScopeError("Invalid or missing restaurantId.");
  }
  return trimmed.toLowerCase();
}

/**
 * Defense-in-depth backend check ensuring a loaded record belongs to the active tenant.
 */
export function assertTenantOwnership(
  expectedRestaurantId: string,
  actualRestaurantId: string
): void {
  const expected = assertValidRestaurantId(expectedRestaurantId);
  const actual = assertValidRestaurantId(actualRestaurantId);
  if (expected !== actual) {
    throw new TenantScopeError("Cross-restaurant access denied.");
  }
}
