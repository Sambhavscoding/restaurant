import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Pool } from "pg";
import { PDFDocument } from "pdf-lib";
import type {
  MenuImportBatchError,
  MenuImportDraftItem,
  MenuImportFailedPage,
  MenuImportJobDto,
  MenuImportJobStatus,
  MenuImportPublishSummary,
  MenuImportReviewDraftItem,
  PublishMenuImportRequest,
  PublishMenuImportResponse,
} from "@restaurant/shared";
import { withTenantTransaction } from "../../db/tenant-context.js";
import type { MenuService } from "../menu/menu.service.js";
import {
  SARVAM_DOC_AI_MAX_PAGES,
  type SarvamDocAiClient,
  SarvamDocAiError,
} from "./sarvam-doc-ai.client.js";
import {
  findMissingParsedDishLines,
  structureMenuMarkdown,
  type StructuringChatSender,
} from "./menu-import.structurer.js";

export const MENU_IMPORT_MAX_FILE_BYTES = 20 * 1024 * 1024; // 20 MiB
export const MENU_IMPORT_DEFAULT_DAILY_CAP = 10;
export const MENU_IMPORT_DEFAULT_STALE_HEARTBEAT_MS = 5 * 60 * 1000; // 5 minutes

export type AllowedImportMimeType = "application/pdf" | "image/jpeg" | "image/png";

export class MenuImportServiceError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
    this.name = "MenuImportServiceError";
  }
}

interface MenuImportJobRow {
  id: string;
  restaurant_id: string;
  created_by_staff_id: string | null;
  status: MenuImportJobStatus;
  source_filename: string;
  mime_type: AllowedImportMimeType;
  file_size_bytes: number;
  page_count: number;
  pages_used: number;
  tokens_used: number;
  sarvam_doc_job_id: string | null;
  parse_status: "completed" | "partially_completed" | "failed" | "rejected" | null;
  failed_pages: MenuImportFailedPage[];
  parsed_markdown: string | null;
  batches_total: number;
  batches_failed: number;
  batch_errors: MenuImportBatchError[];
  extracted_items: MenuImportDraftItem[];
  review_draft_items: MenuImportReviewDraftItem[] | null;
  review_draft_updated_at: Date | null;
  published_summary: MenuImportPublishSummary | null;
  error_message: string | null;
  heartbeat_at: Date;
  started_at: Date | null;
  completed_at: Date | null;
  published_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

function mapJobRow(row: MenuImportJobRow): MenuImportJobDto {
  const extractedItems = Array.isArray(row.extracted_items) ? row.extracted_items : [];
  const { parsedDishCount, missingSourceLines } = findMissingParsedDishLines(
    row.parsed_markdown,
    extractedItems
  );
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    createdByStaffId: row.created_by_staff_id,
    status: row.status,
    sourceFilename: row.source_filename,
    mimeType: row.mime_type,
    fileSizeBytes: row.file_size_bytes,
    pageCount: row.page_count,
    pagesUsed: row.pages_used,
    tokensUsed: row.tokens_used,
    parseStatus: row.parse_status,
    failedPages: Array.isArray(row.failed_pages) ? row.failed_pages : [],
    hasParsedMarkdown: typeof row.parsed_markdown === "string" && row.parsed_markdown.length > 0,
    parsedDishCount,
    missingSourceLines,
    batchesTotal: row.batches_total,
    batchesFailed: row.batches_failed,
    batchErrors: Array.isArray(row.batch_errors) ? row.batch_errors : [],
    extractedItems,
    reviewDraftItems: Array.isArray(row.review_draft_items) ? row.review_draft_items : null,
    reviewDraftUpdatedAt: row.review_draft_updated_at
      ? new Date(row.review_draft_updated_at).toISOString()
      : null,
    publishedSummary: row.published_summary ?? null,
    errorMessage: row.error_message,
    heartbeatAt: new Date(row.heartbeat_at).toISOString(),
    startedAt: row.started_at ? new Date(row.started_at).toISOString() : null,
    completedAt: row.completed_at ? new Date(row.completed_at).toISOString() : null,
    publishedAt: row.published_at ? new Date(row.published_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

const JOB_SELECT_COLUMNS = `
  id, restaurant_id, created_by_staff_id, status, source_filename, mime_type,
  file_size_bytes, page_count, pages_used, tokens_used, sarvam_doc_job_id,
  parse_status, failed_pages, parsed_markdown, batches_total, batches_failed,
  batch_errors, extracted_items, review_draft_items, review_draft_updated_at, published_summary, error_message,
  heartbeat_at, started_at, completed_at, published_at, created_at, updated_at
`;

/**
 * Detects file type strictly by magic bytes, ignoring client-supplied MIME type or extension.
 */
export function detectMenuFileMimeType(buffer: Buffer): AllowedImportMimeType | null {
  if (buffer.length >= 5 && buffer.subarray(0, 5).toString("ascii") === "%PDF-") {
    return "application/pdf";
  }
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    return "image/jpeg";
  }
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return "image/png";
  }
  return null;
}

export async function inspectMenuUploadFile(
  buffer: Buffer,
  maxFileBytes = MENU_IMPORT_MAX_FILE_BYTES
): Promise<{ mimeType: AllowedImportMimeType; pageCount: number }> {
  if (buffer.length === 0) {
    throw new MenuImportServiceError("EMPTY_FILE", "Uploaded file is empty.", 400);
  }
  if (buffer.length > maxFileBytes) {
    throw new MenuImportServiceError(
      "FILE_TOO_LARGE",
      `Menu file exceeds the maximum size of ${Math.round(maxFileBytes / (1024 * 1024))} MiB.`,
      400
    );
  }

  const mimeType = detectMenuFileMimeType(buffer);
  if (!mimeType) {
    throw new MenuImportServiceError(
      "INVALID_FILE_TYPE",
      "Unsupported file content. Please upload a valid PDF, JPG, or PNG file.",
      400
    );
  }

  if (mimeType === "application/pdf") {
    let pdfDoc: PDFDocument;
    try {
      pdfDoc = await PDFDocument.load(buffer, { ignoreEncryption: true });
    } catch {
      throw new MenuImportServiceError(
        "INVALID_PDF",
        "Could not read the uploaded PDF file.",
        400
      );
    }
    const pageCount = pdfDoc.getPageCount();
    if (pageCount < 1) {
      throw new MenuImportServiceError("INVALID_PDF", "PDF has no pages.", 400);
    }
    if (pageCount > SARVAM_DOC_AI_MAX_PAGES) {
      throw new MenuImportServiceError(
        "PAGE_LIMIT_EXCEEDED",
        `PDF has ${pageCount} pages, which exceeds the ${SARVAM_DOC_AI_MAX_PAGES}-page limit. Please upload a file with ${SARVAM_DOC_AI_MAX_PAGES} pages or fewer.`,
        400
      );
    }
    return { mimeType, pageCount };
  }

  return { mimeType, pageCount: 1 };
}

export interface MenuImportServiceOptions {
  dailyImportCap?: number;
  maxFileBytes?: number;
  staleHeartbeatMs?: number;
  logger?: Pick<Console, "info" | "warn">;
}

export class MenuImportService {
  private readonly dailyImportCap: number;
  private readonly maxFileBytes: number;
  private readonly staleHeartbeatMs: number;
  private readonly logger: Pick<Console, "info" | "warn">;
  private readonly activeTasks = new Map<string, Promise<void>>();

