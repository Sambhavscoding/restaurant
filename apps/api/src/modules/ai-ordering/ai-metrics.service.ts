import type { Pool } from "pg";
import type {
  AdminAiMetricsResponse,
  AiDailyMetricDto,
  AiMetricAlertDto,
  AiMetricOutcome,
  SupportedLanguage,
} from "@restaurant/shared";
import { withTenantTransaction } from "../../db/tenant-context.js";

export type AiMetricIntent =
  | "menu_query"
  | "propose_cart"
  | "out_of_scope"
  | "uncertain"
  | "other";

export type AiMetricReasonCode =
  | "disabled"
  | "in_flight"
  | "rate_limit"
  | "daily_cap"
  | "visit_cap"
  | "invalid_output"
  | "length_truncated"
  | "reply_guardrail"
  | "verifier_clarify"
  | "model_error"
  | "timeout";

export interface RecordAiMetricInput {
  requestId: string;
  restaurantId: string;
  language: SupportedLanguage;
  intent: AiMetricIntent;
  outcome: AiMetricOutcome;
  reasonCode?: AiMetricReasonCode | null;
  latencyMs: number;
  promptTokens?: number;
  cachedPromptTokens?: number;
  completionTokens?: number;
  modelName?: string | null;
  promptVersion?: string | null;
}

export interface AiTokenPricing {
  inputPerMPaise: number;
  cachedPerMPaise: number;
  outputPerMPaise: number;
}

export function resolveSafeTimezone(raw: string | null | undefined): string {
  const candidate = (raw ?? "").trim();
  if (!candidate) return "Asia/Kolkata";
  try {
    Intl.DateTimeFormat(undefined, { timeZone: candidate });
    return candidate;
  } catch {
    return "Asia/Kolkata";
  }
}

export function computeEstimatedCostPaise(
  promptTokens: number,
  cachedPromptTokens: number,
  completionTokens: number,
  pricing: AiTokenPricing
): number {
  const uncachedInput = Math.max(0, promptTokens - cachedPromptTokens);
  const paise =
    (uncachedInput * pricing.inputPerMPaise +
      cachedPromptTokens * pricing.cachedPerMPaise +
      completionTokens * pricing.outputPerMPaise) /
    1_000_000;
  return Math.round(paise * 100) / 100;
}

export class AiMetricsService {
  private readonly activeAlerts = new Set<string>();

  constructor(
    private readonly pool: Pick<Pool, "connect" | "query">,
    private readonly dailyCap: number,
    private readonly pricing: AiTokenPricing,
    private readonly logger: Pick<Console, "warn"> = console
  ) {}

