import "dotenv/config";
import { Client } from "pg";
import { loadApiConfig } from "../config/env.js";
import { resolvePgSslOption } from "./pool.js";

const RESTAURANT_ID = "11111111-1111-4111-8111-111111111111";
const OUTLET_ID = "22222222-2222-4222-8222-222222222222";
const ADMIN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WAITER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const KITCHEN_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const CAT_STARTERS = "33333333-3333-4333-8333-333333333331";
const CAT_MAINS = "33333333-3333-4333-8333-333333333332";

async function seedPrototype(): Promise<void> {
  const config = loadApiConfig();
  if (!config.supabaseDirectUrl) {
    throw new Error("SUPABASE_DIRECT_URL is required to run db:seed.");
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
    await client.query("BEGIN");
    await client.query(`SELECT set_config('app.current_restaurant_id', $1, true)`, [RESTAURANT_ID]);

    await client.query(
      `INSERT INTO restaurants (id, slug, name, is_active)
       VALUES ($1, 'bistro-demo', 'Bistro Demo (Prototype)', true)
       ON CONFLICT (id) DO NOTHING`,
      [RESTAURANT_ID]
    );

    await client.query(
      `INSERT INTO outlets (id, restaurant_id, name, gst_rate_bps, is_active)
       VALUES ($1, $2, 'Main Dining', 500, true)
       ON CONFLICT (id) DO NOTHING`,
      [OUTLET_ID, RESTAURANT_ID]
    );

    const staff = [
      { id: ADMIN_ID, email: "admin@bistro.test", name: "Demo Owner", role: "admin" },
      { id: WAITER_ID, email: "waiter@bistro.test", name: "Demo Waiter", role: "waiter" },
      { id: KITCHEN_ID, email: "kitchen@bistro.test", name: "Demo Chef", role: "kitchen" },
    ];
    for (const s of staff) {
      await client.query(
        `INSERT INTO staff_memberships (id, restaurant_id, email, display_name, role, is_active)
         VALUES ($1, $2, $3, $4, $5, true)
         ON CONFLICT (id) DO NOTHING`,
        [s.id, RESTAURANT_ID, s.email, s.name, s.role]
      );
    }

    for (let i = 1; i <= 6; i += 1) {
      const tableId = `44444444-4444-4444-8444-44444444444${i}`;
      await client.query(
        `INSERT INTO tables (id, restaurant_id, outlet_id, table_number, qr_token, status, assigned_waiter_id, is_active)
         VALUES ($1, $2, $3, $4, $5, 'Empty', $6, true)
         ON CONFLICT (id) DO NOTHING`,
        [tableId, RESTAURANT_ID, OUTLET_ID, `T${i}`, `qr-t${i}`, WAITER_ID]
      );
    }

    await client.query(
      `INSERT INTO menu_categories (id, restaurant_id, name_en, name_hi, name_bn, sort_order, is_active)
       VALUES
         ($1, $3, 'Starters', 'स्टार्टर्स', 'স্টার্টার্স', 1, true),
         ($2, $3, 'Mains', 'मुख्य व्यंजन', 'মেইনস', 2, true)
       ON CONFLICT (id) DO NOTHING`,
      [CAT_STARTERS, CAT_MAINS, RESTAURANT_ID]
    );

    const items = [
      {
        id: "55555555-5555-4555-8555-555555555551",
        cat: CAT_STARTERS,
        en: "Paneer Tikka",
        hi: "पनीर टिक्का",
        bn: "পনির টিক্কা",
        price: 25000,
        prep: 15,
        diet: "veg",
        allergens: ["dairy"],
        aliases: ["paneer", "tikka"],
      },
      {
        id: "55555555-5555-4555-8555-555555555552",
        cat: CAT_STARTERS,
        en: "Jain Veg Cutlet",
        hi: "जैन वेज कटलेट",
        bn: "জৈন ভেজ কাটলেট",
        price: 18000,
        prep: 12,
        diet: "jain",
        allergens: [],
        aliases: ["cutlet", "jain"],
      },
      {
        id: "55555555-5555-4555-8555-555555555553",
        cat: CAT_MAINS,
        en: "Butter Chicken",
        hi: "बटर चिकन",
        bn: "বাটার চিকেন",
        price: 34000,
        prep: 20,
        diet: "non_veg",
        allergens: ["dairy", "cashew"],
        aliases: ["chicken", "curry"],
      },
      {
        id: "55555555-5555-4555-8555-555555555554",
        cat: CAT_MAINS,
        en: "Dal Tadka",
        hi: "दाल तड़का",
        bn: "ডাল তড়কা",
        price: 22000,
        prep: 10,
        diet: "veg",
        allergens: [],
        aliases: ["dal", "lentil"],
      },
    ];

    for (const item of items) {
      await client.query(
        `INSERT INTO menu_items (
           id, restaurant_id, category_id, name_en, name_hi, name_bn,
           price_paise, prep_minutes, dietary_tag, allergen_tags, allergen_verified,
           search_aliases, is_available, is_active
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, true, $11, true, true)
         ON CONFLICT (id) DO NOTHING`,
        [
          item.id,
          RESTAURANT_ID,
          item.cat,
          item.en,
          item.hi,
          item.bn,
          item.price,
          item.prep,
          item.diet,
          item.allergens,
          item.aliases,
        ]
      );
    }

    await client.query("COMMIT");
    console.log("[seed] Prototype dummy data ensured for bistro-demo.");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    await client.end();
  }
}

seedPrototype().catch((err) => {
  console.error("[seed] failed:", err);
  process.exit(1);
});
