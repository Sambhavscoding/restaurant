import { z } from "zod";

const uuidSchema = z.string().uuid();
const nonEmptyShortString = (max: number) => z.string().trim().min(1).max(max);
const optionalTrimmedString = (max: number) => z.string().max(max).optional();
const nullableOptionalString = (max: number) => z.string().max(max).nullable().optional();

// --- Staff Auth ---
export const staffRequestOtpSchema = z.object({
  email: nonEmptyShortString(254),
  restaurantSlug: z.string().trim().min(1).max(100).optional(),
});

export const staffVerifyOtpSchema = z.object({
  email: nonEmptyShortString(254),
  code: z.string().trim().min(1).max(12),
  restaurantSlug: z.string().trim().min(1).max(100).optional(),
});

// --- Loyalty ---
export const loyaltyOfferResponseSchema = z.object({
  billId: uuidSchema,
  outcome: z.enum(["accepted", "declined"]),
});

export const loyaltyOtpRequestSchema = z.object({
  restaurantSlug: nonEmptyShortString(100),
  phone: nonEmptyShortString(32),
  email: nonEmptyShortString(254),
  purpose: z.enum(["enroll", "access"]).default("access"),
  billId: uuidSchema.optional(),
});

export const loyaltyOtpVerifySchema = z.object({
  restaurantSlug: nonEmptyShortString(100),
  phone: nonEmptyShortString(32),
  code: z.string().trim().min(1).max(12),
  purpose: z.enum(["enroll", "access"]).default("access"),
  marketingConsent: z.boolean().optional(),
});

export const loyaltyRedeemSchema = z.object({
  billId: uuidSchema,
  rewardTier: z.enum(["5_stamp", "10_stamp"]),
  idempotencyKey: nonEmptyShortString(128),
});

export const loyaltyRatingsSchema = z.object({
  billId: uuidSchema,
  score: z.number().finite().int().min(1).max(5),
  privateFeedback: optionalTrimmedString(1000),
});

export const loyaltyMarketingConsentSchema = z.object({
  optedIn: z.boolean(),
});

// --- Audit / Privacy ---
export const privacyConsentWithdrawSchema = z.object({
  source: nonEmptyShortString(64).optional(),
});

// --- Payments ---
export const billIdParamsSchema = z.object({
  billId: uuidSchema,
});

export const paymentCashIntentSchema = z.object({
  idempotencyKey: nonEmptyShortString(128),
});

export const paymentOnlineSchema = z.object({
  billId: uuidSchema.optional(),
  method: z.enum(["upi", "card"]),
  amountPaise: z.number().finite().int().positive().max(100_000_000),
  idempotencyKey: nonEmptyShortString(128),
});

export const paymentVerifyCashSchema = z.object({
  idempotencyKey: nonEmptyShortString(128),
});

export const attemptIdParamsSchema = z.object({
  attemptId: uuidSchema,
});

export const paymentReconcileSchema = z.object({
  simulatedOutcome: z.enum(["succeeded", "failed", "expired"]).optional(),
});

export const paymentWebhookBodySchema = z.object({
  eventId: z.string().trim().min(1).max(128).optional(),
  providerPaymentId: z.string().trim().min(1).max(128).optional(),
  billId: uuidSchema.optional(),
  amountPaise: z.number().finite().int().positive().max(100_000_000).optional(),
  status: z.enum(["succeeded", "failed", "expired"]).optional(),
  failureReason: z.string().max(500).optional(),
  event: z.string().max(128).optional(),
  account_id: z.string().max(128).optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
});

// --- Guest Join ---
export const guestJoinInfoQuerySchema = z.object({
  table: nonEmptyShortString(256),
});

export const guestJoinSchema = z.object({
  qrToken: nonEmptyShortString(256),
  code: z.string().trim().min(1).max(12),
  phone: nonEmptyShortString(32),
});

// --- Cart ---
export const cartItemIdParamsSchema = z.object({
  cartItemId: uuidSchema,
});

export const tableCartItemParamsSchema = z.object({
  tableId: uuidSchema,
  cartItemId: uuidSchema,
});

export const cartAddItemSchema = z.object({
  menuItemId: uuidSchema,
  quantity: z.number().finite().int().min(1).max(50),
  notes: optionalTrimmedString(500),
  expectedVersion: z.number().finite().int().min(0),
});

export const cartUpdateItemSchema = z.object({
  quantity: z.number().finite().int().min(1).max(50),
  notes: optionalTrimmedString(500),
  expectedVersion: z.number().finite().int().min(0),
});

export const cartRemoveItemBodySchema = z.object({
  expectedVersion: z.number().finite().int().min(0).optional(),
});

export const cartRemoveItemQuerySchema = z.object({
  expectedVersion: z.string().regex(/^\d+$/).max(12).optional(),
});