  async recordRequest(input: RecordAiMetricInput): Promise<void> {
    await withTenantTransaction(this.pool, input.restaurantId, async (client) => {
      await client.query(
        `INSERT INTO ai_chat_metrics (
           request_id, restaurant_id, language, intent, outcome, reason_code,
           latency_ms, prompt_tokens, cached_prompt_tokens, completion_tokens,
           model_name, prompt_version
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          input.requestId,
          input.restaurantId,
          input.language,
          input.intent,
          input.outcome,
          input.reasonCode ?? null,
          Math.max(0, Math.trunc(input.latencyMs)),
          Math.max(0, Math.trunc(input.promptTokens ?? 0)),
          Math.max(0, Math.trunc(input.cachedPromptTokens ?? 0)),
          Math.max(0, Math.trunc(input.completionTokens ?? 0)),
          input.modelName ?? null,
          input.promptVersion ?? null,
        ]
      );
    });
  }

  private syncAlertTransitions(restaurantId: string, alerts: AiMetricAlertDto[]): void {
    const activeForRest = new Set(alerts.map((a) => `${restaurantId}:${a.code}`));
    for (const alert of alerts) {
      const key = `${restaurantId}:${alert.code}`;
      if (!this.activeAlerts.has(key)) {
        this.activeAlerts.add(key);
        this.logger.warn(`[ai-alert] restaurantId=${restaurantId} code=${alert.code} ${alert.message}`);
      }
    }
    for (const existing of [...this.activeAlerts]) {
      if (existing.startsWith(`${restaurantId}:`) && !activeForRest.has(existing)) {
        this.activeAlerts.delete(existing);
      }
    }
  }

  async getAdminMetrics(restaurantId: string): Promise<AdminAiMetricsResponse> {
    const result = await withTenantTransaction(this.pool, restaurantId, async (client) => {
      const restRes = await client.query<{ timezone: string }>(
        `SELECT timezone FROM restaurants WHERE id = $1`,
        [restaurantId]
      );
      const timezone = resolveSafeTimezone(restRes.rows[0]?.timezone);

      const summaryRes = await client.query<{
        total_requests: number;
        errors: number;
        fallbacks: number;
        clarifications: number;
        p50_ms: number;
        p95_ms: number;
      }>(
        `SELECT
           COUNT(*)::int AS total_requests,
           COUNT(*) FILTER (WHERE outcome IN ('error', 'timeout'))::int AS errors,
           COUNT(*) FILTER (WHERE outcome IN ('fallback', 'guardrail_block'))::int AS fallbacks,
           COUNT(*) FILTER (WHERE outcome = 'clarify')::int AS clarifications,
           COALESCE(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY latency_ms), 0)::float8 AS p50_ms,
           COALESCE(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY latency_ms), 0)::float8 AS p95_ms
         FROM ai_chat_metrics
         WHERE created_at >= now() - interval '7 days'`
      );

      const dailyRes = await client.query<{
        day: string;
        requests: number;
        errors: number;
        timeouts: number;
        fallbacks: number;
        clarifications: number;
        guardrail_blocks: number;
        prompt_tokens: number;
        cached_prompt_tokens: number;
        completion_tokens: number;
      }>(
        `SELECT
           to_char((created_at AT TIME ZONE $1)::date, 'YYYY-MM-DD') AS day,
           COUNT(*)::int AS requests,
           COUNT(*) FILTER (WHERE outcome = 'error')::int AS errors,
           COUNT(*) FILTER (WHERE outcome = 'timeout')::int AS timeouts,
           COUNT(*) FILTER (WHERE outcome = 'fallback')::int AS fallbacks,
           COUNT(*) FILTER (WHERE outcome = 'clarify')::int AS clarifications,
           COUNT(*) FILTER (WHERE outcome = 'guardrail_block')::int AS guardrail_blocks,
           COALESCE(SUM(prompt_tokens), 0)::float8 AS prompt_tokens,
           COALESCE(SUM(cached_prompt_tokens), 0)::float8 AS cached_prompt_tokens,
           COALESCE(SUM(completion_tokens), 0)::float8 AS completion_tokens
         FROM ai_chat_metrics
         WHERE created_at >= now() - interval '7 days'
         GROUP BY (created_at AT TIME ZONE $1)::date
         ORDER BY day DESC`,
        [timezone]
      );

      const recent15Res = await client.query<{ total: number; bad: number }>(
        `SELECT
           COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE outcome IN ('error', 'timeout'))::int AS bad
         FROM ai_chat_metrics
         WHERE created_at >= now() - interval '15 minutes'`
      );

      const capRes = await client.query<{ message_count: number }>(
        `SELECT message_count
         FROM restaurant_ai_daily_usage
         WHERE restaurant_id = $1 AND usage_date = (now() AT TIME ZONE $2)::date`,
        [restaurantId, timezone]
      );

      const s = summaryRes.rows[0] ?? {
        total_requests: 0,
        errors: 0,
        fallbacks: 0,
        clarifications: 0,
        p50_ms: 0,
        p95_ms: 0,
      };
      const total = s.total_requests;

      const daily: AiDailyMetricDto[] = dailyRes.rows.map((d) => ({
        date: d.day,
        requests: d.requests,
        errors: d.errors,
        timeouts: d.timeouts,
        fallbacks: d.fallbacks,
        clarifications: d.clarifications,
        guardrailBlocks: d.guardrail_blocks,
        estimatedCostPaise: computeEstimatedCostPaise(
          d.prompt_tokens,
          d.cached_prompt_tokens,
          d.completion_tokens,
          this.pricing
        ),
      }));

      const estimatedCostPaise =
        Math.round(daily.reduce((sum, d) => sum + d.estimatedCostPaise, 0) * 100) / 100;

      const todayCapUsed = Number(capRes.rows[0]?.message_count ?? 0);
      const todayCapRatio = this.dailyCap > 0 ? todayCapUsed / this.dailyCap : 0;

      const alerts: AiMetricAlertDto[] = [];
      const r15 = recent15Res.rows[0] ?? { total: 0, bad: 0 };
      if (r15.total >= 20 && r15.bad / r15.total > 0.05) {
        alerts.push({
          code: "error_timeout_spike",
          message: `Errors + timeouts exceeded 5% (${r15.bad}/${r15.total}) in the last 15 minutes.`,
        });
      }
      if (todayCapRatio >= 0.8) {
        alerts.push({
          code: "daily_cap_warning",
          message: `Daily AI cap reached ${Math.round(todayCapRatio * 100)}% (${todayCapUsed}/${this.dailyCap}).`,
        });
      }

      return {
        windowDays: 7,
        timezone,
        totalRequests: total,
        errorRate: total > 0 ? s.errors / total : 0,
        fallbackRate: total > 0 ? s.fallbacks / total : 0,
        clarificationRate: total > 0 ? s.clarifications / total : 0,
        p50LatencyMs: Math.round(s.p50_ms),
        p95LatencyMs: Math.round(s.p95_ms),
        estimatedCostPaise,
        dailyCap: this.dailyCap,
        todayCapUsed,
        todayCapRatio,
        alerts,
        daily,
      };
    });

    this.syncAlertTransitions(restaurantId, result.alerts);
    return result;
  }

  async cleanupExpiredMetrics(): Promise<number> {
    const res = await this.pool.query<{ deleted: number }>(
      `SELECT app.cleanup_expired_ai_chat_metrics() AS deleted`
    );
    return Number(res.rows[0]?.deleted ?? 0);
  }
}
