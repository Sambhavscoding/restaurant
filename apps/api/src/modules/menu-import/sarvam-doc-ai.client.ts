import { unzipSync, strFromU8 } from "fflate";

export const SARVAM_DOC_AI_BASE_URL = "https://api.sarvam.ai/doc-ai/v1/job";
export const SARVAM_DOC_AI_MAX_PAGES = 20;
export const SARVAM_DOC_AI_LANGUAGE = "indic" as const;

export interface SarvamDocAiParseInput {
  fileBuffer: Buffer;
  filename: string;
  mimeType: "application/pdf" | "image/jpeg" | "image/png";
  pageCount: number;
  onHeartbeat?: () => Promise<void>;
}

export interface SarvamDocAiFailedPage {
  pageNumber: number;
  reason: string;
}

export interface SarvamDocAiParseResult {
  sarvamJobId: string;
  parseStatus: "completed" | "partially_completed";
  markdown: string;
  pagesUsed: number;
  failedPages: SarvamDocAiFailedPage[];
}

export interface SarvamDocAiClient {
  parseDocument(input: SarvamDocAiParseInput): Promise<SarvamDocAiParseResult>;
}

export class SarvamDocAiError extends Error {
  constructor(
    public readonly code:
      | "MISSING_API_KEY"
      | "INVALID_API_KEY"
      | "DOC_AI_REJECTED"
      | "DOC_AI_FAILED"
      | "DOC_AI_TIMEOUT"
      | "HTTP_ERROR"
      | "MALFORMED_RESPONSE",
    message: string,
    public readonly statusCode?: number
  ) {
    super(message);
    this.name = "SarvamDocAiError";
  }
}

export interface SarvamDocAiClientOptions {
  apiKey?: string;
  baseUrl?: string;
  pollIntervalMs?: number;
  maxPollWaitMs?: number;
  requestTimeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractFailedPages(rawStatus: Record<string, unknown>): SarvamDocAiFailedPage[] {
  const results: SarvamDocAiFailedPage[] = [];
  const candidates = [
    rawStatus.failed_pages,
    rawStatus.page_errors,
    (rawStatus.job_details as Record<string, unknown> | undefined)?.failed_pages,
    (rawStatus.job_details as Record<string, unknown> | undefined)?.page_errors,
  ];
  for (const list of candidates) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (typeof entry === "number" && Number.isInteger(entry) && entry > 0) {
        results.push({ pageNumber: entry, reason: "Page failed to parse" });
      } else if (entry && typeof entry === "object") {
        const rec = entry as Record<string, unknown>;
        const pageNum = Number(rec.page_number ?? rec.page ?? rec.pageNumber ?? 0);
        const reason =
          typeof rec.reason === "string" && rec.reason.trim()
            ? rec.reason.trim()
            : typeof rec.error === "string" && rec.error.trim()
              ? rec.error.trim()
              : "Page failed to parse";
        if (Number.isInteger(pageNum) && pageNum > 0) {
          results.push({ pageNumber: pageNum, reason });
        }
      }
    }
  }
  return results;
}

function extractPagesUsed(rawStatus: Record<string, unknown>, fallbackPages: number): number {
  const details = (rawStatus.job_details as Record<string, unknown> | undefined) ?? {};
  const rawCount =
    rawStatus.total_pages ??
    rawStatus.pages_processed ??
    details.total_pages ??
    details.pages_processed ??
    details.successful_pages;
  if (typeof rawCount === "number" && Number.isFinite(rawCount) && rawCount >= 0) {
    return Math.trunc(rawCount);
  }
  return fallbackPages;
}

const MAX_ZIP_ENTRIES = 50;
const MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES = 10 * 1024 * 1024; // 10 MiB
const ALLOWED_ZIP_ENTRY_RE = /\.(md|txt|html?)$/i;

