import { Router, type NextFunction, type Request, type Response } from "express";
import type { Pool } from "pg";
import { API_PATHS, type AiChatRequest, type ApiErrorResponse } from "@restaurant/shared";
import { requireGuestAuth } from "../../middleware/guest-auth.middleware.js";
import { validateBody } from "../../middleware/validate.js";
import { aiChatSchema } from "../../security/validation-schemas.js";
import { CartServiceError } from "../carts/carts.service.js";
import { AiOrderingService, AiOrderingServiceError } from "./ai-ordering.service.js";

export function createAiOrderingRouter(
  pool: Pick<Pool, "connect" | "query">,
  aiService: AiOrderingService
): Router {
  const router = Router();
  const guestAuth = requireGuestAuth(pool);

  router.post(
    API_PATHS.AI_CHAT,
    guestAuth,
    validateBody(aiChatSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as Partial<AiChatRequest>;
        const response = await aiService.handleChat(
          req.guestSession!.restaurantId,
          req.guestSession!.tableSessionId,
          {
            message: String(body.message ?? ""),
            language: body.language ?? "en",
            baseCartVersion: Number(body.baseCartVersion ?? 0),
            history: Array.isArray(body.history) ? body.history : undefined,
          }
        );
        res.json(response);
      } catch (err) {
        if (err instanceof AiOrderingServiceError || err instanceof CartServiceError) {
          const errBody: ApiErrorResponse = {
            error: { code: err.code, message: err.message },
          };
          res.status(err.statusCode).json(errBody);
          return;
        }
        next(err);
      }
    }
  );

  return router;
}
