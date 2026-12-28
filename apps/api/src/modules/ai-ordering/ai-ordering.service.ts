import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type {
  AiChatHistoryTurn,
  AiChatQuickReply,
  AiChatRequest,
  AiChatResponse,
  AiMetricOutcome,
  CartProposalDto,
  CartProposalOperation,
  SupportedLanguage,
} from "@restaurant/shared";
import { withTenantTransaction } from "../../db/tenant-context.js";
import { CartsService } from "../carts/carts.service.js";
import { MenuService } from "../menu/menu.service.js";
import type { ServiceRequestsService } from "../service-requests/service-requests.service.js";
import type { AiModelOutput, AiOrderingModelAdapter } from "./ai-adapter.js";
import type {
  AiMetricIntent,
  AiMetricReasonCode,
  AiMetricsService,
} from "./ai-metrics.service.js";
import { containsAllergyMention } from "./allergy-detector.js";
import { extractQueriedMainIngredients } from "../menu/menu-search.js";
import { verifyProposalAgainstMessage } from "./proposal-verifier.js";
import { isShowMore, resolveShowMoreContext } from "./small-talk.js";
import {
  buildProposeCartReply,
  MAX_CHAT_HISTORY_TURNS,
  MAX_HISTORY_TURN_CHARS,
} from "./sarvam-adapter.js";

const DEFAULT_MODEL_TIMEOUT_MS = 2500;
const MAX_RETRIEVED_ITEMS = 25;
const MENU_PAGE_SIZE = 6;
const DEFAULT_SESSION_RPM = 10;
const DEFAULT_SESSION_MAX_MESSAGES = 60;
const DEFAULT_RESTAURANT_DAILY_CAP = 500;
const MINUTE_WINDOW_MS = 60_000;

const SUPPORTED_LANGUAGES = new Set<SupportedLanguage>(["en", "hi", "bn", "hinglish"]);

export interface AiOperationalMetadata {
  restaurantId: string;
  language: SupportedLanguage;
  intent: string;
  latencyMs: number;
  candidateCount: number;
  fallbackUsed: boolean;
}

export interface AiOrderingServiceOptions {
  pool?: Pick<Pool, "connect" | "query">;
  serviceRequests?: Pick<ServiceRequestsService, "createRequest">;
  metricsService?: AiMetricsService;
  modelTimeoutMs?: number;
  sessionRpm?: number;
  sessionMaxMessages?: number;
  restaurantDailyCap?: number;
  onTableAllergyHoldChanged?: (event: {
    restaurantId: string;
    tableSessionId: string;
    tableId: string;
    allergyHold: boolean;
  }) => void | Promise<void>;
}

export class AiOrderingServiceError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
    this.name = "AiOrderingServiceError";
  }
}

class SlidingWindowRateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly windowMs: number,
    private readonly maxHits: number
  ) {}

  consume(key: string): boolean {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= this.maxHits) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);
    return true;
  }
}

function resolveSafeTimezone(raw: string | null | undefined): string {
  const candidate = (raw ?? "").trim();
  if (!candidate) return "Asia/Kolkata";
  try {
    Intl.DateTimeFormat(undefined, { timeZone: candidate });
    return candidate;
  } catch {
    return "Asia/Kolkata";
  }
}

