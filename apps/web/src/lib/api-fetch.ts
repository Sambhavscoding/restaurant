/**
 * Browser HTTP fetch wrapper with Render cold-start timeouts and safe read retries.
 *
 * - Every request gets a timeout (default 60s, enough for a Render free-tier cold start).
 * - Only idempotent read methods (GET, HEAD) are auto-retried on timeout or network failure.
 * - Write methods (POST, PATCH, PUT, DELETE) are NEVER auto-retried.
 * - On timeout, throws RequestTimeoutError so callers can check server status
 *   before claiming failure.
 */

export const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
export const DEFAULT_READ_RETRY_COUNT = 1;
export const DEFAULT_READ_RETRY_DELAY_MS = 800;

export class RequestTimeoutError extends Error {
  public readonly code = "REQUEST_TIMEOUT";
  public readonly timeoutMs: number;

  constructor(timeoutMs: number, message?: string) {
    super(
      message ??
        `Request timed out after ${Math.round(timeoutMs / 1000)}s. The server may still be waking up or processing your request.`
    );
    this.name = "RequestTimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

export function isTimeoutError(err: unknown): err is RequestTimeoutError {
  return (
    err instanceof RequestTimeoutError ||
    (typeof err === "object" &&
      err !== null &&
      (err as { code?: string }).code === "REQUEST_TIMEOUT")
  );
}

export interface ApiFetchOptions extends RequestInit {
  timeoutMs?: number;
  readRetries?: number;
  retryDelayMs?: number;
  fetchImpl?: typeof fetch;
}

function isReadMethod(method?: string): boolean {
  const m = (method ?? "GET").toUpperCase();
  return m === "GET" || m === "HEAD";
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchOnce(
  input: RequestInfo | URL,
  init: RequestInit,
  timeoutMs: number,
  fetchImpl: typeof fetch
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const externalSignal = init.signal;
  const onExternalAbort = () => {
    controller.abort();
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      throw externalSignal.reason ?? new DOMException("Aborted", "AbortError");
    }
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }

  try {
    return await fetchImpl(input, { ...init, signal: controller.signal });
  } catch (err) {
    if (timedOut) {
      throw new RequestTimeoutError(timeoutMs);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}

export async function apiFetch(
  input: RequestInfo | URL,
  options: ApiFetchOptions = {}
): Promise<Response> {
  const {
    timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    readRetries = DEFAULT_READ_RETRY_COUNT,
    retryDelayMs = DEFAULT_READ_RETRY_DELAY_MS,
    fetchImpl = fetch,
    ...init
  } = options;

  const canRetry = isReadMethod(init.method);
  const maxAttempts = canRetry ? 1 + Math.max(0, readRetries) : 1;

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fetchOnce(input, init, timeoutMs, fetchImpl);
    } catch (err) {
      lastError = err;
      const shouldRetry =
        attempt < maxAttempts &&
        canRetry &&
        (isTimeoutError(err) || err instanceof TypeError);
      if (!shouldRetry) {
        throw err;
      }
      await delay(retryDelayMs * attempt);
    }
  }

  throw lastError;
}