const cartProposalOperationSchema = z.object({
  op: z.enum(["add", "update", "remove"]),
  menuItemId: uuidSchema,
  cartItemId: uuidSchema.optional(),
  quantity: z.number().finite().int().min(1).max(50).optional(),
  notes: optionalTrimmedString(500),
});

export const cartCreateProposalSchema = z.object({
  baseCartVersion: z.number().finite().int().min(0),
  operations: z.array(cartProposalOperationSchema).min(1).max(50),
});

export const cartApplyProposalSchema = z.object({
  proposalId: uuidSchema,
  expectedVersion: z.number().finite().int().min(0),
});

export const cartSubmitSchema = z.object({
  expectedVersion: z.number().finite().int().min(0),
  idempotencyKey: nonEmptyShortString(128),
  allergyText: optionalTrimmedString(500),
});

// --- AI Chat ---
const aiChatHistoryTurnSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().max(4000),
});

export const aiChatSchema = z.object({
  message: nonEmptyShortString(2000),
  language: z.enum(["en", "hi", "bn", "hinglish"]).default("en"),
  baseCartVersion: z.number().finite().int().min(0),
  history: z.array(aiChatHistoryTurnSchema).max(30).optional(),
});

// --- Menu Import ---
export const menuImportJobIdParamsSchema = z.object({
  jobId: uuidSchema,
});

const publishMenuImportItemSchema = z.object({
  draftId: nonEmptyShortString(128),
  categoryName: nonEmptyShortString(120),
  nameEn: nonEmptyShortString(200),
  nameHi: nullableOptionalString(200),
  nameBn: nullableOptionalString(200),
  priceRupees: z.number().finite().positive().max(1_000_000),
  prepMinutes: z.number().finite().int().min(0).max(600).nullable().optional(),
  dietaryTag: z.enum(["veg", "non_veg", "jain"]),
  descriptionEn: nullableOptionalString(1000),
  descriptionHi: nullableOptionalString(1000),
  descriptionBn: nullableOptionalString(1000),
  descriptionIsAi: z.boolean().optional(),
  allergenTags: z.array(z.string().max(64)).max(30).optional(),
  searchAliases: z.array(z.string().max(100)).max(30).optional(),
  dietaryConfirmed: z.boolean(),
  allowNonVegNameOverride: z.boolean().optional(),
  targetItemId: uuidSchema.optional(),
});

const menuImportReviewDraftItemSchema = z.object({
  draftId: nonEmptyShortString(128),
  categoryName: z.string().max(120),
  nameEn: z.string().max(200),
  nameHi: nullableOptionalString(200),
  nameBn: nullableOptionalString(200),
  priceRupees: z.number().finite().min(0).max(1_000_000).nullable(),
  prepMinutes: z.number().finite().int().min(0).max(600).nullable(),
  dietaryTag: z.enum(["veg", "non_veg", "jain"]).nullable(),
  descriptionEn: nullableOptionalString(1000),
  descriptionHi: nullableOptionalString(1000),
  descriptionBn: nullableOptionalString(1000),
  descriptionIsAi: z.boolean(),
  allergenTags: z.array(z.string().max(64)).max(30),
  searchAliases: z.array(z.string().max(100)).max(30),
  sourceLine: z.string().max(1000),
  batchIndex: z.number().finite().int().min(0).max(1000),
  priceInput: z.string().max(40).optional(),
  prepInput: z.string().max(40).optional(),
  dietaryConfirmed: z.boolean().optional(),
  allowNonVegNameOverride: z.boolean().optional(),
  targetItemId: uuidSchema.optional(),
});

export const menuImportSaveDraftSchema = z.object({
  items: z.array(menuImportReviewDraftItemSchema).max(300),
});

export const menuImportPublishSchema = z.object({
  items: z.array(publishMenuImportItemSchema).min(1).max(300),
  acceptPartialImport: z.boolean().optional(),
});

// --- Orders ---
export const orderIdParamsSchema = z.object({
  orderId: uuidSchema,
});

export const orderItemParamsSchema = z.object({
  orderId: uuidSchema,
  orderItemId: uuidSchema,
});

export const orderAddItemSchema = z.object({
  menuItemId: uuidSchema,
  quantity: z.number().finite().int().min(1).max(50),
  notes: optionalTrimmedString(500),
});

export const orderUpdateItemSchema = z.object({
  quantity: z.number().finite().int().min(1).max(50),
  notes: optionalTrimmedString(500),
});

export const orderCancelSchema = z.object({
  reason: nonEmptyShortString(500),
});

// --- Staff Management ---
export const staffIdParamsSchema = z.object({
  staffId: uuidSchema,
});

export const staffCreateSchema = z.object({
  email: nonEmptyShortString(254),
  displayName: nonEmptyShortString(120),
  role: z.enum(["admin", "waiter", "kitchen"]),
});