function localizedAllergyHoldReply(
  language: SupportedLanguage,
  hasAcceptedOrder: boolean
): string {
  if (hasAcceptedOrder) {
    switch (language) {
      case "hi":
        return "आपकी टेबल पर एलर्जी होल्ड लगा दिया गया है और स्वीकार किए गए ऑर्डर के लिए वेटर को तुरंत सतर्क किया गया है।";
      case "bn":
        return "আপনার টেবিলে অ্যালার্জি হোল্ড রাখা হয়েছে এবং গৃহীত অর্ডারের জন্য ওয়েটারকে সতর্ক করা হয়েছে।";
      case "hinglish":
        return "Aapki table par allergy hold laga diya gaya hai aur accepted order ke liye waiter ko alert bhej diya gaya hai.";
      default:
        return "We have placed an allergy hold on your table and alerted your waiter regarding your already-accepted order.";
    }
  }

  switch (language) {
    case "hi":
      return "आपकी टेबल पर एलर्जी जांच होल्ड लगाया गया है। कृपया प्रतीक्षा करें—वेटर रसोई से जांच के बाद ऑर्डर कन्फर्म करेगा।";
    case "bn":
      return "আপনার টেবিলে অ্যালার্জি যাচাইয়ের জন্য হোল্ড রাখা হয়েছে। অনুগ্রহ করে অপেক্ষা করুন—ওয়েটার রান্নাঘরের সাথে যাচাই করবে।";
    case "hinglish":
      return "Aapki table par allergy check hold lagaya gaya hai. Waiter kitchen se verify karne ke baad hi order confirm karega.";
    default:
      return "We have placed an allergy check hold on your table and notified your waiter to verify with the kitchen before ordering.";
  }
}

function localizedHoldSaveFailedReply(language: SupportedLanguage): string {
  switch (language) {
    case "hi":
      return "एलर्जी सुरक्षा के लिए कृपया मेन्यू के बजाय अभी अपने वेटर को बुलाएँ।";
    case "bn":
      return "অ্যালার্জি নিরাপত্তার জন্য অনুগ্রহ করে এখনই আপনার ওয়েটারকে ডাকুন।";
    case "hinglish":
      return "Allergy safety ke liye please abhi apne waiter ko bula lein.";
    default:
      return "For your allergy safety, please call your waiter directly before placing an order.";
  }
}

function localizedLimitOrDisabledReply(
  language: SupportedLanguage,
  kind: "disabled" | "in_flight" | "rate_limit"
): string {
  if (kind === "in_flight") {
    switch (language) {
      case "hi":
        return "कृपया पिछले संदेश का उत्तर आने तक प्रतीक्षा करें, या मेन्यू / वेटर का उपयोग करें।";
      case "bn":
        return "অনুগ্রহ করে আগের বার্তার উত্তরের জন্য অপেক্ষা করুন, অথবা মেনু ও ওয়েটার ব্যবহার করুন।";
      case "hinglish":
        return "Please pichle message ka reply aane tak wait karein, ya Tap Menu aur Call Waiter use karein.";
      default:
        return "Please wait for your previous message to finish, or use the Tap Menu and Call Waiter.";
    }
  }
  if (kind === "disabled") {
    switch (language) {
      case "hi":
        return "इस समय AI चैट बंद है। कृपया टैप-मेन्यू का उपयोग करें या वेटर को बुलाएँ।";
      case "bn":
        return "এই মুহূর্তে AI চ্যাট বন্ধ আছে। অনুগ্রহ করে ট্যাপ-মেনু ব্যবহার করুন বা ওয়েটারকে ডাকুন।";
      case "hinglish":
        return "Abhi AI chat off hai. Please Tap-to-Order Menu use karein ya Call Waiter dabayein.";
      default:
        return "AI chat is currently disabled. Please use the Tap-to-Order Menu or Call Waiter.";
    }
  }
  switch (language) {
    case "hi":
      return "चैट सीमा पूरी हो गई है। कृपया टैप-मेन्यू से ऑर्डर करें या वेटर को बुलाएँ।";
    case "bn":
      return "চ্যাটের সীমা পূর্ণ হয়েছে। অনুগ্রহ করে ট্যাপ-মেনু ব্যবহার করুন বা ওয়েটারকে ডাকুন।";
    case "hinglish":
      return "Chat limit poori ho gayi hai. Please Tap-to-Order Menu use karein ya Call Waiter dabayein.";
    default:
      return "Chat limit reached. Please use the Tap-to-Order Menu or Call Waiter.";
  }
}

