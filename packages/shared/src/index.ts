/**
 * Shared contracts, constants, and request/response types
 * used across the Next.js frontend (@restaurant/web) and modular API (@restaurant/api).
 */

export const PROTOTYPE_MODES = {
  DATA_MODE: "dummy" as const,
  PAYMENT_MODE: "test_only" as const,
  DEPLOYMENT_TARGET: "prototype_vercel_render" as const,
};

export type AppEnvironment = "development" | "prototype" | "test";

export type SupportedLanguage = "en" | "hi" | "bn" | "hinglish";

export type StaffRole = "admin" | "waiter" | "kitchen";

export type TableStatus =
  | "Empty"
  | "Occupied"
  | "Bill requested"
  | "Needs cleaning";

export type OrderStatus =
  | "Sent"
  | "Allergy check pending"
  | "Accepted"
  | "Preparing"
  | "Ready"
  | "Served"
  | "Cancelled";

export const API_PATHS = {
  HEALTH: "/api/health",
  PROTOTYPE_STATUS: "/api/prototype/status",
  STAFF_AUTH_REQUEST_OTP: "/api/auth/staff/request-otp",
  STAFF_AUTH_VERIFY_OTP: "/api/auth/staff/verify-otp",
  STAFF_AUTH_LOGOUT: "/api/auth/staff/logout",
  STAFF_AUTH_ME: "/api/auth/staff/me",
  STAFF_MEMBERS: "/api/staff",
  ADMIN_OUTLET: "/api/admin/outlet",
  ADMIN_TABLES: "/api/admin/tables",
  ADMIN_MENU_CATEGORIES: "/api/admin/menu/categories",
  ADMIN_MENU_ITEMS: "/api/admin/menu/items",
  ADMIN_MENU_IMPORTS: "/api/admin/menu/imports",
  KITCHEN_MENU_ITEMS: "/api/kitchen/menu/items",
  MENU_ITEMS_AVAILABILITY: "/api/menu/items",
  MENU_PUBLIC: "/api/menu",
  MENU_SEARCH: "/api/menu/search",
  WAITER_TABLES: "/api/tables",
  GUEST_JOIN_INFO: "/api/guest/join-info",
  GUEST_JOIN: "/api/guest/join",
  GUEST_ME: "/api/guest/me",
  CART_CURRENT: "/api/cart",
  CART_ITEMS: "/api/cart/items",
  CART_PROPOSALS: "/api/cart/proposals",
  CART_APPLY_PROPOSAL: "/api/cart/apply-proposal",
  CART_SUBMIT: "/api/cart/submit",
  ORDERS_GUEST: "/api/orders",
  ORDERS_WAITER: "/api/waiter/orders",
  ORDERS_ADMIN: "/api/admin/orders",
  SERVICE_REQUESTS_GUEST: "/api/service-requests",
  SERVICE_REQUESTS_STAFF: "/api/staff/service-requests",
  WS_TICKETS: "/api/ws-tickets",
  KITCHEN_TICKETS: "/api/kitchen/tickets",
  BILLING_GUEST: "/api/billing",
  BILLING_REQUEST: "/api/billing/request",
  BILLING_WAITER: "/api/billing/waiter",
  BILLING_ADMIN: "/api/admin/billing",
  PAYMENTS_ONLINE: "/api/payments/online",
  PAYMENTS_CASH_INTENT: "/api/payments/cash-intent",
  PAYMENTS_CASH_COLLECTED: "/api/payments",
  PAYMENTS_RECONCILE: "/api/payments",
  PAYMENTS_WEBHOOK: "/api/payments/webhook",
  ADMIN_REPORTS_DAILY: "/api/admin/reports/daily",
  LOYALTY_OFFER_RESPONSE: "/api/loyalty/offer-response",
  LOYALTY_OTP_REQUEST: "/api/loyalty/otp/request",
  LOYALTY_OTP_VERIFY: "/api/loyalty/otp/verify",
  LOYALTY_CARD: "/api/loyalty/card",
  LOYALTY_REDEEM: "/api/loyalty/redeem",
  LOYALTY_MARKETING_CONSENT: "/api/loyalty/marketing-consent",
  LOYALTY_RATINGS: "/api/loyalty/ratings",
  ADMIN_REPORTS_PILOT: "/api/admin/reports/pilot",
  AI_CHAT: "/api/ai/chat",
  ADMIN_AUDIT_EVENTS: "/api/admin/audit-events",
  ADMIN_AI_METRICS: "/api/admin/ai/metrics",
  PRIVACY_NOTICE: "/api/privacy/notice",
  PRIVACY_CONSENT_WITHDRAW: "/api/privacy/consent/withdraw",
  ADMIN_RECOVERY: "/api/admin/recovery",
  ADMIN_RECOVERY_START: "/api/admin/recovery/start",
  ADMIN_RECOVERY_END: "/api/admin/recovery/end",
} as const;

