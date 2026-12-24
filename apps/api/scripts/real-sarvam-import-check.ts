// Manual verification script — requires SARVAM_API_KEY.
// Not run in CI or automated test suites.
/**
 * Manual, opt-in real Sarvam menu import verification script.
 * NOT run by `npm test` or CI.
 *
 * Usage (PowerShell):
 *   $env:SARVAM_API_KEY = "<your key>"   # never commit or print
 *   $env:TEST_DATABASE_URL = "postgres://postgres:test_password@localhost:5433/restaurant_test"
 *   npx tsx apps/api/scripts/real-sarvam-import-check.ts
 *
 * Optional: pass --save-sample to write the generated synthetic PDF to /tmp or scratch.
 */
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { AddressInfo } from "node:net";
import pg from "pg";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import {
  API_PATHS,
  type DietaryTag,
  type MenuImportDraftItem,
  type MenuImportJobDto,
} from "@restaurant/shared";
import { createApp } from "../src/app.js";
import { loadApiConfig } from "../src/config/env.js";
import { createDbPool } from "../src/db/pool.js";
import { hashToken } from "../src/auth/otp-crypto.js";
import { STAFF_SESSION_COOKIE_NAME } from "../src/middleware/staff-auth.middleware.js";
import { menuImportPublishSchema } from "../src/security/validation-schemas.js";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);
const POLL_TIMEOUT_MS = 3 * 60 * 1000;
const POLL_INTERVAL_MS = 3_000;

function describeValueShape(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "string") {
    return value.length === 0 ? "string(empty)" : `string(len=${value.length})`;
  }
  if (typeof value === "number") {
    return Number.isNaN(value) ? "number(NaN)" : `number(val=${value === 0 ? 0 : value < 0 ? "<0" : ">0"})`;
  }
  if (typeof value === "boolean") return `boolean(${value})`;
  if (Array.isArray(value)) return `array(len=${value.length})`;
  return typeof value;
}

function getAtPath(obj: unknown, path: readonly PropertyKey[]): unknown {
  let current: unknown = obj;
  for (const key of path) {
    if (current && typeof current === "object") {
      current = (current as Record<PropertyKey, unknown>)[key];
    } else {
      return undefined;
    }
  }
  return current;
}

async function buildSyntheticMenuPdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  const draw = (text: string, x: number, y: number, size = 10, isBold = false) => {
    page.drawText(text, {
      x,
      y,
      size,
      font: isBold ? bold : font,
      color: rgb(0.1, 0.1, 0.1),
    });
  };

  let y = 800;
  draw("Saffron Courtyard Kitchen (Synthetic Test Menu)", 50, y, 16, true);
  y -= 18;
  draw("All prices in INR. 100% invented sample data for parser testing.", 50, y, 9, false);
  y -= 28;

  draw("Starters", 50, y, 13, true);
  y -= 18;
  draw("1. Paneer Tikka (Paneer Bhuna Tikka) [VEG] - Rs. 260", 50, y, 10, true);
  y -= 14;
  draw("Charcoal-grilled cottage cheese cubes marinated in yogurt and gentle spices.", 62, y, 9);
  y -= 22;

  draw("2. Murgh Malai Kebab [NON-VEG] - Rs. 320", 50, y, 10, true);
  y -= 14;
  draw("Tender chicken skewers finished with cream, cardamom, and green coriander.", 62, y, 9);
  y -= 28;

  draw("Mains", 50, y, 13, true);
  y -= 18;
  draw("3. Dal Makhani (Kaali Dal) [VEG] - Rs. 240", 50, y, 10, true);
  y -= 14;
  draw("Slow-simmered black lentils finished overnight with butter and tomato puree.", 62, y, 9);
  y -= 22;

  draw("4. Kolkata Mutton Biryani [NON-VEG] - Rs. 380", 50, y, 10, true);
  y -= 14;
  draw("Fragrant aged basmati rice layered with spiced goat meat, saffron, and potato.", 62, y, 9);
  y -= 22;

  draw("5. Garden Veg Pulao [VEG] - Rs. 210", 50, y, 10, true);
  y -= 14;
  const longDescLines = [
    "Seasonal market vegetables tossed gently with whole aromatic spices including",
    "green cardamom, bay leaf, cinnamon bark, star anise, and saffron-infused long-grain",
    "basmati rice, steamed under a sealed lid to lock in every subtle herbal fragrance",
    "and served warm alongside roasted cumin cucumber raita, crisp papad, tangy house",
    "mango chutney, and lightly pickled pearl onions prepared fresh every morning.",
  ];
  for (const line of longDescLines) {
    draw(line, 62, y, 9);
    y -= 12;
  }
  y -= 10;

  draw("6. Chef Special Seasonal Thali [VEG] - Market Price", 50, y, 10, true);
  y -= 14;
  draw("Rotating regional tasting platter; ask server for today's price and curries.", 62, y, 9);
  y -= 22;

  draw("7. Sattvic Millet Khichdi [SATTVIC - NO ONION NO GARLIC / JAIN-STYLE] - Rs. 220", 50, y, 10, true);
  y -= 14;
  draw("Light foxtail millet and yellow moong lentil comfort bowl cooked in pure ghee.", 62, y, 9);
  y -= 28;

  draw("Desserts", 50, y, 13, true);
  y -= 18;
  draw("8. Shahi Tukda [VEG] - Rs. 180", 50, y, 10, true);
  y -= 14;
  draw("Crisp saffron-soaked brioche topped with cardamom rabri and toasted pistachios.", 62, y, 9);

  return Buffer.from(await doc.save());
}

