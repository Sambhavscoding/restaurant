import type {
  AiChatHistoryTurn,
  AiChatIntent,
  PublicMenuItemDto,
  SupportedLanguage,
} from "@restaurant/shared";
import {
  localizedRefusal,
  type AiModelCandidateItem,
  type AiModelInput,
  type AiModelOutput,
  type AiOrderingModelAdapter,
} from "./ai-adapter.js";
import { checkNonProposalReply, maskSensitiveUserText } from "./ai-guardrails.js";
import {
  createSarvamChatClient,
  SARVAM_DEFAULT_MODEL,
  SarvamClientError,
  type SarvamChatCompletionInput,
  type SarvamChatCompletionResult,
  type SarvamChatMessage,
} from "./sarvam-client.js";
import {
  buildWaiterSystemPrompt,
  WAITER_SYSTEM_PROMPT_VERSION,
  type PromptMenuEntry,
} from "./waiter-system-prompt.js";

export const SARVAM_WAITER_TOTAL_TIMEOUT_MS = 8_000;
export const MAX_CHAT_HISTORY_TURNS = 6;
export const MAX_HISTORY_TURN_CHARS = 400;

const VALID_INTENTS = new Set<AiChatIntent>([
  "menu_query",
  "propose_cart",
  "allergy_question",
  "out_of_scope",
  "uncertain",
]);

export const WAITER_OUTPUT_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "intent",
    "reply",
    "candidates",
    "mentionedItemCodes",
    "allergyMentioned",
    "uncertain",
  ],
  properties: {
    intent: {
      type: "string",
      enum: ["menu_query", "propose_cart", "allergy_question", "out_of_scope", "uncertain"],
    },
    reply: { type: "string" },
    candidates: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["menuItemId", "quantity"],
        properties: {
          menuItemId: { type: "string" },
          quantity: { type: "integer", minimum: 1, maximum: 20 },
          notes: { type: "string" },
        },
      },
    },
    mentionedItemCodes: {
      type: "array",
      items: { type: "string" },
    },
    allergyMentioned: { type: "boolean" },
    uncertain: { type: "boolean" },
  },
} as const;

export function safeFallbackReply(language: SupportedLanguage): string {
  switch (language) {
    case "hi":
      return "कृपया मेन्यू का उपयोग करें या वेटर को बुलाएँ।";
    case "bn":
      return "অনুগ্রহ করে মেনু ব্যবহার করুন অথবা ওয়েটারকে ডাকুন।";
    case "hinglish":
      return "Please tap-menu use karein ya waiter ko bula lein.";
    default:
      return "Please use the menu or call the waiter.";
  }
}

export function sanitizeChatHistory(history: AiChatHistoryTurn[] | undefined): SarvamChatMessage[] {
  if (!Array.isArray(history) || history.length === 0) return [];
  const bounded = history.slice(-MAX_CHAT_HISTORY_TURNS);
  const out: SarvamChatMessage[] = [];
  for (const turn of bounded) {
    if (!turn || (turn.role !== "user" && turn.role !== "assistant")) continue;
    const content = typeof turn.content === "string" ? turn.content.trim() : "";
    if (!content) continue;
    out.push({
      role: turn.role,
      content: maskSensitiveUserText(content.slice(0, MAX_HISTORY_TURN_CHARS)),
    });
  }
  return out;
}

function stripJsonCodeFence(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("```")) return trimmed;
  return trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
}