function sanitizeInputHistory(history: AiChatHistoryTurn[] | undefined): AiChatHistoryTurn[] {
  if (!Array.isArray(history) || history.length === 0) return [];
  const out: AiChatHistoryTurn[] = [];
  for (const turn of history.slice(-MAX_CHAT_HISTORY_TURNS)) {
    if (!turn || (turn.role !== "user" && turn.role !== "assistant")) continue;
    const content = typeof turn.content === "string" ? turn.content.trim() : "";
    if (!content) continue;
    out.push({ role: turn.role, content: content.slice(0, MAX_HISTORY_TURN_CHARS) });
  }
  return out;
}

export class AiOrderingService {
  private readonly modelTimeoutMs: number;
  private readonly sessionMaxMessages: number;
  private readonly restaurantDailyCap: number;
  private readonly rpmLimiter: SlidingWindowRateLimiter;
  private readonly inFlightSessions = new Set<string>();

  constructor(
    private readonly menuService: MenuService,
    private readonly cartsService: CartsService,
    private readonly adapter: AiOrderingModelAdapter,
    private readonly onMetadata?: (meta: AiOperationalMetadata) => void,
    private readonly options: AiOrderingServiceOptions = {}
  ) {
    this.modelTimeoutMs = options.modelTimeoutMs ?? DEFAULT_MODEL_TIMEOUT_MS;
    this.sessionMaxMessages = options.sessionMaxMessages ?? DEFAULT_SESSION_MAX_MESSAGES;
    this.restaurantDailyCap = options.restaurantDailyCap ?? DEFAULT_RESTAURANT_DAILY_CAP;
    this.rpmLimiter = new SlidingWindowRateLimiter(
      MINUTE_WINDOW_MS,
      options.sessionRpm ?? DEFAULT_SESSION_RPM
    );
  }

  private async activateSessionAllergyHold(
    restaurantId: string,
    tableSessionId: string
  ): Promise<{ hasAcceptedOrder: boolean }> {
    if (!this.options.pool) {
      return { hasAcceptedOrder: false };
    }

    let shouldNotifyWaiter = false;
    let hasAcceptedOrder = false;
    let tableId = "";

    await withTenantTransaction(this.options.pool, restaurantId, async (client) => {
      const sessRes = await client.query<{ id: string; table_id: string }>(
        `SELECT id, table_id FROM table_sessions WHERE id = $1 FOR UPDATE`,
        [tableSessionId]
      );
      if (!sessRes.rows[0]) {
        throw new AiOrderingServiceError("SESSION_NOT_FOUND", "Table session not found.", 404);
      }
      tableId = sessRes.rows[0].table_id;

      await client.query(
        `UPDATE table_sessions
         SET allergy_hold = true,
             allergy_hold_set_at = now(),
             allergy_hold_cleared_at = NULL,
             allergy_hold_cleared_by = NULL
         WHERE id = $1`,
        [tableSessionId]
      );

      const acceptedRes = await client.query<{ id: string }>(
        `SELECT id FROM orders
         WHERE table_session_id = $1
           AND status IN ('Accepted', 'Preparing', 'Ready')
         LIMIT 1`,
        [tableSessionId]
      );
      hasAcceptedOrder = acceptedRes.rows.length > 0;

      if (hasAcceptedOrder) {
        await client.query(
          `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id, reason)
           VALUES ($1, 'guest_session', $2, 'table_session.allergy_hold_accepted_order_alert', 'table_session', $2, 'Allergy mentioned while an accepted order is active')`,
          [restaurantId, tableSessionId]
        );
        shouldNotifyWaiter = true;
      } else {
        const openReqRes = await client.query<{ id: string }>(
          `SELECT id FROM service_requests
           WHERE table_session_id = $1
             AND request_type = 'call_waiter'
             AND status IN ('open', 'escalated')
           LIMIT 1`,
          [tableSessionId]
        );
        shouldNotifyWaiter = openReqRes.rows.length === 0;
      }
    });

    if (shouldNotifyWaiter && this.options.serviceRequests) {
      await this.options.serviceRequests.createRequest(
        restaurantId,
        tableSessionId,
        "call_waiter"
      );
    }

    if (this.options.onTableAllergyHoldChanged && tableId) {
      await this.options.onTableAllergyHoldChanged({
        restaurantId,
        tableSessionId,
        tableId,
        allergyHold: true,
      });
    }

    return { hasAcceptedOrder };
  }

