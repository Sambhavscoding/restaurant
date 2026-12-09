import type { Pool, PoolClient } from "pg";
import { assertValidRestaurantId } from "../policies/tenant-policy.js";

export interface QueryableClient {
  query: PoolClient["query"];
}

/**
 * Executes a callback inside a PostgreSQL transaction scoped to a single restaurant.
 * Uses transaction-local `set_config(..., true)` so it is safe with Supabase transaction pooling.
 */
export async function withTenantTransaction<T>(
  pool: Pick<Pool, "connect">,
  restaurantId: string,
  fn: (client: QueryableClient) => Promise<T>
): Promise<T> {
  assertValidRestaurantId(restaurantId);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.current_restaurant_id', $1, true)", [
      restaurantId,
    ]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Ignore rollback errors so the original error surfaces
    }
    throw err;
  } finally {
    client.release();
  }
}
