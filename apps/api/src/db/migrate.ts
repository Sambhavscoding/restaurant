import "dotenv/config";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { loadApiConfig } from "../config/env.js";
import { resolvePgSslOption } from "./pool.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(__dirname, "../../../../supabase/migrations");

async function runMigrations(): Promise<void> {
  const config = loadApiConfig();
  if (!config.supabaseDirectUrl) {
    throw new Error(
      "SUPABASE_DIRECT_URL is required to run migrations (use direct/session mode, not transaction pooler)."
    );
  }

  const client = new Client({
    connectionString: config.supabaseDirectUrl,
    ssl: resolvePgSslOption(
      config.supabaseDirectUrl,
      config.supabaseSslRejectUnauthorized
    ),
  });

  await client.connect();

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        version text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      );
    `);

    const entries = await fs.readdir(MIGRATIONS_DIR);
    const sqlFiles = entries.filter((f) => f.endsWith(".sql")).sort();

    for (const file of sqlFiles) {
      const existing = await client.query<{ version: string }>(
        "SELECT version FROM public.schema_migrations WHERE version = $1",
        [file]
      );
      if (existing.rowCount && existing.rowCount > 0) {
        console.log(`[migrate] skipping already applied: ${file}`);
        continue;
      }

      const sql = await fs.readFile(path.join(MIGRATIONS_DIR, file), "utf8");
      console.log(`[migrate] applying: ${file}`);
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO public.schema_migrations (version) VALUES ($1)", [
          file,
        ]);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }

    console.log("[migrate] all migrations up to date.");
  } finally {
    await client.end();
  }
}

runMigrations().catch((err) => {
  console.error("[migrate] failed:", err);
  process.exit(1);
});