export type DietaryTag = "veg" | "non_veg" | "jain";

export interface OutletDto {
  id: string;
  restaurantId: string;
  restaurantName?: string;
  name: string;
  activeTableCount: number;
  gstRateBps: number;
  gstNotice: string;
  aiChatEnabled: boolean;
  timezone: string;
  isActive: boolean;
  updatedAt: string;
}

export interface TableDto {
  id: string;
  restaurantId: string;
  outletId: string;
  tableNumber: string;
  qrToken: string;
  status: TableStatus;
  assignedWaiterId: string | null;
  assignedWaiterName: string | null;
  isActive: boolean;
  deactivatedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface UpdateOutletRequest {
  name: string;
  gstRateBps?: number;
  aiChatEnabled?: boolean;
  timezone?: string;
}

export interface CreateTableRequest {
  tableNumber: string;
  assignedWaiterId?: string | null;
}

export interface UpdateTableRequest {
  tableNumber?: string;
  assignedWaiterId?: string | null;
}

export interface MenuCategoryDto {
  id: string;
  restaurantId: string;
  nameEn: string;
  nameHi: string | null;
  nameBn: string | null;
  sortOrder: number;
  isActive: boolean;
  createdAt: string;
}

export interface MenuItemDto {
  id: string;
  restaurantId: string;
  categoryId: string;
  nameEn: string;
  nameHi: string | null;
  nameBn: string | null;
  descriptionEn: string | null;
  descriptionHi: string | null;
  descriptionBn: string | null;
  descriptionIsAi?: boolean;
  pricePaise: number;
  prepMinutes: number;
  dietaryTag: DietaryTag;
  allergenTags: string[];
  allergenVerified: boolean;
  allergenVerifiedBy: string | null;
  allergenVerifiedByName: string | null;
  allergenVerifiedAt: string | null;
  searchAliases: string[];
  isAvailable: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PublicMenuItemDto {
  id: string;
  restaurantId: string;
  categoryId: string;
  nameEn: string;
  nameHi: string | null;
  nameBn: string | null;
  descriptionEn: string | null;
  descriptionHi: string | null;
  descriptionBn: string | null;
  descriptionIsAi?: boolean;
  pricePaise: number;
  prepMinutes: number;
  dietaryTag: DietaryTag;
  verifiedAllergenTags: string[];
  allergenVerified: boolean;
  searchAliases: string[];
}

export interface PublicMenuResponse {
  restaurantId: string;
  categories: MenuCategoryDto[];
  items: PublicMenuItemDto[];
}

export interface UnavailableIngredientMatch {
  nameEn: string;
  nameHi: string | null;
  nameBn: string | null;
  reason: "sold_out" | "inactive";
}

export interface MenuSearchResponse {
  restaurantId: string;
  query: string;
  items: PublicMenuItemDto[];
  queriedIngredients?: string[];
  unavailableIngredientMatches?: UnavailableIngredientMatch[];
}

export interface CreateMenuCategoryRequest {
  nameEn: string;
  nameHi?: string | null;
  nameBn?: string | null;
  sortOrder?: number;
}

export interface UpdateMenuCategoryRequest {
  nameEn?: string;
  nameHi?: string | null;
  nameBn?: string | null;
  sortOrder?: number;
  isActive?: boolean;
}

export interface CreateMenuItemRequest {
  categoryId: string;
  nameEn: string;
  nameHi?: string | null;
  nameBn?: string | null;
  descriptionEn?: string | null;
  descriptionHi?: string | null;
  descriptionBn?: string | null;
  descriptionIsAi?: boolean;
  pricePaise: number;
  prepMinutes?: number;
  dietaryTag?: DietaryTag;
  allergenTags?: string[];
  searchAliases?: string[];
  isAvailable?: boolean;
}

export interface UpdateMenuItemRequest {
  categoryId?: string;
  nameEn?: string;
  nameHi?: string | null;
  nameBn?: string | null;
  descriptionEn?: string | null;
  descriptionHi?: string | null;
  descriptionBn?: string | null;
  descriptionIsAi?: boolean;
  pricePaise?: number;
  prepMinutes?: number;
  dietaryTag?: DietaryTag;
  allergenTags?: string[];
  searchAliases?: string[];
  isAvailable?: boolean;
  isActive?: boolean;
}

export interface VerifyAllergensRequest {
  allergenTags: string[];
  verified: boolean;
}

export interface ToggleAvailabilityRequest {
  isAvailable: boolean;
}

export type ItemUnavailableReason = "not_found" | "inactive" | "sold_out";

export interface FailedAvailabilityItem {
  itemId: string;
  reason: ItemUnavailableReason;
}

export interface TableSessionDto {
  id: string;
  restaurantId: string;
  tableId: string;
  joinCode: string;
  status: "active" | "closed";
  primaryDinerId: string | null;
  hasController: boolean;
  controlClaimExpiresAt: string | null;
  joinLockedAt: string | null;
  joinAlertAcknowledgedAt: string | null;
  joinAlertAcknowledgedBy: string | null;
  joinAlertAcknowledgedByName: string | null;
  allergyHold: boolean;
  allergyHoldSetAt: string | null;
  allergyHoldClearedAt: string | null;
  openedAt: string;
  closedAt: string | null;
}

export interface WaiterTableSummaryDto {
  table: TableDto;
  activeSession: TableSessionDto | null;
}

export interface GuestJoinInfoResponse {
  restaurantId: string;
  restaurantName: string;
  restaurantSlug: string;
  tableId: string;
  tableNumber: string;
  tableStatus: TableStatus;
  sessionActive: boolean;
  hasController: boolean;
  claimWindowOpen: boolean;
  controlClaimExpiresAt: string | null;
  isLocked: boolean;
  phoneNotice: string;
}

export interface GuestJoinRequest {
  qrToken: string;
  code: string;
  phone: string;
}

export interface GuestSessionDto {
  restaurantId: string;
  tableSessionId: string;
  tableId: string;
  tableNumber: string;
  primaryDinerId: string | null;
}

export interface GuestJoinResponse {
  guestSession: GuestSessionDto;
  primaryDinerChanged: boolean;
}

export interface ReplaceJoinCodeRequest {
  reason: string;
  disconnectAllGuests?: boolean;
}

export interface TransferControlRequest {
  reason?: string;
}

export interface MoveTableRequest {
  destinationTableId: string;
}

export interface ChangePrimaryDinerRequest {
  phone: string;
  reason?: string;
}

export interface TableCartItemDto {
  id: string;
  menuItemId: string;
  nameEn: string;
  nameHi: string | null;
  nameBn: string | null;
  unitPricePaise: number;
  quantity: number;
  notes: string;
  dietaryTag: DietaryTag;
  allergenVerified?: boolean;
  verifiedAllergenTags?: string[];
}

export interface TableCartDto {
  id: string | null;
  restaurantId: string;
  tableSessionId: string;
  version: number;
  status: "open" | "submitted";
  allergyHold: boolean;
  aiChatEnabled?: boolean;
  items: TableCartItemDto[];
  subtotalPaise: number;
  gstRateBps: number;
  gstNotice: string;
  estimatedTaxPaise: number;
  estimatedTotalPaise: number;
  updatedAt: string | null;
}

export interface AddCartItemRequest {
  menuItemId: string;
  quantity: number;
  notes?: string;
  expectedVersion: number;
}

export interface UpdateCartItemRequest {
  quantity: number;
  notes?: string;
  expectedVersion: number;
}

export interface RemoveCartItemRequest {
  expectedVersion: number;
}

export interface CartProposalOperation {
  op: "add" | "update" | "remove";
  menuItemId: string;
  cartItemId?: string;
  quantity?: number;
  notes?: string;
}

export interface CartProposalDto {
  id: string;
  tableSessionId: string;
  baseCartVersion: number;
  operations: CartProposalOperation[];
  summaryLines: string[];
  expiresAt: string;
  appliedAt: string | null;
}

export interface CreateCartProposalRequest {
  baseCartVersion: number;
  operations: CartProposalOperation[];
}

export interface ApplyCartProposalRequest {
  proposalId: string;
  expectedVersion: number;
}

export interface OrderItemDto {
  id: string;
  menuItemId: string;
  itemNameSnapshot: string;
  unitPricePaise: number;
  quantity: number;
  notes: string | null;
  gstRateBps: number;
}

export interface OrderDto {
  id: string;
  restaurantId: string;
  tableSessionId: string;
  cartId: string | null;
  cartVersion: number | null;
  status: OrderStatus;
  allergyHold: boolean;
  subtotalPaise: number;
  taxPaise: number;
  totalPaise: number;
  items: OrderItemDto[];
  expectedReadyAt?: string | null;
  createdAt: string;
}

export interface SubmitCartRequest {
  expectedVersion: number;
  idempotencyKey: string;
  allergyText?: string;
}

export interface WaiterOrderDto extends OrderDto {
  tableId: string;
  tableNumber: string;
  sessionAllergyHold: boolean;
  allergyDetails: string | null;
  allergyCheckedBy: string | null;
  allergyCheckedAt: string | null;
  cancelReason: string | null;
}

export interface AllergyCheckRequest {
  notes?: string;
}

export interface CancelOrderRequest {
  reason: string;
}

export interface AddOrderItemRequest {
  menuItemId: string;
  quantity: number;
  notes?: string;
}

export interface UpdateOrderItemRequest {
  quantity: number;
  notes?: string;
}

export type ServiceRequestType =
  | "call_waiter"
  | "water"
  | "tissues"
  | "cutlery"
  | "cleaning";

export interface ServiceRequestDto {
  id: string;
  restaurantId: string;
  tableSessionId: string;
  tableId: string;
  tableNumber: string;
  requestType: ServiceRequestType;
  status: "open" | "escalated" | "resolved";
  escalateAt: string;
  acknowledgedAt: string | null;
  acknowledgedBy: string | null;
  escalatedAt: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

export interface CreateServiceRequestInput {
  requestType: ServiceRequestType;
}

export interface StaffMemberDto {
  id: string;
  restaurantId: string;
  email: string;
  displayName: string;
  role: StaffRole;
  isActive: boolean;
  createdAt: string;
}

export interface StaffSessionDto {
  sessionId?: string;
  staffId: string;
  restaurantId: string;
  email: string;
  displayName: string;
  role: StaffRole;
  expiresAt: string;
}

export interface WsTicketResponse {
  ticket: string;
  expiresAt: string;
  actorType: "staff" | "guest";
}

export type RealtimeEventType =
  | "session.revoked"
  | "guests.disconnected"
  | "table.moved"
  | "code.replaced"
  | "table.join_locked"
  | "table.allergy_hold_changed"
  | "cart.updated"
  | "order.submitted"
  | "order.accepted"
  | "order.updated"
  | "order.cancelled"
  | "order.served"
  | "service_request.created"
  | "service_request.escalated"
  | "service_request.resolved"
  | "kitchen.ticket_started"
  | "kitchen.ticket_ready"
  | "kitchen.ticket_cancel_acknowledged"
  | "menu.availability_changed"
  | "bill.paid"
  | "bill.updated"
  | "recovery.changed";

export type PaymentMethod = "cash" | "upi" | "card";

export type PaymentAttemptStatus = "pending" | "succeeded" | "failed" | "expired";

export interface PaymentAttemptDto {
  id: string;
  restaurantId: string;
  billId: string;
  method: PaymentMethod;
  amountPaise: number;
  status: PaymentAttemptStatus;
  provider: string;
  providerPaymentId: string | null;
  expiresAt: string | null;
  failureReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BillDto {
  id: string;
  restaurantId: string;
  tableSessionId: string;
  tableId?: string;
  tableNumber?: string;
  subtotalPaise: number;
  taxPaise: number;
  totalPaise: number;
  gstRateBps: number;
  gstNotice: string;
  status: "open" | "paid";
  paidMethod: PaymentMethod | null;
  paidAt: string | null;
  billRequestedAt?: string | null;
  cashCollectedAt?: string | null;
  cashCollectedBy?: string | null;
  loyaltyOfferOutcome?: "offered" | "accepted" | "declined" | null;
  hasPendingOnlineAttempt: boolean;
  hasPendingCashAttempt?: boolean;
  attempts: PaymentAttemptDto[];
  createdAt: string;
  updatedAt: string;
}

export interface CreateOnlinePaymentRequest {
  billId?: string;
  method: "upi" | "card";
  amountPaise: number;
  idempotencyKey: string;
}

export interface VerifyCashPaymentRequest {
  idempotencyKey: string;
}

export const DEFAULT_RESTAURANT_TIMEZONE = "Asia/Kolkata";

export function normalizeTimezone(timezone?: string | null): string {
  const candidate = (timezone ?? "").trim();
  if (!candidate) return DEFAULT_RESTAURANT_TIMEZONE;
  try {
    Intl.DateTimeFormat("en-US", { timeZone: candidate });
    return candidate;
  } catch {
    return DEFAULT_RESTAURANT_TIMEZONE;
  }
}

export function getLocalDateInTimezone(
  timezone?: string | null,
  now: Date = new Date()
): string {
  const tz = normalizeTimezone(timezone);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const year = parts.find((p) => p.type === "year")?.value ?? "1970";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  const day = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}

function getTimezoneOffsetMs(utcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(new Date(utcMs));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const hour = get("hour") === 24 ? 0 : get("hour");
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), hour, get("minute"), get("second"));
  return asUtc - utcMs;
}

function localMidnightToUtc(year: number, month: number, day: number, timeZone: string): Date {
  const naiveUtcMs = Date.UTC(year, month - 1, day, 0, 0, 0, 0);
  const firstOffset = getTimezoneOffsetMs(naiveUtcMs, timeZone);
  const adjustedUtcMs = naiveUtcMs - firstOffset;
  const secondOffset = getTimezoneOffsetMs(adjustedUtcMs, timeZone);
  return new Date(naiveUtcMs - secondOffset);
}

export function getDayBoundsInTimezone(
  dateIso: string,
  timezone?: string | null
): { start: Date; end: Date; timezone: string } {
  const tz = normalizeTimezone(timezone);
  const [y, m, d] = dateIso.split("-").map(Number);
  const start = localMidnightToUtc(y, m, d, tz);
  const nextDate = new Date(Date.UTC(y, m - 1, d + 1));
  const end = localMidnightToUtc(
    nextDate.getUTCFullYear(),
    nextDate.getUTCMonth() + 1,
    nextDate.getUTCDate(),
    tz
  );
  return { start, end, timezone: tz };
}

export interface DailySalesReportDto {
  date: string;
  timezone?: string;
  paidBillCount: number;
  grossTotalPaise: number;
  byMethod: {
    cash: { count: number; totalPaise: number };
    upi: { count: number; totalPaise: number };
    card: { count: number; totalPaise: number };
  };
  pendingAttempts: { count: number; totalPaise: number };
  failedAttempts: { count: number; totalPaise: number };
  notice: "external refunds not included";
}

export type RewardTier = "5_stamp" | "10_stamp";

export type StampLedgerEntryType = "earn" | "enroll" | "redeem" | "opening_balance";

export interface StampLedgerEntryDto {
  id: string;
  billId: string | null;
  earnedDate: string;
  delta: number;
  entryType?: StampLedgerEntryType;
  createdAt: string;
}

export interface RewardRedemptionDto {
  id: string;
  billId: string;
  rewardTier: RewardTier;
  redeemedAt: string;
}

export interface MarketingConsentStatusDto {
  optedIn: boolean;
  noticeVersion: string | null;
  source: string | null;
  updatedAt: string | null;
  withdrawnAt: string | null;
}

export interface LoyaltyCardDto {
  id: string;
  restaurantId: string;
  restaurantName?: string;
  primaryDinerId: string;
  verifiedEmail: string;
  stampCount: number;
  configNotice: string;
  marketingConsent?: MarketingConsentStatusDto;
  ledger: StampLedgerEntryDto[];
  redemptions: RewardRedemptionDto[];
  createdAt: string;
}

export interface PilotReportDto {
  offersTotal: number;
  offersAccepted: number;
  offersDeclined: number;
  offerAcceptanceRate: number;
  enrolledDinersCount: number;
  enrolled60DayReturnCount: number;
  stampsIssuedCount: number;
  redemptionsCount: number;
  completedOrdersCount: number;
  ratingsCount: number;
  averageRating: number | null;
  observationNotice: "Observational measures only — no causal comparison between enrolled and non-enrolled diners";
}

export type AiChatIntent =
  | "menu_query"
  | "propose_cart"
  | "allergy_question"
  | "out_of_scope"
  | "uncertain";

export interface AiChatHistoryTurn {
  role: "user" | "assistant";
  content: string;
}

export interface AiChatRequest {
  message: string;
  language: SupportedLanguage;
  baseCartVersion: number;
  history?: AiChatHistoryTurn[];
}

export interface AiChatQuickReply {
  label: string;
  message: string;
}

export interface AiChatResponse {
  intent: AiChatIntent;
  language: SupportedLanguage;
  reply: string;
  proposal: CartProposalDto | null;
  allergyNotice: string | null;
  fallbackToTapMenu: boolean;
  quickReplies?: AiChatQuickReply[];
}

export type AiMetricOutcome =
  | "ok"
  | "clarify"
  | "fallback"
  | "guardrail_block"
  | "rate_limit"
  | "timeout"
  | "error";

export interface AiDailyMetricDto {
  date: string;
  requests: number;
  errors: number;
  timeouts: number;
  fallbacks: number;
  clarifications: number;
  guardrailBlocks: number;
  estimatedCostPaise: number;
}

export interface AiMetricAlertDto {
  code: "error_timeout_spike" | "daily_cap_warning";
  message: string;
}

export interface AdminAiMetricsResponse {
  windowDays: number;
  timezone: string;
  totalRequests: number;
  errorRate: number;
  fallbackRate: number;
  clarificationRate: number;
  p50LatencyMs: number;
  p95LatencyMs: number;
  estimatedCostPaise: number;
  dailyCap: number;
  todayCapUsed: number;
  todayCapRatio: number;
  alerts: AiMetricAlertDto[];
  daily: AiDailyMetricDto[];
}

export interface AuditEventDto {
  id: string;
  restaurantId: string;
  actorType: string;
  actorId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  reason: string | null;
  createdAt: string;
}

export interface PrivacyNoticeDto {
  billRetentionMonths: number;
  backupRetentionDays: number;
  auditRetentionDays: number;
  allergyDeletionNotice: string;
  prototypeDataNotice: string;
}

export type RecoveryOrderState =
  | "needs_check"
  | "not_started"
  | "preparing"
  | "ready"
  | "served"
  | "unclear";

export interface RecoveryOrderCheckDto {
  orderId: string;
  tableNumber: string;
  orderStatus: OrderStatus;
  recordedState: RecoveryOrderState;
  freshAllergyChecked: boolean;
  checkedAt: string | null;
}

export interface RecoveryTableCheckDto {
  tableId: string;
  tableNumber: string;
  tableStatus: TableStatus;
  paymentsReconciled: boolean;
  codesReconciled: boolean;
  checkedAt: string | null;
}

export interface RecoveryStatusDto {
  isActive: boolean;
  startedAt: string | null;
  startedBy: string | null;
  endedAt: string | null;
  endedBy: string | null;
  notes: string | null;
  orderChecks: RecoveryOrderCheckDto[];
  tableChecks: RecoveryTableCheckDto[];
}

export type KitchenTicketState = "queued" | "preparing" | "ready" | "cancelled";

export interface KitchenTicketDto {
  id: string;
  restaurantId: string;
  orderId: string;
  tableSessionId: string;
  tableId: string;
  tableNumber: string;
  state: KitchenTicketState;
  isUpdated: boolean;
  allergyHold: boolean;
  sessionAllergyHold: boolean;
  allergyDetails: string | null;
  expectedReadyAt: string | null;
  cancelAcknowledgedAt: string | null;
  createdAt: string;
  updatedAt: string;
  items: OrderItemDto[];
}

export interface RealtimeEventEnvelope<TPayload = Record<string, unknown>> {
  type: RealtimeEventType;
  restaurantId: string;
  version: number;
  occurredAt: string;
  tableSessionId?: string;
  tableId?: string;
  payload: TPayload;
}

export type WsClientMessage = {
  type: "auth";
  ticket: string;
};

export type WsServerMessage =
  | {
      type: "auth_ok";
      actorType: "staff" | "guest";
      role: StaffRole | "guest";
      restaurantId: string;
      tableSessionId?: string;
      tableId?: string;
    }
  | {
      type: "auth_error";
      code: string;
      message: string;
    }
  | {
      type: "event";
      event: RealtimeEventEnvelope;
    };

export interface RequestStaffOtpRequest {
  email: string;
  restaurantSlug?: string;
}

export interface VerifyStaffOtpRequest {
  email: string;
  code: string;
  restaurantSlug?: string;
}

export interface CreateStaffMemberRequest {
  email: string;
  displayName: string;
  role: StaffRole;
}

export type PaymentMode = "test_only" | "gateway" | "disabled";

export const WS_CLOSE_CODES = {
  HEARTBEAT_TIMEOUT: 4000,
  STAFF_UNAUTHORIZED: 4001,
  GUEST_CONTROL_REVOKED: 4003,
  BILL_PAID: 4004,
} as const;

export interface HealthResponse {
  status: "ok" | "error";
  service: "restaurant-api";
  timestamp: string;
  uptimeSeconds: number;
  databaseQueried: boolean;
  database?: "ok" | "error" | "not_configured";
  prototype: {
    dataMode: "dummy";
    paymentMode: PaymentMode;
    environment: AppEnvironment;
  };
}

export interface PrototypeStatusResponse {
  appName: string;
  version: string;
  environment: AppEnvironment;
  dataMode: "dummy";
  paymentMode: PaymentMode;
  notices: string[];
  gates: {
    paymentGateway: "open_owner_approval";
    aiProvider: "open_post_pitch";
    liveHosting: "open_post_pitch";
  };
  modules: string[];
}

export interface ApiErrorResponse {
  error: {
    code: string;
    message: string;
    requestId?: string;
  };
}

export type MenuImportJobStatus =
  | "queued"
  | "parsing"
  | "structuring"
  | "ready_for_review"
  | "published"
  | "failed";

export interface MenuImportFailedPage {
  pageNumber: number;
  reason: string;
}

export interface MenuImportBatchError {
  batchIndex: number;
  label: string;
  message: string;
}

export interface MenuImportDraftItem {
  draftId: string;
  categoryName: string;
  nameEn: string;
  nameHi: string | null;
  nameBn: string | null;
  priceRupees: number | null;
  prepMinutes: number | null;
  dietaryTag: DietaryTag | null;
  descriptionEn: string | null;
  descriptionHi: string | null;
  descriptionBn: string | null;
  descriptionIsAi: boolean;
  allergenTags: string[];
  searchAliases: string[];
  sourceLine: string;
  batchIndex: number;
}

export interface MenuImportPublishSummary {
  createdCount: number;
  updatedCount: number;
  unchangedCount: number;
  categoriesCreatedCount: number;
}

export interface MenuImportReviewDraftItem extends MenuImportDraftItem {
  priceInput?: string;
  prepInput?: string;
  dietaryConfirmed?: boolean;
  allowNonVegNameOverride?: boolean;
  targetItemId?: string;
}

export interface MenuImportJobDto {
  id: string;
  restaurantId: string;
  createdByStaffId: string | null;
  status: MenuImportJobStatus;
  sourceFilename: string;
  mimeType: string;
  fileSizeBytes: number;
  pageCount: number;
  pagesUsed: number;
  tokensUsed: number;
  parseStatus: "completed" | "partially_completed" | "failed" | "rejected" | null;
  failedPages: MenuImportFailedPage[];
  hasParsedMarkdown: boolean;
  parsedDishCount: number;
  missingSourceLines: string[];
  batchesTotal: number;
  batchesFailed: number;
  batchErrors: MenuImportBatchError[];
  extractedItems: MenuImportDraftItem[];
  reviewDraftItems?: MenuImportReviewDraftItem[] | null;
  reviewDraftUpdatedAt?: string | null;
  publishedSummary: MenuImportPublishSummary | null;
  errorMessage: string | null;
  heartbeatAt: string;
  startedAt: string | null;
  completedAt: string | null;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PublishMenuImportItemInput {
  draftId: string;
  categoryName: string;
  nameEn: string;
  nameHi?: string | null;
  nameBn?: string | null;
  priceRupees: number;
  prepMinutes?: number | null;
  dietaryTag: DietaryTag;
  descriptionEn?: string | null;
  descriptionHi?: string | null;
  descriptionBn?: string | null;
  descriptionIsAi?: boolean;
  allergenTags?: string[];
  searchAliases?: string[];
  dietaryConfirmed: boolean;
  allowNonVegNameOverride?: boolean;
  targetItemId?: string;
}

export interface PublishMenuImportRequest {
  items: PublishMenuImportItemInput[];
  acceptPartialImport?: boolean;
}

export interface PublishMenuImportResponse {
  job: MenuImportJobDto;
  summary: MenuImportPublishSummary;
}

const NON_VEG_NAME_WORDS_RE =
  /\b(chicken|mutton|lamb|goat|fish|prawn|prawns|shrimp|crab|lobster|egg|eggs|omelette|bhurji|keema|meat|beef|pork|bacon|ham|duck|turkey|katla|rohu|rui|hilsa|ilish|illish|bhetki|pomfret|pompfret|pabda|chingri|mangsho|murgi|mach|macher|tuna|salmon|sausage|salami|pepperoni)\b/i;

export function hasLikelyNonVegName(nameEn: string, categoryName?: string): boolean {
  if (NON_VEG_NAME_WORDS_RE.test(nameEn)) {
    return true;
  }
  if (categoryName && NON_VEG_NAME_WORDS_RE.test(categoryName)) {
    return true;
  }
  return false;
}

/**
 * Normalizes a category or dish name for tolerant matching:
 * lowercase, strips punctuation, and collapses whitespace.
 */
export function normalizeMenuMatchKey(value: string): string {
  return value
    .toLowerCase()
    .replace(/[.,'"’():&/\-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Strips single piece-count suffixes like "(1pc)", "(2pcs)", "(4pcs)"
 * for fuzzy/possible-match suggestions while keeping real size variants
 * like "(Half)", "(Full)", "(Small)", "(Large)" distinct.
 */
export function stripPieceCountSuffix(name: string): string {
  return name.replace(/\s*\(\s*\d+\s*pcs?\s*\)\s*$/i, "").trim();
}
