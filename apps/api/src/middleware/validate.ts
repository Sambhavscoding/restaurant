import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { z } from "zod";
import type { ApiErrorResponse } from "@restaurant/shared";

type ValidationSource = "body" | "params" | "query";

interface ValidationErrorBody extends ApiErrorResponse {
  error: {
    code: "VALIDATION_ERROR";
    message: string;
    fields?: string[];
  };
}

function formatIssueFields(issues: z.core.$ZodIssue[]): string[] {
  const fields = new Set<string>();
  for (const issue of issues) {
    const path = issue.path.map((segment) => String(segment)).join(".");
    fields.add(path || "(root)");
  }
  return Array.from(fields);
}

export function sendValidationError(
  res: Response,
  source: ValidationSource,
  issues: z.core.$ZodIssue[]
): void {
  const fields = formatIssueFields(issues);
  const body: ValidationErrorBody = {
    error: {
      code: "VALIDATION_ERROR",
      message:
        fields.length > 0
          ? `Invalid ${source} fields: ${fields.join(", ")}`
          : `Invalid ${source} payload.`,
      fields,
    },
  };
  res.status(400).json(body);
}

export function validateBody<T extends z.ZodTypeAny>(schema: T): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.body ?? {});
    if (!result.success) {
      sendValidationError(res, "body", result.error.issues);
      return;
    }
    req.body = result.data;
    next();
  };
}

export function validateParams<T extends z.ZodTypeAny>(schema: T): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.params ?? {});
    if (!result.success) {
      sendValidationError(res, "params", result.error.issues);
      return;
    }
    req.params = result.data as Record<string, string>;
    next();
  };
}

export function validateQuery<T extends z.ZodTypeAny>(schema: T): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.query ?? {});
    if (!result.success) {
      sendValidationError(res, "query", result.error.issues);
      return;
    }
    req.query = result.data as Record<string, string>;
    next();
  };
}
