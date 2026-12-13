export const SARVAM_CHAT_COMPLETIONS_URL = "https://api.sarvam.ai/v2/chat/completions";
export const SARVAM_DEFAULT_MODEL = "sarvam-105b-conversations";
export const SARVAM_DEFAULT_MAX_TOKENS = 500;
export const SARVAM_DEFAULT_TEMPERATURE = 0.3;
export const SARVAM_REQUEST_TIMEOUT_MS = 15_000;
export const SARVAM_MAX_RETRIES = 2;
export const SARVAM_BASE_BACKOFF_MS = 300;

const RETRYABLE_STATUS_CODES = new Set([429, 503]);

export type SarvamRole = "system" | "user" | "assistant" | "tool";

export interface SarvamToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface SarvamChatMessage {
  role: SarvamRole;
  content: string | null;
  name?: string;
  tool_call_id?: string;
  tool_calls?: SarvamToolCall[];
}

export interface SarvamToolDefinition {
  type: "function";
  function: {
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
  };
}

export type SarvamToolChoice =
  | "auto"
  | "none"
  | "required"
  | { type: "function"; function: { name: string } };

export interface SarvamTokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedPromptTokens?: number;
}

export interface SarvamJsonSchemaFormat {
  type: "json_schema";
  json_schema: {
    name: string;
    strict?: boolean;
    description?: string;
    schema: Record<string, unknown>;
  };
}

export type SarvamResponseFormat = { type: "json_object" } | SarvamJsonSchemaFormat;

export interface SarvamChatCompletionInput {
  model?: string;
  reasoningEffort?: "low" | "medium" | "high" | null;
  messages: SarvamChatMessage[];
  tools?: SarvamToolDefinition[];
  toolChoice?: SarvamToolChoice;
  responseFormat?: SarvamResponseFormat;
  maxTokens?: number;
  temperature?: number;
}

export interface SarvamChatCompletionResult {
  message: SarvamChatMessage;
  finishReason: string | null;
  usage: SarvamTokenUsage;
  latencyMs: number;
  status: number;
}

export type SarvamClientErrorCode =
  | "MISSING_API_KEY"
  | "INVALID_API_KEY"
  | "INVALID_REQUEST"
  | "TIMEOUT"
  | "RATE_LIMITED"
  | "SERVICE_UNAVAILABLE"
  | "HTTP_ERROR"
  | "NETWORK_ERROR"
  | "MALFORMED_RESPONSE";

export class SarvamClientError extends Error {
  constructor(
    public readonly code: SarvamClientErrorCode,
    message: string,
    public readonly statusCode?: number
  ) {
    super(message);
    this.name = "SarvamClientError";
  }
}

export interface SarvamClientOptions {
  apiKey?: string;
  endpoint?: string;
  timeoutMs?: number;
  totalTimeoutMs?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  logger?: Pick<Console, "info" | "warn">;
}

interface RawSarvamResponse {
  choices?: Array<{
    finish_reason?: unknown;
    message?: {
      role?: unknown;
      content?: unknown;
      tool_calls?: unknown;
    };
  }>;
  usage?: {
    prompt_tokens?: unknown;
    completion_tokens?: unknown;
    total_tokens?: unknown;
    cached_tokens?: unknown;
    prompt_tokens_details?: {
      cached_tokens?: unknown;
    };
  };
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function toSafeTokenCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : 0;
}

function parseToolCalls(raw: unknown): SarvamToolCall[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const parsed: SarvamToolCall[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const fn = rec.function;
    if (
      typeof rec.id === "string" &&
      rec.type === "function" &&
      fn &&
      typeof fn === "object" &&
      typeof (fn as Record<string, unknown>).name === "string" &&
      typeof (fn as Record<string, unknown>).arguments === "string"
    ) {
      parsed.push({
        id: rec.id,
        type: "function",
        function: {
          name: (fn as Record<string, unknown>).name as string,
          arguments: (fn as Record<string, unknown>).arguments as string,
        },
      });
    }
  }
  return parsed.length > 0 ? parsed : undefined;
}