async function main(): Promise<void> {
  const sarvamApiKey = (process.env.SARVAM_API_KEY ?? "").trim();
  if (!sarvamApiKey) {
    console.log(
      "SKIPPED: SARVAM_API_KEY is not set. Set SARVAM_API_KEY and TEST_DATABASE_URL (local Docker Postgres on localhost:5433) to run real Sarvam end-to-end menu import verification."
    );
    return;
  }

  const adminDbUrl = (process.env.E2E_DATABASE_URL ?? process.env.TEST_DATABASE_URL ?? "").trim();
  if (!adminDbUrl) {
    throw new Error("TEST_DATABASE_URL or E2E_DATABASE_URL pointing to local Docker Postgres is required.");
  }
  const parsed = new URL(adminDbUrl);
  if (!LOCAL_HOSTS.has(parsed.hostname.toLowerCase()) || parsed.hostname.toLowerCase().includes("supabase")) {
    throw new Error("Refusing non-local database host. Use local Docker Postgres (localhost:5433) only.");
  }

  const appDbParsed = new URL(adminDbUrl);
  appDbParsed.username = "test_api_login";
  appDbParsed.password = "test_api_login_pw";

  const restaurantId = crypto.randomUUID();
  const staffId = crypto.randomUUID();
  const sessionToken = crypto.randomBytes(32).toString("base64url");
  const sessionHash = hashToken(sessionToken);

  const adminClient = new pg.Client({ connectionString: adminDbUrl, ssl: false });
  await adminClient.connect();
  try {
    await adminClient.query(
      `INSERT INTO restaurants (id, slug, name, ai_chat_enabled, timezone)
       VALUES ($1, $2, 'Saffron Courtyard Kitchen', true, 'Asia/Kolkata')`,
      [restaurantId, `sarvam-check-${restaurantId.slice(0, 8)}`]
    );
    await adminClient.query(
      `INSERT INTO staff_memberships (id, restaurant_id, role, display_name, email, is_active)
       VALUES ($1, $2, 'admin', 'Sarvam Check Admin', $3, true)`,
      [staffId, restaurantId, `admin-${staffId.slice(0, 8)}@synthetic.test`]
    );
    await adminClient.query(
      `INSERT INTO staff_sessions (restaurant_id, staff_id, token_hash, expires_at)
       VALUES ($1, $2, $3, now() + interval '1 hour')`,
      [restaurantId, staffId, sessionHash]
    );
  } finally {
    await adminClient.end();
  }

  const config = loadApiConfig({
    NODE_ENV: "development",
    APP_ENV: "development",
    PROTOTYPE_DATA_MODE: "dummy",
    PAYMENT_MODE: "disabled",
    AI_PROVIDER: "sarvam",
    SARVAM_API_KEY: sarvamApiKey,
    SUPABASE_DB_URL: appDbParsed.toString(),
    OTP_HMAC_SECRET: "local-check-otp-secret",
    PHONE_HMAC_SECRET: "local-check-phone-secret",
    LOG_HASH_SECRET: "local-check-log-secret",
    FRONTEND_ORIGIN: "http://localhost:3010",
  });
  const pool = createDbPool(config);
  const app = createApp(config, { pool });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const cookieHeader = `${STAFF_SESSION_COOKIE_NAME}=${sessionToken}`;

  try {
    const fileFlagIdx = process.argv.indexOf("--file");
    const customFilePath = fileFlagIdx >= 0 ? process.argv[fileFlagIdx + 1] : undefined;
    let uploadBytes: Buffer;
    let uploadName: string;
    let uploadMime: string;
    if (customFilePath) {
      uploadBytes = await fs.readFile(customFilePath);
      const ext = path.extname(customFilePath).toLowerCase();
      uploadMime =
        ext === ".jpg" || ext === ".jpeg"
          ? "image/jpeg"
          : ext === ".png"
            ? "image/png"
            : "application/pdf";
      uploadName = path.basename(customFilePath);
      console.log(`Using supplied menu file: ${uploadName} (${uploadMime}, ${uploadBytes.length} bytes)`);
    } else {
      uploadBytes = await buildSyntheticMenuPdf();
      uploadName = "synthetic-menu.pdf";
      uploadMime = "application/pdf";
    }

    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(uploadBytes)], { type: uploadMime }), uploadName);

    const uploadRes = await fetch(`${baseUrl}${API_PATHS.ADMIN_MENU_IMPORTS}`, {
      method: "POST",
      headers: {
        Cookie: cookieHeader,
        "X-Requested-With": "fetch",
      },
      body: form,
    });
    if (!uploadRes.ok) {
      throw new Error(`Upload failed: HTTP ${uploadRes.status}`);
    }
    const { job: initialJob } = (await uploadRes.json()) as { job: MenuImportJobDto };
    console.log(`Uploaded menu file. jobId=${initialJob.id} status=${initialJob.status}`);

    const deadline = Date.now() + POLL_TIMEOUT_MS;
    let job: MenuImportJobDto = initialJob;
    while (
      Date.now() < deadline &&
      job.status !== "ready_for_review" &&
      job.status !== "failed" &&
      job.status !== "published"
    ) {
      await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
      const pollRes = await fetch(`${baseUrl}${API_PATHS.ADMIN_MENU_IMPORTS}/${job.id}`, {
        headers: { Cookie: cookieHeader },
      });
      if (!pollRes.ok) {
        throw new Error(`Polling job failed: HTTP ${pollRes.status}`);
      }
      job = ((await pollRes.json()) as { job: MenuImportJobDto }).job;
    }

    console.log(`Job finished: status=${job.status} parseStatus=${job.parseStatus ?? "null"}`);
    if (job.status === "failed") {
      console.log(`Failure message: ${job.errorMessage ?? "(none)"}`);
      return;
    }
    if (job.status !== "ready_for_review") {
      console.log(`Timed out after 3 minutes at status=${job.status}`);
      return;
    }

    const extracted = job.extractedItems as MenuImportDraftItem[];
    console.log(`Extracted items count: ${extracted.length}`);

    const itemSchema = menuImportPublishSchema.shape.items.element;
    const mappedItems = extracted.map((row) => ({
      draftId: row.draftId,
      categoryName: row.categoryName.trim(),
      nameEn: row.nameEn.trim(),
      nameHi: row.nameHi?.trim() || null,
      nameBn: row.nameBn?.trim() || null,
      priceRupees: row.priceRupees === null ? null : Number(row.priceRupees),
      prepMinutes: row.prepMinutes !== null ? Number(row.prepMinutes) : null,
      dietaryTag: row.dietaryTag as DietaryTag,
      descriptionEn: row.descriptionEn?.trim() || null,
      descriptionHi: row.descriptionHi?.trim() || null,
      descriptionBn: row.descriptionBn?.trim() || null,
      descriptionIsAi: row.descriptionIsAi,
      allergenTags: row.allergenTags ?? [],
      searchAliases: row.searchAliases ?? [],
      dietaryConfirmed: row.dietaryTag !== null,
      allowNonVegNameOverride: false,
    }));

    for (let i = 0; i < mappedItems.length; i += 1) {
      const item = mappedItems[i]!;
      const check = itemSchema.safeParse(item);
      if (check.success) {
        const flags: string[] = [];
        if (check.data.priceRupees === 0) flags.push("priceRupees=0");
        if (check.data.nameEn.trim().length === 0) flags.push("nameEn=empty");
        if ((check.data.descriptionEn?.length ?? 0) > 500) {
          flags.push(`descriptionEn=long(len=${check.data.descriptionEn!.length})`);
        }
        console.log(
          `[item ${i}] ACCEPTED${flags.length > 0 ? ` (suspicious: ${flags.join(", ")})` : ""}`
        );
      } else {
        console.log(`[item ${i}] REJECTED:`);
        for (const issue of check.error.issues) {
          const field = issue.path.map(String).join(".") || "(root)";
          const shape = describeValueShape(getAtPath(item, issue.path));
          console.log(`  - field=${field} rule=${issue.code} valueShape=${shape}`);
        }
      }
    }

    const publishRes = await fetch(`${baseUrl}${API_PATHS.ADMIN_MENU_IMPORTS}/${job.id}/publish`, {
      method: "POST",
      headers: {
        Cookie: cookieHeader,
        "Content-Type": "application/json",
        "X-Requested-With": "fetch",
      },
      body: JSON.stringify({ acceptPartialImport: false, items: mappedItems }),
    });
    console.log(`Publish endpoint HTTP status: ${publishRes.status}`);
    if (!publishRes.ok) {
      const errBody = (await publishRes.json().catch(() => null)) as {
        error?: { code?: string; fields?: string[] };
      } | null;
      console.log(
        `Publish error code=${errBody?.error?.code ?? "unknown"} fields=${JSON.stringify(errBody?.error?.fields ?? [])}`
      );
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pool.end();
  }
}

main().catch((err) => {
  console.error("real-sarvam-import-check failed:", err instanceof Error ? err.message : "unknown");
  process.exit(1);
});
