import { expect, type Page } from "@playwright/test";

export interface PageErrorGuard {
  allowingStatuses: (statuses: number[], fn: () => Promise<void>) => Promise<void>;
  allowingOffline: (fn: () => Promise<void>) => Promise<void>;
  assertNoUnexpectedErrors: () => void;
}

/**
 * Attaches listeners to fail the test on unexpected console errors, page errors,
 * failed network requests, or >= 400 HTTP responses outside explicit refusal windows.
 */
export function attachPageErrorGuard(page: Page): PageErrorGuard {
  const unexpectedErrors: string[] = [];
  let allowedStatuses = new Set<number>();
  let allowOffline = false;

  page.on("pageerror", (err) => {
    unexpectedErrors.push(`pageerror: ${err.message}`);
  });

  page.on("requestfailed", (req) => {
    const failure = req.failure()?.errorText ?? "unknown";
    // Ignore benign navigation cancellations
    if (failure === "net::ERR_ABORTED") return;
    if (allowOffline && failure === "net::ERR_INTERNET_DISCONNECTED") return;
    unexpectedErrors.push(`requestfailed: ${req.method()} ${req.url()} (${failure})`);
  });

  page.on("response", (res) => {
    const status = res.status();
    if (status >= 400 && !allowedStatuses.has(status)) {
      unexpectedErrors.push(`http ${status}: ${res.request().method()} ${res.url()}`);
    }
  });

  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const text = msg.text();
    // Chromium logs a generic console error for expected 4xx fetch responses during refusal checks
    if (
      allowedStatuses.size > 0 &&
      text.includes("Failed to load resource: the server responded with a status of")
    ) {
      return;
    }
    if (allowOffline && text.includes("net::ERR_INTERNET_DISCONNECTED")) {
      return;
    }
    unexpectedErrors.push(`console.error: ${text}`);
  });

  return {
    async allowingStatuses(statuses: number[], fn: () => Promise<void>): Promise<void> {
      const prev = allowedStatuses;
      allowedStatuses = new Set([...prev, ...statuses]);
      try {
        await fn();
      } finally {
        allowedStatuses = prev;
      }
    },
    async allowingOffline(fn: () => Promise<void>): Promise<void> {
      const prev = allowOffline;
      allowOffline = true;
      try {
        await fn();
      } finally {
        allowOffline = prev;
      }
    },
    assertNoUnexpectedErrors(): void {
      expect(unexpectedErrors, "Unexpected console/network errors").toEqual([]);
    },
  };
}