// --- Setup (Outlet & Tables) ---
export const tableIdParamsSchema = z.object({
  tableId: uuidSchema,
});

export const setupUpdateOutletSchema = z.object({
  name: nonEmptyShortString(120),
  gstRateBps: z.number().finite().int().min(0).max(5000).optional(),
  aiChatEnabled: z.boolean().optional(),
  timezone: nonEmptyShortString(64).optional(),
});

export const setupCreateTableSchema = z.object({
  tableNumber: nonEmptyShortString(32),
  assignedWaiterId: uuidSchema.nullable().optional(),
});

export const setupUpdateTableSchema = z.object({
  tableNumber: nonEmptyShortString(32).optional(),
  assignedWaiterId: uuidSchema.nullable().optional(),
});

// --- Menu ---
export const menuCategoryIdParamsSchema = z.object({
  categoryId: uuidSchema,
});

export const menuItemIdParamsSchema = z.object({
  itemId: uuidSchema,
});

export const menuCreateCategorySchema = z.object({
  nameEn: nonEmptyShortString(120),
  nameHi: nullableOptionalString(120),
  nameBn: nullableOptionalString(120),
  sortOrder: z.number().finite().int().min(0).max(10_000).optional(),
});

export const menuUpdateCategorySchema = z.object({
  nameEn: nonEmptyShortString(120).optional(),
  nameHi: nullableOptionalString(120),
  nameBn: nullableOptionalString(120),
  sortOrder: z.number().finite().int().min(0).max(10_000).optional(),
  isActive: z.boolean().optional(),
});

export const menuCreateItemSchema = z.object({
  categoryId: uuidSchema,
  nameEn: nonEmptyShortString(200),
  nameHi: nullableOptionalString(200),
  nameBn: nullableOptionalString(200),
  descriptionEn: nullableOptionalString(1000),
  descriptionHi: nullableOptionalString(1000),
  descriptionBn: nullableOptionalString(1000),
  pricePaise: z.number().finite().int().positive().max(100_000_000),
  prepMinutes: z.number().finite().int().min(0).max(600).nullable().optional(),
  dietaryTag: z.enum(["veg", "non_veg", "jain"]).optional(),
  allergenTags: z.array(z.string().max(64)).max(30).optional(),
  searchAliases: z.array(z.string().max(100)).max(30).optional(),
  isAvailable: z.boolean().optional(),
});

export const menuUpdateItemSchema = z.object({
  categoryId: uuidSchema.optional(),
  nameEn: nonEmptyShortString(200).optional(),
  nameHi: nullableOptionalString(200),
  nameBn: nullableOptionalString(200),
  descriptionEn: nullableOptionalString(1000),
  descriptionHi: nullableOptionalString(1000),
  descriptionBn: nullableOptionalString(1000),
  pricePaise: z.number().finite().int().positive().max(100_000_000).optional(),
  prepMinutes: z.number().finite().int().min(0).max(600).nullable().optional(),
  dietaryTag: z.enum(["veg", "non_veg", "jain"]).optional(),
  allergenTags: z.array(z.string().max(64)).max(30).optional(),
  searchAliases: z.array(z.string().max(100)).max(30).optional(),
  isAvailable: z.boolean().optional(),
});

export const menuVerifyAllergensSchema = z.object({
  allergenTags: z.array(z.string().max(64)).max(30),
  verified: z.boolean(),
});

export const menuToggleAvailabilitySchema = z.object({
  isAvailable: z.boolean(),
});

// --- Kitchen ---
export const ticketIdParamsSchema = z.object({
  ticketId: uuidSchema,
});

// --- Tables (Waiter/Admin actions) ---
export const tableReplaceCodeSchema = z.object({
  reason: nonEmptyShortString(500),
  disconnectAllGuests: z.boolean().optional(),
});

export const tableOptionalReasonSchema = z.object({
  reason: optionalTrimmedString(500),
});

export const tableMoveSchema = z.object({
  destinationTableId: uuidSchema,
});

export const tableChangePrimaryDinerSchema = z.object({
  phone: nonEmptyShortString(32),
  reason: optionalTrimmedString(500),
});

// --- Service Requests ---
export const serviceRequestIdParamsSchema = z.object({
  requestId: uuidSchema,
});

export const serviceRequestCreateSchema = z.object({
  requestType: z.enum(["call_waiter", "water", "tissues", "cutlery", "cleaning"]),
});

// --- Recovery ---
export const recoveryStartSchema = z.object({
  notes: optionalTrimmedString(1000),
});

export const recoveryCheckOrderSchema = z.object({
  recordedState: z.enum([
    "needs_check",
    "not_started",
    "preparing",
    "ready",
    "served",
    "unclear",
  ]),
  freshAllergyChecked: z.boolean(),
});

export const recoveryCheckTableSchema = z.object({
  paymentsReconciled: z.boolean(),
  codesReconciled: z.boolean(),
});