function parseSarvamResponse(
  raw: unknown,
  status: number,
  latencyMs: number
): SarvamChatCompletionResult {
  if (!raw || typeof raw !== "object") {
    throw new SarvamClientError(
      "MALFORMED_RESPONSE",
      "Sarvam API returned a non-object JSON payload.",
      status
    );
  }

  const data = raw as RawSarvamResponse;
  const firstChoice = Array.isArray(data.choices) ? data.choices[0] : undefined;
  const rawMessage = firstChoice?.message;
  if (!firstChoice || !rawMessage || typeof rawMessage !== "object") {
    throw new SarvamClientError(
      "MALFORMED_RESPONSE",
      "Sarvam API response is missing choices[0].message.",
      status
    );
  }

  const role = rawMessage.role;
  if (role !== "assistant" && role !== "system" && role !== "user" && role !== "tool") {
    throw new SarvamClientError(
      "MALFORMED_RESPONSE",
      "Sarvam API response contained an invalid message role.",
      status
    );
  }

  const content =
    typeof rawMessage.content === "string"
      ? rawMessage.content
      : rawMessage.content === null || rawMessage.content === undefined
        ? null
        : null;

  const finishReason =
    typeof firstChoice.finish_reason === "string" ? firstChoice.finish_reason : null;

  const toolCalls = parseToolCalls(rawMessage.tool_calls);
  if (content === null && !toolCalls && finishReason !== "length") {
    throw new SarvamClientError(
      "MALFORMED_RESPONSE",
      "Sarvam API response message had neither text content nor tool calls.",
      status
    );
  }

  const cachedRaw =
    data.usage?.prompt_tokens_details?.cached_tokens ?? data.usage?.cached_tokens;
  const cachedPromptTokens =
    typeof cachedRaw === "number" && Number.isFinite(cachedRaw) && cachedRaw >= 0
      ? Math.trunc(cachedRaw)
      : undefined;

  const usage: SarvamTokenUsage = {
    promptTokens: toSafeTokenCount(data.usage?.prompt_tokens),
    completionTokens: toSafeTokenCount(data.usage?.completion_tokens),
    totalTokens: toSafeTokenCount(data.usage?.total_tokens),
    ...(cachedPromptTokens !== undefined ? { cachedPromptTokens } : {}),
  };

  return {
    message: {
      role,
      content,
      ...(toolCalls ? { tool_calls: toolCalls } : {}),
    },
    finishReason,
    usage,
    latencyMs,
    status,
  };
}

function mapHttpFailure(status: number): SarvamClientError {
  if (status === 403) {
    return new SarvamClientError(
      "INVALID_API_KEY",
      "Sarvam API key is invalid or unauthorized (HTTP 403).",
      403
    );
  }
  if (status === 429) {
    return new SarvamClientError(
      "RATE_LIMITED",
      "Sarvam API rate limit exceeded (HTTP 429).",
      429
    );
  }
  if (status === 503) {
    return new SarvamClientError(
      "SERVICE_UNAVAILABLE",
      "Sarvam API service unavailable (HTTP 503).",
      503
    );
  }
  return new SarvamClientError(
    "HTTP_ERROR",
    `Sarvam API request failed with HTTP status ${status}.`,
    status
  );
}

/**
 * Server-only Sarvam chat completion client.
 * Reads SARVAM_API_KEY from the environment unless provided in options.
 */