  constructor(
    private readonly pool: Pick<Pool, "connect" | "query">,
    private readonly menuService: MenuService,
    private readonly docAiClient: SarvamDocAiClient,
    private readonly sendStructuringChat: StructuringChatSender,
    options: MenuImportServiceOptions = {}
  ) {
    this.dailyImportCap = options.dailyImportCap ?? MENU_IMPORT_DEFAULT_DAILY_CAP;
    this.maxFileBytes = options.maxFileBytes ?? MENU_IMPORT_MAX_FILE_BYTES;
    this.staleHeartbeatMs =
      options.staleHeartbeatMs ?? MENU_IMPORT_DEFAULT_STALE_HEARTBEAT_MS;
    this.logger = options.logger ?? console;
  }

  /**
   * Exposed for deterministic tests that want to await the background job completion.
   */
  async waitForJob(jobId: string): Promise<void> {
    const task = this.activeTasks.get(jobId);
    if (task) {
      await task;
    }
  }

  private async failStaleJobsForTenant(restaurantId: string): Promise<void> {
    const cutoff = new Date(Date.now() - this.staleHeartbeatMs);
    await withTenantTransaction(this.pool, restaurantId, async (client) => {
      await client.query(
        `UPDATE menu_import_jobs
         SET status = 'failed',
             error_message = COALESCE(
               error_message,
               'Import job timed out (stale heartbeat). Retry structuring if text was parsed, or re-upload.'
             ),
             completed_at = COALESCE(completed_at, now()),
             updated_at = now()
         WHERE status IN ('queued', 'parsing', 'structuring')
           AND heartbeat_at < $1`,
        [cutoff]
      );
    });
  }