export function extractMarkdownFromZip(zipBytes: Uint8Array): string {
  let seenEntries = 0;
  let declaredTotalBytes = 0;
  let rejectedReason: string | null = null;

  const files = unzipSync(zipBytes, {
    filter(file) {
      if (rejectedReason) return false;
      seenEntries += 1;
      if (seenEntries > MAX_ZIP_ENTRIES) {
        rejectedReason = `Archive contains more than ${MAX_ZIP_ENTRIES} entries.`;
        return false;
      }
      const name = file.name;
      const segments = name.split("/");
      if (
        name.startsWith("/") ||
        name.includes("\\") ||
        name.includes("\0") ||
        segments.some((seg) => seg === "..")
      ) {
        rejectedReason = "Archive entry contains disallowed path characters.";
        return false;
      }
      if (!ALLOWED_ZIP_ENTRY_RE.test(name)) {
        return false;
      }
      const originalSize = typeof file.originalSize === "number" ? file.originalSize : 0;
      if (originalSize < 0) {
        rejectedReason = "Archive entry has invalid declared size.";
        return false;
      }
      declaredTotalBytes += originalSize;
      if (declaredTotalBytes > MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES) {
        rejectedReason = "Archive uncompressed size exceeds 10 MiB limit.";
        return false;
      }
      return true;
    },
  });

  if (rejectedReason) {
    throw new SarvamDocAiError("MALFORMED_RESPONSE", rejectedReason);
  }

  let actualTotalBytes = 0;
  for (const content of Object.values(files)) {
    actualTotalBytes += content.byteLength;
    if (actualTotalBytes > MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES) {
      throw new SarvamDocAiError(
        "MALFORMED_RESPONSE",
        "Archive uncompressed size exceeds 10 MiB limit."
      );
    }
  }

  const mdEntries = Object.entries(files)
    .filter(([name]) => name.toLowerCase().endsWith(".md"))
    .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));

  if (mdEntries.length === 0) {
    // Fallback to .txt or .html if Sarvam returned a single non-.md text file
    const fallbackEntries = Object.entries(files)
      .filter(([name]) => /\.(txt|html?)$/i.test(name))
      .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));
    if (fallbackEntries.length === 0) {
      throw new SarvamDocAiError(
        "MALFORMED_RESPONSE",
        "Sarvam Document AI archive did not contain any markdown output."
      );
    }
    return fallbackEntries
      .map(([, content]) => strFromU8(content).trim())
      .filter(Boolean)
      .join("\n\n---\n\n");
  }

  return mdEntries
    .map(([, content]) => strFromU8(content).trim())
    .filter(Boolean)
    .join("\n\n---\n\n");
}