export function createSarvamChatClient(options: SarvamClientOptions = {}) {
  const endpoint = options.endpoint ?? SARVAM_CHAT_COMPLETIONS_URL;
  const timeoutMs = options.timeoutMs ?? SARVAM_REQUEST_TIMEOUT_MS;
  const maxRetries = options.maxRetries ?? SARVAM_MAX_RETRIES;
  const baseBackoffMs = options.baseBackoffMs ?? SARVAM_BASE_BACKOFF_MS;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const sleepImpl = options.sleepImpl ?? defaultSleep;
  const logger = options.logger ?? console;

  async function sendChatCompletion(
    input: SarvamChatCompletionInput
  ): Promise<SarvamChatCompletionResult> {
    const apiKey = (options.apiKey ?? process.env.SARVAM_API_KEY ?? "").trim();
    if (!apiKey) {
      throw new SarvamClientError(
        "MISSING_API_KEY",
        "SARVAM_API_KEY is not configured in the server environment."
      );
    }

    if (!Array.isArray(input.messages) || input.messages.length === 0) {
      throw new SarvamClientError(
        "INVALID_REQUEST",
        "At least one chat message is required."
      );
    }

    const maxTokens = input.maxTokens ?? SARVAM_DEFAULT_MAX_TOKENS;
    if (!Number.isInteger(maxTokens) || maxTokens <= 0) {
      throw new SarvamClientError(
        "INVALID_REQUEST",
        "maxTokens must be a positive integer."
      );
    }

    const temperature = input.temperature ?? SARVAM_DEFAULT_TEMPERATURE;
    if (typeof temperature !== "number" || !Number.isFinite(temperature) || temperature < 0 || temperature > 2) {
      throw new SarvamClientError(
        "INVALID_REQUEST",
        "temperature must be a finite number between 0 and 2."
      );
    }

    const requestBody: Record<string, unknown> = {
      model: input.model?.trim() || SARVAM_DEFAULT_MODEL,
      messages: input.messages,
      max_tokens: maxTokens,
      temperature,
    };

    if (input.reasoningEffort !== undefined) {
      requestBody.reasoning_effort = input.reasoningEffort;
    }

    if (input.tools && input.tools.length > 0) {
      requestBody.tools = input.tools;
      if (input.toolChoice !== undefined) {
        requestBody.tool_choice = input.toolChoice;
      }
    }
    if (input.responseFormat !== undefined) {
      requestBody.response_format = input.responseFormat;
    }

    const serializedBody = JSON.stringify(requestBody);
    const totalDeadlineAt =
      options.totalTimeoutMs !== undefined ? Date.now() + options.totalTimeoutMs : undefined;

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const remainingTotalMs =
        totalDeadlineAt !== undefined ? totalDeadlineAt - Date.now() : timeoutMs;
      if (remainingTotalMs <= 0) {
        throw new SarvamClientError(
          "TIMEOUT",
          `Sarvam API request exceeded total deadline of ${options.totalTimeoutMs}ms.`
        );
      }

      const attemptTimeoutMs = Math.min(timeoutMs, remainingTotalMs);
      const startedAt = Date.now();
      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, attemptTimeoutMs);

      try {
        const res = await fetchImpl(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "api-subscription-key": apiKey,
          },
          body: serializedBody,
          signal: controller.signal,
        });

        const latencyMs = Date.now() - startedAt;

        if (!res.ok) {
          // Never read or log the raw response body; it could echo user text.
          if (RETRYABLE_STATUS_CODES.has(res.status) && attempt < maxRetries) {
            const backoffMs = baseBackoffMs * 2 ** attempt;
            if (totalDeadlineAt !== undefined && Date.now() + backoffMs >= totalDeadlineAt) {
              logger.warn(
                `[sarvam-client] status=${res.status} latencyMs=${latencyMs} deadlineExceededBeforeRetry=true`
              );
              throw new SarvamClientError(
                "TIMEOUT",
                `Sarvam API request exceeded total deadline of ${options.totalTimeoutMs}ms.`
              );
            }
            logger.warn(
              `[sarvam-client] status=${res.status} latencyMs=${latencyMs} retryAttempt=${attempt + 1} backoffMs=${backoffMs}`
            );
            await sleepImpl(backoffMs);
            continue;
          }

          logger.warn(
            `[sarvam-client] status=${res.status} latencyMs=${latencyMs} failed=true`
          );
          throw mapHttpFailure(res.status);
        }

        let rawJson: unknown;
        try {
          rawJson = await res.json();
        } catch {
          logger.warn(
            `[sarvam-client] status=${res.status} latencyMs=${latencyMs} malformedJson=true`
          );
          throw new SarvamClientError(
            "MALFORMED_RESPONSE",
            "Sarvam API returned invalid JSON.",
            res.status
          );
        }

        const result = parseSarvamResponse(rawJson, res.status, latencyMs);
        logger.info(
          `[sarvam-client] status=${result.status} latencyMs=${result.latencyMs} promptTokens=${result.usage.promptTokens} completionTokens=${result.usage.completionTokens} totalTokens=${result.usage.totalTokens}`
        );
        return result;
      } catch (err) {
        if (err instanceof SarvamClientError) {
          throw err;
        }
        const latencyMs = Date.now() - startedAt;
        if (timedOut || (err instanceof Error && err.name === "AbortError")) {
          logger.warn(`[sarvam-client] status=timeout latencyMs=${latencyMs}`);
          throw new SarvamClientError(
            "TIMEOUT",
            `Sarvam API request timed out after ${timeoutMs}ms.`
          );
        }
        logger.warn(`[sarvam-client] status=network_error latencyMs=${latencyMs}`);
        throw new SarvamClientError(
          "NETWORK_ERROR",
          "Failed to reach Sarvam API due to a network error."
        );
      } finally {
        clearTimeout(timer);
      }
    }

    throw new SarvamClientError(
      "HTTP_ERROR",
      "Sarvam API request failed after retries."
    );
  }

  return { sendChatCompletion };
}

/**
 * Typed convenience helper for a single server-side Sarvam chat completion call.
 */
export async function callSarvamChatCompletion(
  input: SarvamChatCompletionInput,
  options?: SarvamClientOptions
): Promise<SarvamChatCompletionResult> {
  return createSarvamChatClient(options).sendChatCompletion(input);
}