  async listJobs(restaurantId: string): Promise<MenuImportJobDto[]> {
    await this.failStaleJobsForTenant(restaurantId);
    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const res = await client.query<MenuImportJobRow>(
        `SELECT ${JOB_SELECT_COLUMNS}
         FROM menu_import_jobs
         ORDER BY created_at DESC
         LIMIT 20`
      );
      return res.rows.map(mapJobRow);
    });
  }

  async getJob(restaurantId: string, jobId: string): Promise<MenuImportJobDto> {
    await this.failStaleJobsForTenant(restaurantId);
    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const res = await client.query<MenuImportJobRow>(
        `SELECT ${JOB_SELECT_COLUMNS}
         FROM menu_import_jobs
         WHERE id = $1`,
        [jobId]
      );
      if (!res.rows[0]) {
        throw new MenuImportServiceError("IMPORT_JOB_NOT_FOUND", "Import job not found.", 404);
      }
      return mapJobRow(res.rows[0]);
    });
  }

  async startImport(
    restaurantId: string,
    staffId: string,
    file: { buffer: Buffer; originalname: string }
  ): Promise<MenuImportJobDto> {
    const { mimeType, pageCount } = await inspectMenuUploadFile(file.buffer, this.maxFileBytes);
    const safeFilename = path.basename(file.originalname || "menu").slice(0, 180) || "menu";

    const job = await withTenantTransaction(this.pool, restaurantId, async (client) => {
      const countRes = await client.query<{ count: string }>(
        `SELECT count(*)::text AS count
         FROM menu_import_jobs
         WHERE created_at >= date_trunc('day', now())`
      );
      const todayCount = Number(countRes.rows[0]?.count ?? "0");
      if (todayCount >= this.dailyImportCap) {
        throw new MenuImportServiceError(
          "DAILY_IMPORT_LIMIT_EXCEEDED",
          `Daily menu import limit (${this.dailyImportCap} per day) reached for this restaurant.`,
          429
        );
      }

      const inserted = await client.query<MenuImportJobRow>(
        `INSERT INTO menu_import_jobs (
           restaurant_id, created_by_staff_id, status, source_filename,
           mime_type, file_size_bytes, page_count, heartbeat_at
         )
         VALUES ($1, $2, 'queued', $3, $4, $5, $6, now())
         RETURNING ${JOB_SELECT_COLUMNS}`,
        [restaurantId, staffId, safeFilename, mimeType, file.buffer.length, pageCount]
      );
      return mapJobRow(inserted.rows[0]);
    });

    // Persist to a temporary file for the async parse step; deleted in finally.
    const tempPath = path.join(
      os.tmpdir(),
      `menu-import-${job.id}-${crypto.randomBytes(6).toString("hex")}`
    );
    await fs.writeFile(tempPath, file.buffer);

    const task = this.runParseAndStructureJob(
      restaurantId,
      job.id,
      tempPath,
      safeFilename,
      mimeType,
      pageCount
    ).finally(() => {
      this.activeTasks.delete(job.id);
    });
    this.activeTasks.set(job.id, task);

    return job;
  }

  async retryImportJob(
    restaurantId: string,
    jobId: string
  ): Promise<MenuImportJobDto> {
    await this.failStaleJobsForTenant(restaurantId);

    const row = await withTenantTransaction(this.pool, restaurantId, async (client) => {
      const res = await client.query<MenuImportJobRow>(
        `SELECT ${JOB_SELECT_COLUMNS}
         FROM menu_import_jobs
         WHERE id = $1
         FOR UPDATE`,
        [jobId]
      );
      const job = res.rows[0];
      if (!job) {
        throw new MenuImportServiceError("IMPORT_JOB_NOT_FOUND", "Import job not found.", 404);
      }
      if (job.status !== "failed") {
        throw new MenuImportServiceError(
          "JOB_NOT_RETRYABLE",
          `Only failed import jobs can be retried (current status: ${job.status}).`,
          409
        );
      }
      if (!job.parsed_markdown || !job.parsed_markdown.trim()) {
        throw new MenuImportServiceError(
          "REUPLOAD_REQUIRED",
          "Document parsing did not produce text. Please upload the menu file again.",
          400
        );
      }

      const updated = await client.query<MenuImportJobRow>(
        `UPDATE menu_import_jobs
         SET status = 'structuring',
             batches_total = 0,
             batches_failed = 0,
             batch_errors = '[]'::jsonb,
             extracted_items = '[]'::jsonb,
             error_message = NULL,
             completed_at = NULL,
             heartbeat_at = now(),
             updated_at = now()
         WHERE id = $1
         RETURNING ${JOB_SELECT_COLUMNS}`,
        [jobId]
      );
      return updated.rows[0];
    });

    const task = this.runStructuringOnly(
      restaurantId,
      row.id,
      row.parsed_markdown!,
      row.pages_used
    ).finally(() => {
      this.activeTasks.delete(row.id);
    });
    this.activeTasks.set(row.id, task);

    return mapJobRow(row);
  }

  async saveReviewDraft(
    restaurantId: string,
    jobId: string,
    items: MenuImportReviewDraftItem[]
  ): Promise<MenuImportJobDto> {
    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const res = await client.query<MenuImportJobRow>(
        `SELECT ${JOB_SELECT_COLUMNS}
         FROM menu_import_jobs
         WHERE id = $1
         FOR UPDATE`,
        [jobId]
      );
      const job = res.rows[0];
      if (!job) {
        throw new MenuImportServiceError("IMPORT_JOB_NOT_FOUND", "Import job not found.", 404);
      }
      if (job.status !== "ready_for_review") {
        throw new MenuImportServiceError(
          "JOB_NOT_EDITABLE",
          `Review drafts can only be saved while ready for review (current status: ${job.status}).`,
          409
        );
      }

      const updated = await client.query<MenuImportJobRow>(
        `UPDATE menu_import_jobs
         SET review_draft_items = $2::jsonb,
             review_draft_updated_at = now(),
             updated_at = now()
         WHERE id = $1
         RETURNING ${JOB_SELECT_COLUMNS}`,
        [jobId, JSON.stringify(items)]
      );
      return mapJobRow(updated.rows[0]);
    });
  }

  async publishImportJob(
    restaurantId: string,
    staffId: string,
    jobId: string,
    input: PublishMenuImportRequest
  ): Promise<PublishMenuImportResponse> {
    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const res = await client.query<MenuImportJobRow>(
        `SELECT ${JOB_SELECT_COLUMNS}
         FROM menu_import_jobs
         WHERE id = $1
         FOR UPDATE`,
        [jobId]
      );
      const job = res.rows[0];
      if (!job) {
        throw new MenuImportServiceError("IMPORT_JOB_NOT_FOUND", "Import job not found.", 404);
      }
      if (job.status === "published") {
        throw new MenuImportServiceError(
          "ALREADY_PUBLISHED",
          "This menu import job has already been published.",
          409
        );
      }
      if (job.status !== "ready_for_review") {
        throw new MenuImportServiceError(
          "JOB_NOT_READY",
          `Import job is not ready for publishing (current status: ${job.status}).`,
          409
        );
      }
      if (job.batches_failed > 0 && !input.acceptPartialImport) {
        throw new MenuImportServiceError(
          "PARTIAL_IMPORT_CONFIRMATION_REQUIRED",
          `${job.batches_failed} batch(es) failed during extraction. Explicitly accept partial import to publish.`,
          400
        );
      }

      const summary = await this.menuService.publishMenuImportInClient(
        client,
        restaurantId,
        staffId,
        input.items ?? []
      );

      const updated = await client.query<MenuImportJobRow>(
        `UPDATE menu_import_jobs
         SET status = 'published',
             published_summary = $2::jsonb,
             published_at = now(),
             updated_at = now()
         WHERE id = $1
         RETURNING ${JOB_SELECT_COLUMNS}`,
        [jobId, JSON.stringify(summary)]
      );

      return {
        job: mapJobRow(updated.rows[0]),
        summary,
      };
    });
  }

  private async touchHeartbeat(restaurantId: string, jobId: string): Promise<void> {
    await withTenantTransaction(this.pool, restaurantId, async (client) => {
      await client.query(
        `UPDATE menu_import_jobs SET heartbeat_at = now(), updated_at = now() WHERE id = $1`,
        [jobId]
      );
    });
  }

  private async runParseAndStructureJob(
    restaurantId: string,
    jobId: string,
    tempFilePath: string,
    filename: string,
    mimeType: AllowedImportMimeType,
    pageCount: number
  ): Promise<void> {
    let pagesUsed = 0;
    try {
      await withTenantTransaction(this.pool, restaurantId, async (client) => {
        await client.query(
          `UPDATE menu_import_jobs
           SET status = 'parsing',
               started_at = now(),
               heartbeat_at = now(),
               updated_at = now()
           WHERE id = $1`,
          [jobId]
        );
      });

      const fileBuffer = await fs.readFile(tempFilePath);
      const parseResult = await this.docAiClient.parseDocument({
        fileBuffer,
        filename,
        mimeType,
        pageCount,
        onHeartbeat: () => this.touchHeartbeat(restaurantId, jobId),
      });

      pagesUsed = parseResult.pagesUsed;

      await withTenantTransaction(this.pool, restaurantId, async (client) => {
        await client.query(
          `UPDATE menu_import_jobs
           SET status = 'structuring',
               sarvam_doc_job_id = $2,
               parse_status = $3,
               failed_pages = $4::jsonb,
               pages_used = $5,
               parsed_markdown = $6,
               heartbeat_at = now(),
               updated_at = now()
           WHERE id = $1`,
          [
            jobId,
            parseResult.sarvamJobId,
            parseResult.parseStatus,
            JSON.stringify(parseResult.failedPages),
            pagesUsed,
            parseResult.markdown,
          ]
        );
      });

      // Delete uploaded temp file as soon as parsing completes
      await fs.unlink(tempFilePath).catch(() => undefined);

      await this.runStructuringOnly(restaurantId, jobId, parseResult.markdown, pagesUsed);
    } catch (err) {
      const parseStatus =
        err instanceof SarvamDocAiError && err.code === "DOC_AI_REJECTED"
          ? "rejected"
          : "failed";
      const message =
        err instanceof Error
          ? `${err.message} Please upload the menu file again.`
          : "Document parsing failed. Please upload the menu file again.";

      await withTenantTransaction(this.pool, restaurantId, async (client) => {
        await client.query(
          `UPDATE menu_import_jobs
           SET status = 'failed',
               parse_status = COALESCE(parse_status, $2),
               error_message = $3,
               completed_at = now(),
               heartbeat_at = now(),
               updated_at = now()
           WHERE id = $1`,
          [jobId, parseStatus, message]
        );
      });

      this.logger.warn(
        `[menu-import] jobId=${jobId} restaurantId=${restaurantId} status=failed pagesUsed=${pagesUsed} tokensUsed=0`
      );
    } finally {
      await fs.unlink(tempFilePath).catch(() => undefined);
    }
  }

  private async runStructuringOnly(
    restaurantId: string,
    jobId: string,
    parsedMarkdown: string,
    pagesUsed: number
  ): Promise<void> {
    try {
      const result = await structureMenuMarkdown(
        parsedMarkdown,
        this.sendStructuringChat,
        () => this.touchHeartbeat(restaurantId, jobId)
      );

      const allFailed = result.batchesTotal > 0 && result.items.length === 0;
      const nextStatus: MenuImportJobStatus = allFailed ? "failed" : "ready_for_review";
      const errorMessage = allFailed
        ? "All menu structuring batches failed. You can retry structuring."
        : result.batchesFailed > 0
          ? `${result.batchesFailed} of ${result.batchesTotal} batch(es) failed during structuring.`
          : null;

      await withTenantTransaction(this.pool, restaurantId, async (client) => {
        await client.query(
          `UPDATE menu_import_jobs
           SET status = $2,
               tokens_used = tokens_used + $3,
               batches_total = $4,
               batches_failed = $5,
               batch_errors = $6::jsonb,
               extracted_items = $7::jsonb,
               error_message = $8,
               completed_at = now(),
               heartbeat_at = now(),
               updated_at = now()
           WHERE id = $1`,
          [
            jobId,
            nextStatus,
            result.tokensUsed,
            result.batchesTotal,
            result.batchesFailed,
            JSON.stringify(result.batchErrors),
            JSON.stringify(result.items),
            errorMessage,
          ]
        );
      });

      this.logger.info(
        `[menu-import] jobId=${jobId} restaurantId=${restaurantId} status=${nextStatus} pagesUsed=${pagesUsed} tokensUsed=${result.tokensUsed}`
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to structure parsed menu text.";
      await withTenantTransaction(this.pool, restaurantId, async (client) => {
        await client.query(
          `UPDATE menu_import_jobs
           SET status = 'failed',
               error_message = $2,
               completed_at = now(),
               heartbeat_at = now(),
               updated_at = now()
           WHERE id = $1`,
          [jobId, message]
        );
      });

      this.logger.warn(
        `[menu-import] jobId=${jobId} restaurantId=${restaurantId} status=failed pagesUsed=${pagesUsed} tokensUsed=0`
      );
    }
  }
}
