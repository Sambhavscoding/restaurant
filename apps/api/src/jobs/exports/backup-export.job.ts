import crypto from "node:crypto";
import type { Pool } from "pg";
import { withTenantTransaction } from "../../db/tenant-context.js";

export interface EncryptedExportResult {
  restaurantId: string;
  cadence: "daily" | "weekly";
  exportedAt: string;
  ivHex: string;
  authTagHex: string;
  ciphertextBase64: string;
  excludedTables: string[];
  recordCounts: {
    orders: number;
    bills: number;
    auditEvents: number;
    loyaltyCards: number;
    marketingConsents: number;
  };
}

export class EncryptedExportJob {
  constructor(
    private readonly pool: Pick<Pool, "connect" | "query">,
    private readonly encryptionKeyHex: string,
    private readonly onAlert?: (message: string) => void | Promise<void>
  ) {
    if (!/^[0-9a-fA-F]{64}$/.test(encryptionKeyHex)) {
      throw new Error("Export encryption key must be a 64-char hex string (32 bytes AES-256).");
    }
  }

  async runExport(
    restaurantId: string,
    cadence: "daily" | "weekly" = "daily"
  ): Promise<EncryptedExportResult> {
    try {
      const payload = await withTenantTransaction(this.pool, restaurantId, async (client) => {
        // Explicitly exclude allergy_declarations and any allergy chat text
        const [ordersRes, billsRes, auditRes, loyaltyRes, consentRes] = await Promise.all([
          client.query(
            `SELECT id, table_session_id, status, allergy_hold, created_at, updated_at
             FROM orders ORDER BY created_at ASC`
          ),
          client.query(
            `SELECT id, table_session_id, subtotal_paise, tax_paise, total_paise, status, paid_method, paid_at
             FROM bills ORDER BY created_at ASC`
          ),
          client.query(
            `SELECT id, actor_type, actor_id, action, target_type, target_id, reason, created_at
             FROM audit_events ORDER BY created_at ASC`
          ),
          client.query(
            `SELECT id, primary_diner_id, stamp_count, created_at
             FROM loyalty_cards ORDER BY created_at ASC`
          ),
          client.query(
            `SELECT id, primary_diner_id, opted_in, notice_version, source, withdrawn_at, created_at
             FROM marketing_consents ORDER BY created_at ASC`
          ),
        ]);

        return {
          restaurantId,
          cadence,
          exportedAt: new Date().toISOString(),
          excludedTables: ["allergy_declarations", "ai_chat_allergy_messages"],
          orders: ordersRes.rows,
          bills: billsRes.rows,
          auditEvents: auditRes.rows,
          loyaltyCards: loyaltyRes.rows,
          marketingConsents: consentRes.rows,
        };
      });

      const key = Buffer.from(this.encryptionKeyHex, "hex");
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
      const plaintext = Buffer.from(JSON.stringify(payload), "utf8");
      const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      const authTag = cipher.getAuthTag();

      await withTenantTransaction(this.pool, restaurantId, async (client) => {
        await client.query(
          `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id, reason)
           VALUES ($1, 'system', NULL, 'export.succeeded', 'backup_export', NULL, $2)`,
          [restaurantId, `${cadence} encrypted export completed (allergy data excluded)`]
        );
      });

      return {
        restaurantId,
        cadence,
        exportedAt: payload.exportedAt,
        ivHex: iv.toString("hex"),
        authTagHex: authTag.toString("hex"),
        ciphertextBase64: encrypted.toString("base64"),
        excludedTables: payload.excludedTables,
        recordCounts: {
          orders: payload.orders.length,
          bills: payload.bills.length,
          auditEvents: payload.auditEvents.length,
          loyaltyCards: payload.loyaltyCards.length,
          marketingConsents: payload.marketingConsents.length,
        },
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Export failed";
      await withTenantTransaction(this.pool, restaurantId, async (client) => {
        await client.query(
          `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id, reason)
           VALUES ($1, 'system', NULL, 'export.failed', 'backup_export', NULL, $2)`,
          [restaurantId, msg.slice(0, 200)]
        );
      }).catch(() => {});

      if (this.onAlert) {
        await this.onAlert(`[backup-export] ${cadence} export failed for ${restaurantId}: ${msg}`);
      }
      throw err;
    }
  }
}