export function createSarvamDocAiClient(
  options: SarvamDocAiClientOptions = {}
): SarvamDocAiClient {
  const baseUrl = (options.baseUrl ?? SARVAM_DOC_AI_BASE_URL).replace(/\/+$/, "");
  const pollIntervalMs = options.pollIntervalMs ?? 2_000;
  const maxPollWaitMs = options.maxPollWaitMs ?? 120_000;
  const requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const sleepImpl = options.sleepImpl ?? defaultSleep;

  async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
    try {
      return await fetchImpl(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async parseDocument(input: SarvamDocAiParseInput): Promise<SarvamDocAiParseResult> {
      const apiKey = (options.apiKey ?? process.env.SARVAM_API_KEY ?? "").trim();
      if (!apiKey) {
        throw new SarvamDocAiError(
          "MISSING_API_KEY",
          "SARVAM_API_KEY is not configured in the server environment."
        );
      }

      const form = new FormData();
      const blob = new Blob([new Uint8Array(input.fileBuffer)], { type: input.mimeType });
      form.append("file", blob, input.filename);
      form.append("language", SARVAM_DOC_AI_LANGUAGE);
      form.append("output_format", "md");

      const submitRes = await fetchWithTimeout(`${baseUrl}/parse`, {
        method: "POST",
        headers: {
          "api-subscription-key": apiKey,
        },
        body: form,
      });

      if (submitRes.status === 403 || submitRes.status === 401) {
        throw new SarvamDocAiError(
          "INVALID_API_KEY",
          `Sarvam Document AI rejected API key (HTTP ${submitRes.status}).`,
          submitRes.status
        );
      }
      if (!submitRes.ok) {
        throw new SarvamDocAiError(
          "HTTP_ERROR",
          `Sarvam Document AI parse submission failed with HTTP ${submitRes.status}.`,
          submitRes.status
        );
      }

      const submitJson = (await submitRes.json().catch(() => null)) as Record<
        string,
        unknown
      > | null;
      const sarvamJobId =
        typeof submitJson?.job_id === "string" && submitJson.job_id.trim()
          ? submitJson.job_id.trim()
          : "";
      if (!sarvamJobId) {
        throw new SarvamDocAiError(
          "MALFORMED_RESPONSE",
          "Sarvam Document AI did not return a job_id."
        );
      }

      const deadline = Date.now() + maxPollWaitMs;
      let terminalStatus: Record<string, unknown> | null = null;
      let parseState = "";

      while (Date.now() < deadline) {
        if (input.onHeartbeat) {
          await input.onHeartbeat();
        }
        const statusRes = await fetchWithTimeout(
          `${baseUrl}/${encodeURIComponent(sarvamJobId)}/status`,
          {
            method: "GET",
            headers: {
              "api-subscription-key": apiKey,
            },
          }
        );

        if (!statusRes.ok) {
          throw new SarvamDocAiError(
            "HTTP_ERROR",
            `Sarvam Document AI status check failed with HTTP ${statusRes.status}.`,
            statusRes.status
          );
        }

        const statusJson = (await statusRes.json().catch(() => null)) as Record<
          string,
          unknown
        > | null;
        if (!statusJson) {
          throw new SarvamDocAiError(
            "MALFORMED_RESPONSE",
            "Sarvam Document AI returned invalid status JSON."
          );
        }

        const stateRaw = String(statusJson.job_state ?? statusJson.status ?? "")
          .trim()
          .toLowerCase();
        if (
          stateRaw === "completed" ||
          stateRaw === "partially_completed" ||
          stateRaw === "failed" ||
          stateRaw === "rejected"
        ) {
          terminalStatus = statusJson;
          parseState = stateRaw;
          break;
        }

        await sleepImpl(pollIntervalMs);
      }

      if (!terminalStatus) {
        throw new SarvamDocAiError(
          "DOC_AI_TIMEOUT",
          "Sarvam Document AI parse job timed out before reaching a terminal status."
        );
      }

      if (parseState === "rejected") {
        const reason =
          typeof terminalStatus.error_message === "string" && terminalStatus.error_message.trim()
            ? terminalStatus.error_message.trim()
            : typeof terminalStatus.message === "string" && terminalStatus.message.trim()
              ? terminalStatus.message.trim()
              : "Document was rejected by Sarvam Document AI.";
        throw new SarvamDocAiError("DOC_AI_REJECTED", reason);
      }

      if (parseState === "failed") {
        const reason =
          typeof terminalStatus.error_message === "string" && terminalStatus.error_message.trim()
            ? terminalStatus.error_message.trim()
            : "Sarvam Document AI failed to parse the document.";
        throw new SarvamDocAiError("DOC_AI_FAILED", reason);
      }

      const downloadUrlRes = await fetchWithTimeout(
        `${baseUrl}/${encodeURIComponent(sarvamJobId)}/download-url`,
        {
          method: "GET",
          headers: {
            "api-subscription-key": apiKey,
          },
        }
      );

      if (!downloadUrlRes.ok) {
        throw new SarvamDocAiError(
          "HTTP_ERROR",
          `Sarvam Document AI download-url failed with HTTP ${downloadUrlRes.status}.`,
          downloadUrlRes.status
        );
      }

      const downloadUrlJson = (await downloadUrlRes.json().catch(() => null)) as Record<
        string,
        unknown
      > | null;
      const rawUrl = downloadUrlJson?.url ?? downloadUrlJson?.download_url;
      const downloadUrl =
        typeof rawUrl === "string" && rawUrl.trim() ? rawUrl.trim() : "";
      if (!downloadUrl) {
        throw new SarvamDocAiError(
          "MALFORMED_RESPONSE",
          "Sarvam Document AI did not return a download URL."
        );
      }

      const downloadMethod =
        typeof downloadUrlJson?.method === "string" && downloadUrlJson.method.trim()
          ? downloadUrlJson.method.trim().toUpperCase()
          : "GET";
      const downloadHeaders: Record<string, string> = {};
      if (downloadUrlJson?.headers && typeof downloadUrlJson.headers === "object") {
        for (const [k, v] of Object.entries(
          downloadUrlJson.headers as Record<string, unknown>
        )) {
          if (typeof v === "string") {
            downloadHeaders[k] = v;
          }
        }
      }

      const zipRes = await fetchWithTimeout(downloadUrl, {
        method: downloadMethod,
        ...(Object.keys(downloadHeaders).length > 0 ? { headers: downloadHeaders } : {}),
      });
      if (!zipRes.ok) {
        throw new SarvamDocAiError(
          "HTTP_ERROR",
          `Failed to download Sarvam Document AI output archive (HTTP ${zipRes.status}).`,
          zipRes.status
        );
      }

      const zipBytes = new Uint8Array(await zipRes.arrayBuffer());
      const markdown = extractMarkdownFromZip(zipBytes);
      const failedPages = extractFailedPages(terminalStatus);
      const pagesUsed = extractPagesUsed(terminalStatus, input.pageCount);

      return {
        sarvamJobId,
        parseStatus: parseState as "completed" | "partially_completed",
        markdown,
        pagesUsed,
        failedPages,
      };
    },
  };
}