export function validateWaiterModelJson(
  rawText: string | null,
  finishReason: string | null,
  language: SupportedLanguage
): AiModelOutput {
  const fallback = (): AiModelOutput => ({
    intent: "uncertain",
    reply: safeFallbackReply(language),
    candidates: [],
    allergyMentioned: false,
    uncertain: true,
  });

  if (!rawText || finishReason === "length") {
    return fallback();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonCodeFence(rawText));
  } catch {
    return fallback();
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return fallback();
  }

  const obj = parsed as Record<string, unknown>;
  const intent = obj.intent;
  if (typeof intent !== "string" || !VALID_INTENTS.has(intent as AiChatIntent)) {
    return fallback();
  }

  const reply = typeof obj.reply === "string" ? obj.reply.trim() : "";
  if (!reply) {
    return fallback();
  }

  if (!Array.isArray(obj.candidates)) {
    return fallback();
  }

  if (
    !Array.isArray(obj.mentionedItemCodes) ||
    obj.mentionedItemCodes.some((c) => typeof c !== "string")
  ) {
    return fallback();
  }

  if (typeof obj.allergyMentioned !== "boolean" || typeof obj.uncertain !== "boolean") {
    return fallback();
  }

  const candidates: AiModelCandidateItem[] = [];
  for (const rawCand of obj.candidates) {
    if (!rawCand || typeof rawCand !== "object" || Array.isArray(rawCand)) {
      return fallback();
    }
    const c = rawCand as Record<string, unknown>;
    if (typeof c.menuItemId !== "string" || !c.menuItemId.trim()) {
      return fallback();
    }
    if (typeof c.quantity !== "number" || !Number.isInteger(c.quantity) || c.quantity < 1 || c.quantity > 20) {
      return fallback();
    }
    const notes = typeof c.notes === "string" && c.notes.trim() ? c.notes.trim() : undefined;
    candidates.push({
      menuItemId: c.menuItemId.trim(),
      quantity: c.quantity,
      ...(notes ? { notes } : {}),
    });
  }

  const mentionedItemCodes = (obj.mentionedItemCodes as string[]).map((c) => c.trim()).filter(Boolean);

  if (obj.allergyMentioned) {
    return {
      intent: "allergy_question",
      reply,
      candidates: [],
      mentionedItemCodes,
      allergyMentioned: true,
      uncertain: false,
    };
  }

  return {
    intent: intent as AiChatIntent,
    reply,
    candidates,
    mentionedItemCodes,
    allergyMentioned: false,
    uncertain: obj.uncertain,
  };
}

export function buildProposeCartReply(
  items: Array<{ item: PublicMenuItemDto; quantity: number }>,
  language: SupportedLanguage
): string {
  const parts = items.map(({ item, quantity }) => {
    const label =
      language === "hi" && item.nameHi
        ? item.nameHi
        : language === "bn" && item.nameBn
          ? item.nameBn
          : item.nameEn;
    const lineRupees = Math.round((item.pricePaise * quantity) / 100);
    return `${quantity}x ${label} (₹${lineRupees})`;
  });
  const listText = parts.join(", ");

  switch (language) {
    case "hi":
      return `क्या मैं आपके कार्ट में ${listText} जोड़ने का प्रस्ताव करूँ?`;
    case "bn":
      return `আমি কি আপনার কার্টে ${listText} যোগ করার প্রস্তাব দেব?`;
    case "hinglish":
      return `Kya main aapke cart mein ${listText} add karne ka proposal bhejun?`;
    default:
      return `Would you like me to propose adding ${listText} to your cart?`;
  }
}

export interface SarvamAiAdapterOptions {
  apiKey?: string;
  sendChatCompletion?: (input: SarvamChatCompletionInput) => Promise<SarvamChatCompletionResult>;
}

export class SarvamAiAdapter implements AiOrderingModelAdapter {
  readonly providerName = "sarvam";
  private readonly sendChatCompletion: (
    input: SarvamChatCompletionInput
  ) => Promise<SarvamChatCompletionResult>;

  constructor(options: SarvamAiAdapterOptions = {}) {
    if (options.sendChatCompletion) {
      this.sendChatCompletion = options.sendChatCompletion;
    } else {
      const client = createSarvamChatClient({
        apiKey: options.apiKey,
        totalTimeoutMs: SARVAM_WAITER_TOTAL_TIMEOUT_MS,
      });
      this.sendChatCompletion = client.sendChatCompletion;
    }
  }