  /**
   * Atomically checks restaurant off-switch and increments DB counters (per-visit + daily)
   * in a single transaction, counting only requests that will call the model.
   */
  private async checkOffSwitchAndConsumeQuota(
    restaurantId: string,
    tableSessionId: string
  ): Promise<"ok" | "disabled" | "rate_limit" | "visit_cap" | "daily_cap"> {
    if (!this.options.pool) {
      return "ok";
    }

    return withTenantTransaction(this.options.pool, restaurantId, async (client) => {
      const restRes = await client.query<{ ai_chat_enabled?: boolean; timezone?: string }>(
        `SELECT ai_chat_enabled, timezone FROM restaurants WHERE id = $1`,
        [restaurantId]
      );
      const restRow = restRes.rows[0];
      if (restRow && restRow.ai_chat_enabled === false) {
        return "disabled";
      }

      const tz = resolveSafeTimezone(restRow?.timezone);

      const sessUpdate = await client.query<{ ai_message_count: number }>(
        `UPDATE table_sessions
         SET ai_message_count = ai_message_count + 1
         WHERE id = $1 AND ai_message_count < $2
         RETURNING ai_message_count`,
        [tableSessionId, this.sessionMaxMessages]
      );
      if (sessUpdate.rowCount === 0) {
        return "visit_cap";
      }

      const dailyUpdate = await client.query<{ message_count: number }>(
        `INSERT INTO restaurant_ai_daily_usage (restaurant_id, usage_date, message_count)
         VALUES ($1, (now() AT TIME ZONE $2)::date, 1)
         ON CONFLICT (restaurant_id, usage_date)
         DO UPDATE SET message_count = restaurant_ai_daily_usage.message_count + 1
         WHERE restaurant_ai_daily_usage.message_count < $3
         RETURNING message_count`,
        [restaurantId, tz, this.restaurantDailyCap]
      );
      if (dailyUpdate.rowCount === 0) {
        // Throw sentinel to roll back the session increment in the same transaction
        throw new AiOrderingServiceError("DAILY_CAP_REACHED", "Daily AI cap reached.", 429);
      }

      return "ok";
    }).catch((err) => {
      if (err instanceof AiOrderingServiceError && err.code === "DAILY_CAP_REACHED") {
        return "daily_cap";
      }
      throw err;
    });
  }

  private recordMetricNonBlocking(params: {
    requestId: string;
    restaurantId: string;
    language: SupportedLanguage;
    intent: AiMetricIntent;
    outcome: AiMetricOutcome;
    reasonCode?: AiMetricReasonCode | null;
    latencyMs: number;
    modelOutput?: AiModelOutput | null;
  }): void {
    const ms = this.options.metricsService;
    if (!ms) return;
    const t = params.modelOutput?._telemetry;
    void ms
      .recordRequest({
        requestId: params.requestId,
        restaurantId: params.restaurantId,
        language: params.language,
        intent: params.intent,
        outcome: params.outcome,
        reasonCode: params.reasonCode ?? null,
        latencyMs: params.latencyMs,
        promptTokens: t?.promptTokens ?? 0,
        cachedPromptTokens: t?.cachedPromptTokens ?? 0,
        completionTokens: t?.completionTokens ?? 0,
        modelName: t?.modelName ?? this.adapter.providerName,
        promptVersion: t?.promptVersion ?? null,
      })
      .then(() => {
        if (
          params.outcome === "error" ||
          params.outcome === "timeout" ||
          params.outcome === "rate_limit"
        ) {
          void ms.getAdminMetrics(params.restaurantId).catch(() => {});
        }
      })
      .catch(() => {});
  }

