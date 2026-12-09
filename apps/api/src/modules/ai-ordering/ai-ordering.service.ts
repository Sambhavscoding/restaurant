import type {
  AiChatRequest,
  AiChatResponse,
  CartProposalDto,
  CartProposalOperation,
  SupportedLanguage,
} from "@restaurant/shared";
import { CartsService } from "../carts/carts.service.js";
import { MenuService } from "../menu/menu.service.js";
import type { AiOrderingModelAdapter } from "./ai-adapter.js";

const MODEL_TIMEOUT_MS = 2500;
const MAX_RETRIEVED_ITEMS = 12;

const SUPPORTED_LANGUAGES = new Set<SupportedLanguage>(["en", "hi", "bn", "hinglish"]);

export interface AiOperationalMetadata {
  restaurantId: string;
  language: SupportedLanguage;
  intent: string;
  latencyMs: number;
  candidateCount: number;
  fallbackUsed: boolean;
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

export class AiOrderingService {
  constructor(
    private readonly menuService: MenuService,
    private readonly cartsService: CartsService,
    private readonly adapter: AiOrderingModelAdapter,
    private readonly onMetadata?: (meta: AiOperationalMetadata) => void
  ) {}

  async handleChat(
    restaurantId: string,
    tableSessionId: string,
    input: AiChatRequest
  ): Promise<AiChatResponse> {
    const startedAt = Date.now();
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

    // Retrieve only relevant current public menu items for this restaurant
    const [publicMenu, searchRes] = await Promise.all([
      this.menuService.getPublicMenu({ restaurantId }),
      this.menuService.searchPublicMenu({ restaurantId }, message),
    ]);
    const retrieved = (searchRes.items.length > 0 ? searchRes.items : publicMenu.items).slice(
      0,
      MAX_RETRIEVED_ITEMS
    );
    const allowedById = new Map(publicMenu.items.map((item) => [item.id, item]));

    let fallbackUsed = false;
    let modelOutput;
    try {
      modelOutput = await Promise.race([
        this.adapter.generateResponse({
          language,
          userMessage: message,
          retrievedMenuItems: retrieved,
        }),
        new Promise<never>((_resolve, reject) =>
          setTimeout(() => reject(new Error("AI_MODEL_TIMEOUT")), MODEL_TIMEOUT_MS)
        ),
      ]);
    } catch {
      fallbackUsed = true;
      this.emitMetadata({
        restaurantId,
        language,
        intent: "uncertain",
        latencyMs: Date.now() - startedAt,
        candidateCount: 0,
        fallbackUsed: true,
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
    if (modelOutput.intent === "propose_cart" && validOps.length > 0) {
      proposal = await this.cartsService.createProposal(restaurantId, tableSessionId, {
        baseCartVersion: input.baseCartVersion,
        operations: validOps,
      });
    } else if (modelOutput.candidates.length > 0 && validOps.length === 0) {
      fallbackUsed = true;
    }

    const allergyNotice = modelOutput.allergyMentioned
      ? "Allergy checks are verified by your waiter and kitchen; AI cannot certify a dish as safe."
      : null;

    this.emitMetadata({
      restaurantId,
      language,
      intent: modelOutput.intent,
      latencyMs: Date.now() - startedAt,
      candidateCount: validOps.length,
      fallbackUsed: fallbackUsed || modelOutput.uncertain,
    });

    return {
      intent: fallbackUsed ? "uncertain" : modelOutput.intent,
      language,
      reply: fallbackUsed
        ? "Some requested items are unavailable. Please check the tap-to-order menu."
        : modelOutput.reply,
      proposal,
      allergyNotice,
      fallbackToTapMenu: fallbackUsed || modelOutput.uncertain,
    };
  }

  private emitMetadata(meta: AiOperationalMetadata): void {
    this.onMetadata?.(meta);
  }
}
