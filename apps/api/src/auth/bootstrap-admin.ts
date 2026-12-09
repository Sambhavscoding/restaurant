import "dotenv/config";
import { Client } from "pg";
import { loadApiConfig } from "../config/env.js";

/**
 * One-time setup script to create the initial restaurant, outlet, and first admin account.
 * Usage:
 *   ADMIN_EMAIL=owner@example.com ADMIN_NAME="Owner" RESTAURANT_SLUG=demo-bistro npm run auth:bootstrap-admin --workspace=@restaurant/api
 */
async function bootstrapFirstAdmin(): Promise<void> {
  const config = loadApiConfig();
  if (!config.supabaseDirectUrl) {
    throw new Error("SUPABASE_DIRECT_URL is required for bootstrap-admin.");
  }

  const adminEmail = (process.env.ADMIN_EMAIL ?? "").trim().toLowerCase();
  const adminName = (process.env.ADMIN_NAME ?? "Restaurant Owner").trim();
  const restaurantName = (process.env.RESTAURANT_NAME ?? "Demo Bistro").trim();
  const restaurantSlug = (process.env.RESTAURANT_SLUG ?? "demo-bistro").trim().toLowerCase();

  if (!adminEmail || !adminEmail.includes("@")) {
    throw new Error("Set ADMIN_EMAIL to a valid email address before running bootstrap-admin.");
  }

  const client = new Client({
    connectionString: config.supabaseDirectUrl,
    ssl: {
      rejectUnauthorized: config.supabaseSslRejectUnauthorized,
    },
  });

  await client.connect();
  try {
    await client.query("BEGIN");

    const restRes = await client.query<{ id: string }>(
      `INSERT INTO restaurants (slug, name)
       VALUES ($1, $2)
       ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      [restaurantSlug, restaurantName]
    );
    const restaurantId = restRes.rows[0].id;

    await client.query("SELECT set_config('app.current_restaurant_id', $1, true)", [
      restaurantId,
    ]);

    const outletExists = await client.query<{ id: string }>(
      "SELECT id FROM outlets WHERE restaurant_id = $1 LIMIT 1",
      [restaurantId]
    );
    if (!outletExists.rowCount) {
      await client.query(
        "INSERT INTO outlets (restaurant_id, name) VALUES ($1, $2)",
        [restaurantId, `${restaurantName} - Main Outlet`]
      );
    }

    const adminRes = await client.query<{ id: string }>(
      `INSERT INTO staff_memberships (restaurant_id, email, display_name, role)
       VALUES ($1, $2, $3, 'admin')
       ON CONFLICT (restaurant_id, email) DO NOTHING
       RETURNING id`,
      [restaurantId, adminEmail, adminName]
    );

    if (adminRes.rowCount && adminRes.rowCount > 0) {
      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id)
         VALUES ($1, 'system', NULL, 'staff.bootstrap_admin', 'staff_membership', $2)`,
        [restaurantId, adminRes.rows[0].id]
      );
      console.log(
        `[bootstrap-admin] created admin ${adminEmail} for restaurant "${restaurantSlug}" (${restaurantId})`
      );
    } else {
      console.log(
        `[bootstrap-admin] admin ${adminEmail} already exists for restaurant "${restaurantSlug}"`
      );
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    await client.end();
  }
}

bootstrapFirstAdmin().catch((err) => {
  console.error("[bootstrap-admin] failed:", err);
  process.exit(1);
});