  async handleChat(
    restaurantId: string,
    tableSessionId: string,
    input: AiChatRequest
  ): Promise<AiChatResponse> {
    const startedAt = Date.now();
    const requestId = randomUUID();
    const message = (input.message ?? "").trim();
    if (!message || message.length > 400) {
      throw new AiOrderingServiceError(
        "INVALID_MESSAGE",
        "Message must be between 1 and 400 characters.",
        400
      );
    }

    const language: SupportedLanguage = SUPPORTED_LANGUAGES.has(input.language)
      ? input.language
      : "en";
    const sanitizedHistory = sanitizeInputHistory(input.history);

    // 1. Deterministic allergy keyword check on ORIGINAL text FIRST, before off-switch or limits.
    if (containsAllergyMention(message)) {
      let holdInfo: { hasAcceptedOrder: boolean };
      try {
        holdInfo = await this.activateSessionAllergyHold(restaurantId, tableSessionId);
      } catch {
        const latencyMs = Date.now() - startedAt;
        this.emitMetadata({
          restaurantId,
          language,
          intent: "allergy_question",
          latencyMs,
          candidateCount: 0,
          fallbackUsed: true,
        });
        this.recordMetricNonBlocking({
          requestId,
          restaurantId,
          language,
          intent: "other",
          outcome: "ok",
          reasonCode: null,
          latencyMs,
        });
        return {
          intent: "allergy_question",
          language,
          reply: localizedHoldSaveFailedReply(language),
          proposal: null,
          allergyNotice:
            "Allergy checks are verified by your waiter and kitchen; please call your waiter.",
          fallbackToTapMenu: true,
        };
      }

      const latencyMs = Date.now() - startedAt;
      this.emitMetadata({
        restaurantId,
        language,
        intent: "allergy_question",
        latencyMs,
        candidateCount: 0,
        fallbackUsed: false,
      });
      this.recordMetricNonBlocking({
        requestId,
        restaurantId,
        language,
        intent: "other",
        outcome: "ok",
        reasonCode: null,
        latencyMs,
      });

      return {
        intent: "allergy_question",
        language,
        reply: localizedAllergyHoldReply(language, holdInfo.hasAcceptedOrder),
        proposal: null,
        allergyNotice:
          "Allergy checks are verified by your waiter and kitchen; AI cannot certify a dish as safe.",
        fallbackToTapMenu: false,
      };
    }

    // 2. Enforce 1 in-flight request per tableSessionId
    if (this.inFlightSessions.has(tableSessionId)) {
      const latencyMs = Date.now() - startedAt;
      this.emitMetadata({
        restaurantId,
        language,
        intent: "uncertain",
        latencyMs,
        candidateCount: 0,
        fallbackUsed: true,
      });
      this.recordMetricNonBlocking({
        requestId,
        restaurantId,
        language,
        intent: "uncertain",
        outcome: "rate_limit",
        reasonCode: "in_flight",
        latencyMs,
      });
      return {
        intent: "uncertain",
        language,
        reply: localizedLimitOrDisabledReply(language, "in_flight"),
        proposal: null,
        allergyNotice: null,
        fallbackToTapMenu: true,
      };
    }

    this.inFlightSessions.add(tableSessionId);
    try {
      // 3. Per-minute in-memory rate limit
      if (!this.rpmLimiter.consume(tableSessionId)) {
        const latencyMs = Date.now() - startedAt;
        this.emitMetadata({
          restaurantId,
          language,
          intent: "uncertain",
          latencyMs,
          candidateCount: 0,
          fallbackUsed: true,
        });
        this.recordMetricNonBlocking({
          requestId,
          restaurantId,
          language,
          intent: "uncertain",
          outcome: "rate_limit",
          reasonCode: "rate_limit",
          latencyMs,
        });
        return {
          intent: "uncertain",
          language,
          reply: localizedLimitOrDisabledReply(language, "rate_limit"),
          proposal: null,
          allergyNotice: null,
          fallbackToTapMenu: true,
        };
      }

      // 4. Off-switch + atomic DB per-visit and daily counters (only for requests calling the model)
      const gate = await this.checkOffSwitchAndConsumeQuota(restaurantId, tableSessionId);
      if (gate !== "ok") {
        const latencyMs = Date.now() - startedAt;
        this.emitMetadata({
          restaurantId,
          language,
          intent: "uncertain",
          latencyMs,
          candidateCount: 0,
          fallbackUsed: true,
        });
        this.recordMetricNonBlocking({
          requestId,
          restaurantId,
          language,
          intent: "uncertain",
          outcome: gate === "disabled" ? "fallback" : "rate_limit",
          reasonCode: gate,
          latencyMs,
        });
        return {
          intent: "uncertain",
          language,
          reply: localizedLimitOrDisabledReply(language, gate === "disabled" ? "disabled" : "rate_limit"),
          proposal: null,
          allergyNotice: null,
          fallbackToTapMenu: true,
        };
      }

      // 5. Retrieve only relevant current public menu items for this restaurant
      const showMore = isShowMore(message);
      const showMoreCtx = showMore ? resolveShowMoreContext(sanitizedHistory) : null;
      const searchQuery = showMore ? (showMoreCtx?.originalQuery ?? null) : message;

      const publicMenu = await this.menuService.getPublicMenu({ restaurantId });
      const searchRes =
        searchQuery !== null
          ? await this.menuService.searchPublicMenu({ restaurantId }, searchQuery)
          : {
              restaurantId,
              query: "",
              items: [],
              queriedIngredients: [],
              unavailableIngredientMatches: [],
            };
      const noSearchMatches = searchRes.items.length === 0;
      const retrieved =
        showMore && searchQuery === null
          ? []
          : (noSearchMatches ? publicMenu.items : searchRes.items).slice(
              0,
              MAX_RETRIEVED_ITEMS
            );
      const availableCategories = (publicMenu.categories ?? []).map((c) => c.nameEn);
      const categoryNamesById: Record<string, string[]> = {};
      for (const c of publicMenu.categories ?? []) {
        categoryNamesById[c.id] = [c.nameEn, c.nameHi ?? "", c.nameBn ?? ""].filter(
          Boolean
        );
      }
      const queriedIngredients =
        searchQuery !== null
          ? (searchRes.queriedIngredients ?? extractQueriedMainIngredients(searchQuery))
          : [];
      const unavailableIngredientMatches = searchRes.unavailableIngredientMatches ?? [];
      const allowedById = new Map(publicMenu.items.map((item) => [item.id, item]));

      let modelTimedOut = false;
      let modelFailed = false;
      let modelOutput: AiModelOutput | null = null;
      try {
        modelOutput = await Promise.race([
          this.adapter.generateResponse({
            language,
            userMessage: message,
            history: sanitizedHistory,
            retrievedMenuItems: retrieved,
            availableCategories,
            categoryNamesById,
            noSearchMatches,
            queriedIngredients,
            unavailableIngredientMatches,
            ...(showMore
              ? {
                  isShowMore: true,
                  showMoreQuery: showMoreCtx?.originalQuery ?? null,
                  showMorePagesShown: showMoreCtx?.pagesAlreadyShown ?? 0,
                }
              : {}),
          }),
          new Promise<never>((_resolve, reject) =>
            setTimeout(() => reject(new Error("AI_MODEL_TIMEOUT")), this.modelTimeoutMs)
          ),
        ]);
      } catch (err) {
        if (err instanceof Error && err.message === "AI_MODEL_TIMEOUT") {
          modelTimedOut = true;
        } else {
          modelFailed = true;
        }
      }

      if (modelOutput?.allergyMentioned) {
        let holdInfo: { hasAcceptedOrder: boolean };
        try {
          holdInfo = await this.activateSessionAllergyHold(restaurantId, tableSessionId);
        } catch {
          const latencyMs = Date.now() - startedAt;
          this.emitMetadata({
            restaurantId,
            language,
            intent: "allergy_question",
            latencyMs,
            candidateCount: 0,
            fallbackUsed: true,
          });
          this.recordMetricNonBlocking({
            requestId,
            restaurantId,
            language,
            intent: "other",
            outcome: "ok",
            reasonCode: null,
            latencyMs,
            modelOutput,
          });
          return {
            intent: "allergy_question",
            language,
            reply: localizedHoldSaveFailedReply(language),
            proposal: null,
            allergyNotice:
              "Allergy checks are verified by your waiter and kitchen; please call your waiter.",
            fallbackToTapMenu: true,
          };
        }

        const latencyMs = Date.now() - startedAt;
        this.emitMetadata({
          restaurantId,
          language,
          intent: "allergy_question",
          latencyMs,
          candidateCount: 0,
          fallbackUsed: false,
        });
        this.recordMetricNonBlocking({
          requestId,
          restaurantId,
          language,
          intent: "other",
          outcome: "ok",
          reasonCode: null,
          latencyMs,
          modelOutput,
        });

        return {
          intent: "allergy_question",
          language,
          reply: holdInfo.hasAcceptedOrder
            ? localizedAllergyHoldReply(language, true)
            : modelOutput.reply,
          proposal: null,
          allergyNotice:
            "Allergy checks are verified by your waiter and kitchen; AI cannot certify a dish as safe.",
          fallbackToTapMenu: false,
        };
      }

      if (modelTimedOut || modelFailed || !modelOutput) {
        const latencyMs = Date.now() - startedAt;
        this.emitMetadata({
          restaurantId,
          language,
          intent: "uncertain",
          latencyMs,
          candidateCount: 0,
          fallbackUsed: true,
        });
        this.recordMetricNonBlocking({
          requestId,
          restaurantId,
          language,
          intent: "uncertain",
          outcome: modelTimedOut ? "timeout" : "error",
          reasonCode: modelTimedOut ? "timeout" : "model_error",
          latencyMs,
        });
        return {
          intent: "uncertain",
          language,
          reply:
            "Menu assistant is temporarily unavailable. Please use the tap-to-order menu or ask your waiter.",
          proposal: null,
          allergyNotice: null,
          fallbackToTapMenu: true,
        };
      }

      let fallbackUsed = false;

      // Backend validates every candidate item ID against live restaurant items
      const validOps: CartProposalOperation[] = [];
      for (const candidate of modelOutput.candidates) {
        const liveItem = allowedById.get(candidate.menuItemId);
        if (!liveItem) continue;
        const qty = Math.trunc(candidate.quantity);
        if (!Number.isInteger(qty) || qty < 1 || qty > 20) continue;
        validOps.push({
          op: "add",
          menuItemId: liveItem.id,
          quantity: qty,
          notes: candidate.notes?.trim() || undefined,
        });
      }

      let proposal: CartProposalDto | null = null;
      let finalIntent = modelOutput.intent;
      let finalReply = modelOutput.reply;
      let verifierClarified = false;

      // If a queried ingredient exists only as sold-out/inactive, report it plainly
      if (
        noSearchMatches &&
        unavailableIngredientMatches.length > 0 &&
        validOps.length === 0
      ) {
        finalIntent = "menu_query";
        const soldOut = unavailableIngredientMatches
          .filter((u) => u.reason === "sold_out")
          .slice(0, 4)
          .map((u) => u.nameEn);
        finalReply =
          soldOut.length > 0
            ? `${soldOut.join(", ")} is sold out right now.`
            : `${unavailableIngredientMatches
                .slice(0, 4)
                .map((u) => u.nameEn)
                .join(", ")} is currently unavailable.`;
      }

      // Never return "not sure" fallback from an external model when retrieval found matching dishes
      if (
        this.adapter.providerName !== "dummy_benchmark" &&
        !noSearchMatches &&
        finalIntent === "uncertain" &&
        validOps.length === 0
      ) {
        finalIntent = "menu_query";
        const preview = searchRes.items
          .slice(0, 6)
          .map((i) => `${i.nameEn} (₹${Math.round(i.pricePaise / 100)})`)
          .join(", ");
        const remaining = searchRes.items.length - 6;
        const moreSuffix =
          remaining > 0 ? ` (and ${remaining} more — ask to narrow down)` : "";
        finalReply = `Here are the matching dishes: ${preview}${moreSuffix}. Which one would you like to add?`;
      }

      if (modelOutput.intent === "propose_cart" && validOps.length > 0) {
        const verification = verifyProposalAgainstMessage(
          message,
          language,
          validOps,
          publicMenu.items,
          sanitizedHistory
        );
        if (!verification.ok) {
          finalIntent = "menu_query";
          finalReply = verification.clarifyingReply!;
          proposal = null;
          verifierClarified = true;
        } else {
          proposal = await this.cartsService.createProposal(restaurantId, tableSessionId, {
            baseCartVersion: input.baseCartVersion,
            operations: validOps,
          });
          finalReply = buildProposeCartReply(
            validOps.map((op) => ({
              item: allowedById.get(op.menuItemId)!,
              quantity: op.quantity ?? 1,
            })),
            language
          );
        }
      } else if (modelOutput.candidates.length > 0 && validOps.length === 0) {
        fallbackUsed = true;
      }

      const resolvedIntent: AiMetricIntent = fallbackUsed
        ? "uncertain"
        : finalIntent === "allergy_question"
          ? "other"
          : finalIntent;

      const metricOutcome: AiMetricOutcome =
        modelOutput._telemetry?.outcomeHint ??
        (verifierClarified
          ? "clarify"
          : fallbackUsed || modelOutput.uncertain
            ? "fallback"
            : "ok");

      const metricReason: AiMetricReasonCode | null =
        modelOutput._telemetry?.reasonCode ??
        (verifierClarified ? "verifier_clarify" : null);

      const latencyMs = Date.now() - startedAt;
      this.emitMetadata({
        restaurantId,
        language,
        intent: fallbackUsed ? "uncertain" : finalIntent,
        latencyMs,
        candidateCount: proposal ? validOps.length : 0,
        fallbackUsed: fallbackUsed || modelOutput.uncertain,
      });
      this.recordMetricNonBlocking({
        requestId,
        restaurantId,
        language,
        intent: resolvedIntent,
        outcome: metricOutcome,
        reasonCode: metricReason,
        latencyMs,
        modelOutput,
      });

      const pageOffset =
        showMore && showMoreCtx?.originalQuery
          ? showMoreCtx.pagesAlreadyShown * MENU_PAGE_SIZE
          : 0;
      const quickReplyItems =
        showMore && !showMoreCtx?.originalQuery
          ? []
          : searchRes.items.slice(pageOffset, pageOffset + MENU_PAGE_SIZE);
      const quickReplies: AiChatQuickReply[] | undefined =
        !fallbackUsed && finalIntent === "menu_query" && quickReplyItems.length > 0
          ? quickReplyItems.map((item) => ({
              label: `${item.nameEn} (₹${Math.round(item.pricePaise / 100)})`,
              message: `Add 1 ${item.nameEn}`,
            }))
          : undefined;

      return {
        intent: fallbackUsed ? "uncertain" : finalIntent,
        language,
        reply: fallbackUsed
          ? "Some requested items are unavailable. Please check the tap-to-order menu."
          : finalReply,
        proposal,
        allergyNotice: null,
        fallbackToTapMenu: fallbackUsed || (finalIntent === "uncertain" && noSearchMatches),
        ...(quickReplies ? { quickReplies } : {}),
      };
    } finally {
      this.inFlightSessions.delete(tableSessionId);
    }
  }

  private emitMetadata(meta: AiOperationalMetadata): void {
    this.onMetadata?.(meta);
  }
}
