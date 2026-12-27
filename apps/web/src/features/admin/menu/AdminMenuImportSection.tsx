"use client";

import { apiFetch } from "@/lib/api-fetch";

import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import {
  API_PATHS,
  hasLikelyNonVegName,
  normalizeMenuMatchKey,
  stripPieceCountSuffix,
  type DietaryTag,
  type MenuCategoryDto,
  type MenuImportDraftItem,
  type MenuImportJobDto,
  type MenuImportReviewDraftItem,
  type MenuItemDto,
  type PublishMenuImportResponse,
} from "@restaurant/shared";

interface EditableImportRow extends MenuImportDraftItem {
  priceInput: string;
  prepInput: string;
  allergensInput: string;
  aliasesInput: string;
  dietaryConfirmed: boolean;
  allowNonVegNameOverride: boolean;
  targetItemId?: string;
}

interface AdminMenuImportSectionProps {
  categories: MenuCategoryDto[];
  existingItems: MenuItemDto[];
  onPublished: () => Promise<void>;
}

function normalizeKey(value: string): string {
  return normalizeMenuMatchKey(value);
}

function splitCsv(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function toEditableRow(item: MenuImportDraftItem | MenuImportReviewDraftItem): EditableImportRow {
  const draft = item as MenuImportReviewDraftItem;
  const hasNonVegConflict =
    item.dietaryTag === "veg" && hasLikelyNonVegName(item.nameEn, item.categoryName);
  return {
    ...item,
    priceInput:
      typeof draft.priceInput === "string"
        ? draft.priceInput
        : item.priceRupees !== null
          ? String(item.priceRupees)
          : "",
    prepInput:
      typeof draft.prepInput === "string"
        ? draft.prepInput
        : item.prepMinutes !== null
          ? String(item.prepMinutes)
          : "",
    allergensInput: item.allergenTags.join(", "),
    aliasesInput: item.searchAliases.join(", "),
    dietaryConfirmed:
      typeof draft.dietaryConfirmed === "boolean"
        ? draft.dietaryConfirmed
        : item.dietaryTag !== null && !hasNonVegConflict,
    allowNonVegNameOverride: draft.allowNonVegNameOverride ?? false,
    ...(draft.targetItemId ? { targetItemId: draft.targetItemId } : {}),
  };
}

function toReviewDraftPayload(rows: EditableImportRow[]): MenuImportReviewDraftItem[] {
  return rows.map((row) => {
    const parsedPrice = row.priceInput.trim() === "" ? null : Number(row.priceInput);
    const parsedPrep = row.prepInput.trim() === "" ? null : Number(row.prepInput);
    return {
      draftId: row.draftId,
      categoryName: row.categoryName,
      nameEn: row.nameEn,
      nameHi: row.nameHi ?? null,
      nameBn: row.nameBn ?? null,
      priceRupees: parsedPrice !== null && Number.isFinite(parsedPrice) && parsedPrice >= 0 ? parsedPrice : null,
      prepMinutes:
        parsedPrep !== null && Number.isInteger(parsedPrep) && parsedPrep >= 0 ? parsedPrep : null,
      dietaryTag: row.dietaryTag,
      descriptionEn: row.descriptionEn ?? null,
      descriptionHi: row.descriptionHi ?? null,
      descriptionBn: row.descriptionBn ?? null,
      descriptionIsAi: row.descriptionIsAi,
      allergenTags: splitCsv(row.allergensInput),
      searchAliases: splitCsv(row.aliasesInput),
      sourceLine: row.sourceLine,
      batchIndex: row.batchIndex,
      priceInput: row.priceInput,
      prepInput: row.prepInput,
      dietaryConfirmed: row.dietaryConfirmed,
      allowNonVegNameOverride: row.allowNonVegNameOverride,
      ...(row.targetItemId ? { targetItemId: row.targetItemId } : {}),
    };
  });
}

export function AdminMenuImportSection({
  categories,
  existingItems,
  onPublished,
}: AdminMenuImportSectionProps) {
  const [job, setJob] = useState<MenuImportJobDto | null>(null);
  const [rows, setRows] = useState<EditableImportRow[]>([]);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [acceptPartialImport, setAcceptPartialImport] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [draftStatus, setDraftStatus] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const draftDirtyRef = useRef(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveSeqRef = useRef(0);

  const hydrateReviewRows = useCallback((targetJob: MenuImportJobDto) => {
    const sourceItems = targetJob.reviewDraftItems ?? targetJob.extractedItems;
    draftDirtyRef.current = false;
    setRows(sourceItems.map(toEditableRow));
    setDraftStatus(targetJob.reviewDraftItems ? "saved" : "idle");
  }, []);

  const persistDraft = useCallback(
    async (jobId: string, nextRows: EditableImportRow[]) => {
      const seq = ++saveSeqRef.current;
      setDraftStatus("saving");
      try {
        const res = await apiFetch(`${API_PATHS.ADMIN_MENU_IMPORTS}/${jobId}/draft`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            "X-Requested-With": "fetch",
          },
          credentials: "include",
          body: JSON.stringify({ items: toReviewDraftPayload(nextRows) }),
        });
        if (!res.ok) {
          throw new Error("Draft save failed");
        }
        if (seq === saveSeqRef.current) {
          setDraftStatus("saved");
          draftDirtyRef.current = false;
        }
      } catch {
        if (seq === saveSeqRef.current) {
          setDraftStatus("failed");
        }
      }
    },
    []
  );

  useEffect(() => {
    if (!job || job.status !== "ready_for_review" || !draftDirtyRef.current) {
      return;
    }
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
    }
    const jobId = job.id;
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      void persistDraft(jobId, rows);
    }, 1000);
    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [rows, job, persistDraft]);

  const loadLatestJob = useCallback(async () => {
    try {
      const res = await apiFetch(API_PATHS.ADMIN_MENU_IMPORTS, {
        credentials: "include",
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = await res.json();
      const jobs = (data.jobs ?? []) as MenuImportJobDto[];
      if (jobs.length > 0) {
        const latest = jobs[0];
        setJob(latest);
        if (latest.status === "ready_for_review") {
          hydrateReviewRows(latest);
        }
      }
    } catch {
      // Ignore initial background check errors
    }
  }, [hydrateReviewRows]);

  useEffect(() => {
    void loadLatestJob();
  }, [loadLatestJob]);

  // Poll while job is in-flight
  useEffect(() => {
    if (!job) return;
    if (job.status !== "queued" && job.status !== "parsing" && job.status !== "structuring") {
      return;
    }

    const timer = setInterval(async () => {
      try {
        const res = await apiFetch(`${API_PATHS.ADMIN_MENU_IMPORTS}/${job.id}`, {
          credentials: "include",
          cache: "no-store",
        });
        if (!res.ok) return;
        const data = await res.json();
        const nextJob = data.job as MenuImportJobDto;
        setJob(nextJob);
        if (nextJob.status === "ready_for_review") {
          hydrateReviewRows(nextJob);
        }
      } catch {
        // Keep polling on transient network error
      }
    }, 2000);

    return () => clearInterval(timer);
  }, [job, hydrateReviewRows]);

  const categoryNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of categories) {
      map.set(c.id, c.nameEn);
    }
    return map;
  }, [categories]);

  const existingById = useMemo(() => {
    const map = new Map<string, MenuItemDto>();
    for (const item of existingItems) {
      if (item.isActive) map.set(item.id, item);
    }
    return map;
  }, [existingItems]);

  const existingByKey = useMemo(() => {
    const map = new Map<string, MenuItemDto>();
    for (const item of existingItems) {
      if (!item.isActive) continue;
      const catName = categoryNameById.get(item.categoryId) ?? "";
      const key = `${normalizeKey(catName)}::${normalizeKey(item.nameEn)}`;
      map.set(key, item);
    }
    return map;
  }, [existingItems, categoryNameById]);

  const existingByBaseName = useMemo(() => {
    const map = new Map<string, MenuItemDto[]>();
    for (const item of existingItems) {
      if (!item.isActive) continue;
      const baseKey = normalizeKey(stripPieceCountSuffix(item.nameEn));
      const list = map.get(baseKey) ?? [];
      list.push(item);
      map.set(baseKey, list);
    }
    return map;
  }, [existingItems]);

  const rowAnalysis = useMemo(() => {
    const keyCounts = new Map<string, number>();
    for (const row of rows) {
      const key = `${normalizeKey(row.categoryName)}::${normalizeKey(row.nameEn)}`;
      keyCounts.set(key, (keyCounts.get(key) ?? 0) + 1);
    }

    let newCount = 0;
    let updatedCount = 0;
    let unchangedCount = 0;
    let invalidCount = 0;

    const perRow = rows.map((row) => {
      const errors: string[] = [];
      const trimmedName = row.nameEn.trim();
      const trimmedCat = row.categoryName.trim();
      if (!trimmedCat || trimmedCat.length > 100) {
        errors.push("Category name (1-100 chars) required");
      }
      if (!trimmedName || trimmedName.length > 140) {
        errors.push("Dish name (1-140 chars) required");
      }

      const missingPrice = row.priceInput.trim() === "";
      const priceNum = Number(row.priceInput);
      const invalidPrice = missingPrice || !Number.isFinite(priceNum) || priceNum <= 0;
      if (invalidPrice) {
        errors.push("Price must be greater than 0");
      }

      if (row.prepInput.trim() !== "") {
        const prepNum = Number(row.prepInput);
        if (!Number.isInteger(prepNum) || prepNum <= 0) {
          errors.push("Prep mins must be a positive integer");
        }
      }

      const missingDietaryTag = row.dietaryTag === null;
      const nonVegNameConflict =
        row.dietaryTag === "veg" && hasLikelyNonVegName(trimmedName, trimmedCat);
      if (missingDietaryTag) {
        errors.push("Dietary tag required");
      } else if (nonVegNameConflict && !row.allowNonVegNameOverride) {
        errors.push("Non-veg name marked veg (change tag or override)");
      } else if (!row.dietaryConfirmed) {
        errors.push("Confirm dietary tag");
      }

      const aliases = splitCsv(row.aliasesInput);
      if (aliases.length > 15) {
        errors.push("Max 15 search aliases");
      }
      if (aliases.some((a) => a.length > 40)) {
        errors.push("Each alias must be <= 40 chars");
      }

      const key = `${normalizeKey(row.categoryName)}::${normalizeKey(row.nameEn)}`;
      const isDuplicate = (keyCounts.get(key) ?? 0) > 1;
      if (isDuplicate) {
        errors.push("Duplicate category + dish name");
      }

      const existing =
        (row.targetItemId ? existingById.get(row.targetItemId) : undefined) ??
        existingByKey.get(key) ??
        null;
      const possibleMatch =
        existing === null
          ? (existingByBaseName.get(normalizeKey(stripPieceCountSuffix(row.nameEn))) ?? [])[0] ??
            null
          : null;
      let status: "new" | "updated" | "unchanged" = "new";
      if (existing) {
        const nextPricePaise =
          !missingPrice && Number.isFinite(priceNum) ? Math.round(priceNum * 100) : existing.pricePaise;
        const nextPrep =
          row.prepInput.trim() !== "" && Number.isInteger(Number(row.prepInput))
            ? Number(row.prepInput)
            : existing.prepMinutes;
        const nextAllergens = splitCsv(row.allergensInput);
        const fillsEmptyDesc = Boolean(
          (!existing.descriptionEn && row.descriptionEn?.trim()) ||
            (!existing.descriptionHi && row.descriptionHi?.trim()) ||
            (!existing.descriptionBn && row.descriptionBn?.trim())
        );
        const changed =
          trimmedName !== existing.nameEn ||
          nextPricePaise !== existing.pricePaise ||
          (row.dietaryTag !== null && row.dietaryTag !== existing.dietaryTag) ||
          (!existing.nameHi && Boolean(row.nameHi?.trim())) ||
          (!existing.nameBn && Boolean(row.nameBn?.trim())) ||
          fillsEmptyDesc ||
          nextPrep !== existing.prepMinutes ||
          (existing.allergenTags.length === 0 && nextAllergens.length > 0) ||
          (existing.searchAliases.length === 0 && aliases.length > 0);
        status = changed ? "updated" : "unchanged";
      }

      if (errors.length > 0) {
        invalidCount += 1;
      } else if (status === "new") {
        newCount += 1;
      } else if (status === "updated") {
        updatedCount += 1;
      } else {
        unchangedCount += 1;
      }

      return {
        errors,
        missingPrice,
        invalidPrice,
        missingDietaryTag,
        nonVegNameConflict,
        isDuplicate,
        existing,
        possibleMatch,
        status,
      };
    });

    const blockedByFailedBatch = (job?.batchesFailed ?? 0) > 0 && !acceptPartialImport;

    return {
      perRow,
      newCount,
      updatedCount,
      unchangedCount,
      invalidCount,
      blockedByFailedBatch,
      canPublish: rows.length > 0 && invalidCount === 0 && !blockedByFailedBatch,
    };
  }, [rows, existingByKey, existingById, existingByBaseName, job?.batchesFailed, acceptPartialImport]);

  const distinctCategories = useMemo(
    () => Array.from(new Set(rows.map((r) => r.categoryName.trim()).filter(Boolean))),
    [rows]
  );

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    setSelectedFile(e.target.files?.[0] ?? null);
    setError(null);
  }

  async function handleUpload() {
    if (!selectedFile) return;
    setUploading(true);
    setError(null);
    setNotice(null);
    try {
      const formData = new FormData();
      formData.append("file", selectedFile);
      const res = await apiFetch(API_PATHS.ADMIN_MENU_IMPORTS, {
        method: "POST",
        headers: {
          "X-Requested-With": "fetch",
        },
        credentials: "include",
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error?.message ?? "Menu upload failed");
      }
      setJob(data.job as MenuImportJobDto);
      setRows([]);
      setAcceptPartialImport(false);
      setSelectedFile(null);
      setNotice("Menu uploaded. Parsing and structuring in progress...");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  }

  async function handleRetry() {
    if (!job) return;
    setRetrying(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch(`${API_PATHS.ADMIN_MENU_IMPORTS}/${job.id}/retry`, {
        method: "POST",
        headers: {
          "X-Requested-With": "fetch",
        },
        credentials: "include",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error?.message ?? "Retry failed");
      }
      setJob(data.job as MenuImportJobDto);
      setNotice("Retrying menu structuring from saved parsed text...");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Retry failed");
    } finally {
      setRetrying(false);
    }
  }

  function updateRow(draftId: string, patch: Partial<EditableImportRow>) {
    draftDirtyRef.current = true;
    setRows((prev) =>
      prev.map((row) => (row.draftId === draftId ? { ...row, ...patch } : row))
    );
  }

  function removeRow(draftId: string) {
    draftDirtyRef.current = true;
    setRows((prev) => prev.filter((row) => row.draftId !== draftId));
  }

  function confirmCategoryDietaryTags(categoryName: string) {
    const targetKey = normalizeKey(categoryName);
    draftDirtyRef.current = true;
    setRows((prev) =>
      prev.map((row) => {
        if (normalizeKey(row.categoryName) !== targetKey) return row;
        // Never fill blank tags and never confirm flagged non-veg-marked-veg rows blind
        if (row.dietaryTag === null) return row;
        if (
          row.dietaryTag === "veg" &&
          hasLikelyNonVegName(row.nameEn, row.categoryName) &&
          !row.allowNonVegNameOverride
        ) {
          return row;
        }
        return { ...row, dietaryConfirmed: true };
      })
    );
  }

  function clearAllAiDescriptions() {
    draftDirtyRef.current = true;
    setRows((prev) =>
      prev.map((row) =>
        row.descriptionIsAi
          ? {
              ...row,
              descriptionEn: null,
              descriptionHi: null,
              descriptionBn: null,
              descriptionIsAi: false,
            }
          : row
      )
    );
  }

  async function handlePublish() {
    if (!job || !rowAnalysis.canPublish) return;
    setPublishing(true);
    setError(null);
    setNotice(null);
    try {
      const payload = {
        acceptPartialImport,
        items: rows.map((row) => ({
          draftId: row.draftId,
          categoryName: row.categoryName.trim(),
          nameEn: row.nameEn.trim(),
          nameHi: row.nameHi?.trim() || null,
          nameBn: row.nameBn?.trim() || null,
          priceRupees: Number(row.priceInput),
          prepMinutes: row.prepInput.trim() ? Number(row.prepInput) : null,
          dietaryTag: row.dietaryTag as DietaryTag,
          descriptionEn: row.descriptionEn?.trim() || null,
          descriptionHi: row.descriptionHi?.trim() || null,
          descriptionBn: row.descriptionBn?.trim() || null,
          descriptionIsAi: row.descriptionIsAi,
          allergenTags: splitCsv(row.allergensInput),
          searchAliases: splitCsv(row.aliasesInput),
          dietaryConfirmed: row.dietaryConfirmed,
          allowNonVegNameOverride: row.allowNonVegNameOverride,
          ...(row.targetItemId ? { targetItemId: row.targetItemId } : {}),
        })),
      };

      const res = await apiFetch(`${API_PATHS.ADMIN_MENU_IMPORTS}/${job.id}/publish`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
        },
        credentials: "include",
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error?.message ?? "Publish failed");
      }
      const published = data as PublishMenuImportResponse;
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      draftDirtyRef.current = false;
      setDraftStatus("idle");
      setJob(published.job);
      setRows([]);
      setNotice(
        `Published: ${published.summary.createdCount} new, ${published.summary.updatedCount} updated, ${published.summary.unchangedCount} unchanged (${published.summary.categoriesCreatedCount} new categories).`
      );
      await onPublished();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Publish failed");
    } finally {
      setPublishing(false);
    }
  }

  return (
    <div className="card" style={{ display: "grid", gap: "0.75rem", minWidth: 0 }}>
      <div>
        <h2>AI Menu Import (Sarvam)</h2>
        <p style={{ fontSize: "0.9rem", opacity: 0.8 }}>
          Upload a menu (PDF up to 20 pages, JPG, or PNG; max 20 MiB). Review and confirm
          every dish before publishing.
        </p>
      </div>

      {error && <p className="badge badge-warn">{error}</p>}
      {notice && <p className="badge badge-ok">{notice}</p>}

      <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", alignItems: "center" }}>
        <input
          type="file"
          accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
          onChange={handleFileChange}
        />
        <button
          type="button"
          className="btn"
          disabled={!selectedFile || uploading}
          onClick={handleUpload}
        >
          {uploading ? "Uploading..." : "Upload & Extract Menu"}
        </button>
      </div>

      {job && (
        <div
          style={{
            border: "1px solid #d4d4d8",
            borderRadius: "6px",
            padding: "0.75rem",
            display: "grid",
            gap: "0.5rem",
          }}
        >
          <div style={{ display: "flex", flexWrap: "wrap", gap: "0.75rem", alignItems: "center" }}>
            <strong>{job.sourceFilename}</strong>
            <span className="badge">
              Process:{" "}
              {job.status === "queued"
                ? "Queued"
                : job.status === "parsing"
                  ? "Parsing menu..."
                  : job.status === "structuring"
                    ? "Structuring dishes..."
                    : job.status === "ready_for_review"
                      ? "Ready for review"
                      : job.status === "published"
                        ? "Published"
                        : "Failed"}
            </span>
          </div>

          {job.parseStatus === "partially_completed" && job.failedPages.length > 0 && (
            <div className="badge badge-warn" style={{ display: "grid", gap: "0.25rem" }}>
              <span>Some pages failed to parse and were not included:</span>
              {job.failedPages.map((p) => (
                <span key={p.pageNumber} style={{ fontSize: "0.85rem" }}>
                  Page {p.pageNumber}: {p.reason}
                </span>
              ))}
            </div>
          )}

          {job.batchesFailed > 0 && (
            <div className="badge badge-warn" style={{ display: "grid", gap: "0.25rem" }}>
              <span>
                {job.batchesFailed} of {job.batchesTotal} structuring batch(es) failed:
              </span>
              {job.batchErrors.map((b) => (
                <span key={b.batchIndex} style={{ fontSize: "0.85rem" }}>
                  {b.label}: {b.message}
                </span>
              ))}
              {job.status === "ready_for_review" && (
                <label style={{ display: "flex", gap: "0.35rem", marginTop: "0.25rem" }}>
                  <input
                    type="checkbox"
                    checked={acceptPartialImport}
                    onChange={(e) => setAcceptPartialImport(e.target.checked)}
                  />
                  <span>Accept partial import (publish without failed batch items)</span>
                </label>
              )}
            </div>
          )}

          {job.errorMessage && job.status === "failed" && (
            <p className="badge badge-warn">{job.errorMessage}</p>
          )}

          {job.status === "failed" && (
            <div style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
              {job.hasParsedMarkdown ? (
                <button
                  type="button"
                  className="btn"
                  disabled={retrying}
                  onClick={handleRetry}
                >
                  {retrying ? "Retrying..." : "Retry Structuring"}
                </button>
              ) : (
                <span style={{ fontSize: "0.85rem" }}>
                  Parsing did not complete. Please upload the menu file again.
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {job?.status === "ready_for_review" && (
        <div style={{ display: "grid", gap: "0.75rem", minWidth: 0 }}>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "0.75rem", alignItems: "center" }}>
            <span className="badge badge-ok">New: {rowAnalysis.newCount}</span>
            <span className="badge">Updated: {rowAnalysis.updatedCount}</span>
            <span className="badge">Unchanged: {rowAnalysis.unchangedCount}</span>
            <span className="badge badge-warn">
              Failed/Invalid: {rowAnalysis.invalidCount + job.batchesFailed}
            </span>
            {draftStatus !== "idle" && (
              <span
                className={`badge ${
                  draftStatus === "failed"
                    ? "badge-warn"
                    : draftStatus === "saved"
                      ? "badge-ok"
                      : ""
                }`}
                role="status"
                aria-live="polite"
                data-testid="menu-import-draft-status"
              >
                {draftStatus === "saving"
                  ? "Saving draft..."
                  : draftStatus === "saved"
                    ? "Draft saved"
                    : "Failed to save draft"}
              </span>
            )}
            {draftStatus === "failed" && job && (
              <button
                type="button"
                className="btn"
                onClick={() => void persistDraft(job.id, rows)}
              >
                Retry save
              </button>
            )}
          </div>

          {distinctCategories.length > 0 && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", alignItems: "center" }}>
              <span style={{ fontSize: "0.85rem", fontWeight: 600 }}>
                Confirm tagged items by category:
              </span>
              {distinctCategories.map((cat) => {
                const catRows = rows.filter(
                  (r) => normalizeKey(r.categoryName) === normalizeKey(cat)
                );
                const hasBlankOrFlagged = catRows.some(
                  (r) =>
                    r.dietaryTag === null ||
                    (r.dietaryTag === "veg" &&
                      hasLikelyNonVegName(r.nameEn, r.categoryName) &&
                      !r.allowNonVegNameOverride)
                );
                const taggedCount = catRows.filter((r) => r.dietaryTag !== null).length;
                return (
                  <button
                    key={cat}
                    type="button"
                    className="btn"
                    disabled={hasBlankOrFlagged || taggedCount === 0}
                    title={
                      hasBlankOrFlagged
                        ? "Resolve blank or flagged dietary tags in this category first"
                        : `Confirm ${taggedCount} tagged item(s) in ${cat}`
                    }
                    onClick={() => confirmCategoryDietaryTags(cat)}
                  >
                    Confirm {taggedCount} in {cat}
                  </button>
                );
              })}
              {rows.some((r) => r.descriptionIsAi) && (
                <button
                  type="button"
                  className="btn"
                  onClick={clearAllAiDescriptions}
                >
                  Clear all AI descriptions
                </button>
              )}
            </div>
          )}

          <div style={{ overflowX: "auto", minWidth: 0 }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.85rem" }}>
              <thead>
                <tr style={{ textAlign: "left", borderBottom: "1px solid #d4d4d8" }}>
                  <th style={{ padding: "0.4rem" }}>Status / Match</th>
                  <th style={{ padding: "0.4rem" }}>Category & Dish</th>
                  <th style={{ padding: "0.4rem" }}>Price (INR) & Prep</th>
                  <th style={{ padding: "0.4rem" }}>Dietary Tag</th>
                  <th style={{ padding: "0.4rem" }}>Descriptions / Tags</th>
                  <th style={{ padding: "0.4rem" }}>Source Line</th>
                  <th style={{ padding: "0.4rem" }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, idx) => {
                  const info = rowAnalysis.perRow[idx];
                  const hasError = info.errors.length > 0;
                  return (
                    <tr
                      key={row.draftId}
                      style={{
                        borderBottom: "1px solid #e4e4e7",
                        backgroundColor: hasError
                          ? "#fef2f2"
                          : info.status === "updated"
                            ? "#eff6ff"
                            : "transparent",
                        verticalAlign: "top",
                      }}
                    >
                      <td style={{ padding: "0.4rem", minWidth: "110px" }}>
                        <div style={{ fontWeight: 600, textTransform: "capitalize" }}>
                          {info.status}
                        </div>
                        {info.existing && (
                          <div style={{ fontSize: "0.75rem", opacity: 0.85 }}>
                            Saved: Rs {Math.round(info.existing.pricePaise / 100)} |{" "}
                            {info.existing.dietaryTag} | {info.existing.prepMinutes}m
                            {!info.existing.isAvailable ? " (Sold Out)" : ""}
                            {row.targetItemId && (
                              <button
                                type="button"
                                className="btn"
                                style={{ marginLeft: "0.25rem", padding: "0.1rem 0.35rem", fontSize: "0.7rem" }}
                                onClick={() => updateRow(row.draftId, { targetItemId: undefined })}
                              >
                                Unlink
                              </button>
                            )}
                          </div>
                        )}
                        {!info.existing && info.possibleMatch && (
                          <div style={{ fontSize: "0.75rem", color: "#92400e", marginTop: "0.2rem" }}>
                            Possible match: {info.possibleMatch.nameEn} (Rs{" "}
                            {Math.round(info.possibleMatch.pricePaise / 100)})
                            <button
                              type="button"
                              className="btn"
                              style={{ display: "block", marginTop: "0.2rem", padding: "0.1rem 0.35rem", fontSize: "0.7rem" }}
                              onClick={() =>
                                updateRow(row.draftId, { targetItemId: info.possibleMatch!.id })
                              }
                            >
                              Link to existing
                            </button>
                          </div>
                        )}
                        {info.errors.length > 0 && (
                          <div style={{ color: "#b91c1c", fontSize: "0.75rem", marginTop: "0.25rem" }}>
                            {info.errors.join("; ")}
                          </div>
                        )}
                      </td>

                      <td style={{ padding: "0.4rem", display: "grid", gap: "0.25rem", minWidth: "160px" }}>
                        <input
                          type="text"
                          value={row.categoryName}
                          onChange={(e) => updateRow(row.draftId, { categoryName: e.target.value })}
                          placeholder="Category"
                        />
                        <input
                          type="text"
                          value={row.nameEn}
                          onChange={(e) => updateRow(row.draftId, { nameEn: e.target.value })}
                          placeholder="Name (EN)"
                        />
                        <input
                          type="text"
                          value={row.nameHi ?? ""}
                          onChange={(e) => updateRow(row.draftId, { nameHi: e.target.value || null })}
                          placeholder="Name (HI)"
                        />
                        <input
                          type="text"
                          value={row.nameBn ?? ""}
                          onChange={(e) => updateRow(row.draftId, { nameBn: e.target.value || null })}
                          placeholder="Name (BN)"
                        />
                      </td>

                      <td style={{ padding: "0.4rem", minWidth: "95px" }}>
                        <input
                          type="number"
                          min="0.01"
                          step="0.01"
                          value={row.priceInput}
                          onChange={(e) => updateRow(row.draftId, { priceInput: e.target.value })}
                          placeholder="Price INR"
                          aria-label={`Price for ${row.nameEn || row.draftId}`}
                          style={{
                            width: "90px",
                            border: info.invalidPrice ? "2px solid #dc2626" : undefined,
                          }}
                        />
                        {info.invalidPrice && (
                          <div
                            data-testid={`price-error-${row.draftId}`}
                            style={{ color: "#b91c1c", fontSize: "0.75rem", marginTop: "0.2rem" }}
                          >
                            Price must be greater than 0
                          </div>
                        )}
                        <div style={{ marginTop: "0.25rem" }}>
                          <input
                            type="number"
                            min="1"
                            value={row.prepInput}
                            onChange={(e) => updateRow(row.draftId, { prepInput: e.target.value })}
                            placeholder={info.existing ? `Keep ${info.existing.prepMinutes}m` : "15m"}
                            style={{ width: "90px" }}
                          />
                        </div>
                      </td>

                      <td style={{ padding: "0.4rem", minWidth: "115px" }}>
                        <select
                          value={row.dietaryTag ?? ""}
                          onChange={(e) => {
                            const val = e.target.value as DietaryTag | "";
                            updateRow(row.draftId, {
                              dietaryTag: val === "" ? null : val,
                              dietaryConfirmed: val !== "" ? row.dietaryConfirmed : false,
                              allowNonVegNameOverride: false,
                            });
                          }}
                          style={{
                            border:
                              info.missingDietaryTag ||
                              (info.nonVegNameConflict && !row.allowNonVegNameOverride)
                                ? "2px solid #dc2626"
                                : undefined,
                          }}
                        >
                          <option value="">-- Select --</option>
                          <option value="veg">Veg</option>
                          <option value="non_veg">Non-Veg</option>
                          <option value="jain">Jain</option>
                        </select>
                        {info.nonVegNameConflict && (
                          <label
                            style={{
                              display: "flex",
                              gap: "0.25rem",
                              marginTop: "0.35rem",
                              color: "#b91c1c",
                              fontSize: "0.75rem",
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={row.allowNonVegNameOverride}
                              onChange={(e) =>
                                updateRow(row.draftId, {
                                  allowNonVegNameOverride: e.target.checked,
                                })
                              }
                            />
                            <span>Override non-veg name</span>
                          </label>
                        )}
                        <label style={{ display: "flex", gap: "0.25rem", marginTop: "0.35rem" }}>
                          <input
                            type="checkbox"
                            disabled={
                              row.dietaryTag === null ||
                              (info.nonVegNameConflict && !row.allowNonVegNameOverride)
                            }
                            checked={row.dietaryConfirmed}
                            onChange={(e) =>
                              updateRow(row.draftId, { dietaryConfirmed: e.target.checked })
                            }
                          />
                          <span>Confirmed</span>
                        </label>
                      </td>

                      <td style={{ padding: "0.4rem", display: "grid", gap: "0.25rem", minWidth: "175px" }}>
                        {row.descriptionIsAi &&
                          Boolean(
                            row.descriptionEn || row.descriptionHi || row.descriptionBn
                          ) && (
                            <span
                              className="badge"
                              style={{ justifySelf: "start", fontSize: "0.7rem" }}
                            >
                              AI draft
                            </span>
                          )}
                        <input
                          type="text"
                          value={row.descriptionEn ?? ""}
                          onChange={(e) =>
                            updateRow(row.draftId, {
                              descriptionEn: e.target.value || null,
                              descriptionIsAi: false,
                            })
                          }
                          placeholder="Description (EN)"
                        />
                        <input
                          type="text"
                          value={row.descriptionHi ?? ""}
                          onChange={(e) =>
                            updateRow(row.draftId, {
                              descriptionHi: e.target.value || null,
                              descriptionIsAi: false,
                            })
                          }
                          placeholder="Description (HI)"
                        />
                        <input
                          type="text"
                          value={row.descriptionBn ?? ""}
                          onChange={(e) =>
                            updateRow(row.draftId, {
                              descriptionBn: e.target.value || null,
                              descriptionIsAi: false,
                            })
                          }
                          placeholder="Description (BN)"
                        />
                        <input
                          type="text"
                          value={row.allergensInput}
                          onChange={(e) =>
                            updateRow(row.draftId, { allergensInput: e.target.value })
                          }
                          placeholder="Allergens (CSV)"
                        />
                        <input
                          type="text"
                          value={row.aliasesInput}
                          onChange={(e) => updateRow(row.draftId, { aliasesInput: e.target.value })}
                          placeholder="Hinglish aliases (CSV)"
                        />
                      </td>

                      <td style={{ padding: "0.4rem", maxWidth: "180px", whiteSpace: "pre-wrap" }}>
                        {row.sourceLine}
                      </td>

                      <td style={{ padding: "0.4rem" }}>
                        <button
                          type="button"
                          className="btn"
                          onClick={() => removeRow(row.draftId)}
                        >
                          Remove
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div style={{ display: "flex", gap: "0.75rem", alignItems: "center" }}>
            <button
              type="button"
              className="btn"
              disabled={!rowAnalysis.canPublish || publishing}
              onClick={handlePublish}
            >
              {publishing ? "Publishing..." : `Publish Approved (${rows.length})`}
            </button>
            {!rowAnalysis.canPublish && rows.length > 0 && (
              <span style={{ fontSize: "0.85rem", color: "#b91c1c" }}>
                Fix highlighted errors and confirm all dietary tags before publishing.
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