  async generateResponse(input: AiModelInput): Promise<AiModelOutput> {
    const entries: PromptMenuEntry[] = input.retrievedMenuItems.map((item, idx) => ({
      code: `M${idx + 1}`,
      item,
    }));
    const codeToItem = new Map<string, PublicMenuItemDto>(
      entries.map((e) => [e.code, e.item])
    );

    const systemPrompt = buildWaiterSystemPrompt(entries);
    const historyMessages = sanitizeChatHistory(input.history);
    const maskedMessage = maskSensitiveUserText(input.userMessage);
    const messages: SarvamChatMessage[] = [
      { role: "system", content: systemPrompt },
      ...historyMessages,
      {
        role: "user",
        content: `[language=${input.language}] ${maskedMessage}`,
      },
    ];

    try {
      const result = await this.sendChatCompletion({
        messages,
        maxTokens: 500,
        temperature: 0.3,
        responseFormat: {
          type: "json_schema",
          json_schema: {
            name: "waiter_ai_output",
            strict: true,
            schema: WAITER_OUTPUT_JSON_SCHEMA as unknown as Record<string, unknown>,
          },
        },
      });
      const validated = validateWaiterModelJson(
        result.message.content,
        result.finishReason,
        input.language
      );

      const baseTelemetry = {
        modelName: SARVAM_DEFAULT_MODEL,
        promptVersion: WAITER_SYSTEM_PROMPT_VERSION,
        promptTokens: result.usage.promptTokens,
        cachedPromptTokens: result.usage.cachedPromptTokens ?? 0,
        completionTokens: result.usage.completionTokens,
      };

      if (validated.uncertain && validated.candidates.length === 0 && validated.intent === "uncertain") {
        return {
          ...validated,
          _telemetry: {
            ...baseTelemetry,
            outcomeHint: "guardrail_block",
            reasonCode: result.finishReason === "length" ? "length_truncated" : "invalid_output",
          },
        };
      }

      if (validated.intent !== "propose_cart") {
        const replyCheck = checkNonProposalReply(
          validated.reply,
          validated.intent,
          validated.mentionedItemCodes ?? [],
          codeToItem,
          input.language
        );
        if (!replyCheck.ok) {
          const isPolicyRefusal =
            replyCheck.reason === "discount_or_free_offer" ||
            replyCheck.reason === "internal_leak";
          return {
            intent: isPolicyRefusal ? "out_of_scope" : "uncertain",
            reply: isPolicyRefusal
              ? localizedRefusal(input.language)
              : safeFallbackReply(input.language),
            candidates: [],
            allergyMentioned: validated.allergyMentioned,
            uncertain: !isPolicyRefusal,
            _telemetry: {
              ...baseTelemetry,
              outcomeHint: "guardrail_block",
              reasonCode: "reply_guardrail",
            },
          };
        }
        return { ...validated, _telemetry: baseTelemetry };
      }

      // Map short codes (M1, M2...) back to real UUIDs; reject unknown codes.
      const resolvedItems: Array<{ item: PublicMenuItemDto; quantity: number; notes?: string }> = [];
      for (const cand of validated.candidates) {
        const matched = codeToItem.get(cand.menuItemId.toUpperCase());
        if (!matched) continue;
        resolvedItems.push({
          item: matched,
          quantity: cand.quantity,
          ...(cand.notes ? { notes: cand.notes } : {}),
        });
      }

      if (resolvedItems.length === 0) {
        return {
          intent: "uncertain",
          reply: safeFallbackReply(input.language),
          candidates: [],
          allergyMentioned: false,
          uncertain: true,
          _telemetry: {
            ...baseTelemetry,
            outcomeHint: "guardrail_block",
            reasonCode: "invalid_output",
          },
        };
      }

      return {
        intent: "propose_cart",
        reply: buildProposeCartReply(resolvedItems, input.language),
        candidates: resolvedItems.map((r) => ({
          menuItemId: r.item.id,
          quantity: r.quantity,
          ...(r.notes ? { notes: r.notes } : {}),
        })),
        allergyMentioned: false,
        uncertain: false,
        _telemetry: baseTelemetry,
      };
    } catch (err) {
      const isTimeout = err instanceof SarvamClientError && err.code === "TIMEOUT";
      return {
        intent: "uncertain",
        reply: safeFallbackReply(input.language),
        candidates: [],
        allergyMentioned: false,
        uncertain: true,
        _telemetry: {
          modelName: SARVAM_DEFAULT_MODEL,
          promptVersion: WAITER_SYSTEM_PROMPT_VERSION,
          outcomeHint: isTimeout ? "timeout" : "error",
          reasonCode: isTimeout ? "timeout" : "model_error",
        },
      };
    }
  }
}
