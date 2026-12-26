"use client";

import { apiFetch } from "@/lib/api-fetch";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import QRCode from "qrcode";
import { API_PATHS, type OutletDto, type TableDto } from "@restaurant/shared";
import { getWebEnvConfig } from "@/lib/env";
import {
  buildTableJoinUrl,
  isLocalOrIpBaseUrl,
  resolveQrBaseUrl,
} from "./table-qr-utils";

interface TableQrCardItem {
  table: TableDto;
  joinUrl: string;
  dataUrl: string;
}

export function AdminTableQrPanel() {
  const [outlet, setOutlet] = useState<OutletDto | null>(null);
  const [tables, setTables] = useState<TableDto[]>([]);
  const [qrItems, setQrItems] = useState<TableQrCardItem[]>([]);
  const [runtimeOrigin, setRuntimeOrigin] = useState("");
  const [printingTableId, setPrintingTableId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (typeof window !== "undefined") {
      setRuntimeOrigin(window.location.origin);
    }
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleAfterPrint = () => setPrintingTableId(null);
    window.addEventListener("afterprint", handleAfterPrint);
    return () => window.removeEventListener("afterprint", handleAfterPrint);
  }, []);

  const baseUrl = useMemo(
    () => resolveQrBaseUrl(getWebEnvConfig().appUrl, runtimeOrigin),
    [runtimeOrigin]
  );

  const showLocalhostWarning = useMemo(
    () => isLocalOrIpBaseUrl(baseUrl),
    [baseUrl]
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch(API_PATHS.ADMIN_OUTLET, {
        credentials: "include",
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error?.message ?? "Admin sign-in required");
      }
      setOutlet(data.outlet as OutletDto);
      setTables((data.tables as TableDto[]).filter((t) => t.isActive));
    } catch (err) {
      setOutlet(null);
      setTables([]);
      setError(err instanceof Error ? err.message : "Failed to load tables");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    let cancelled = false;
    async function generateAll() {
      if (tables.length === 0) {
        setQrItems([]);
        return;
      }
      const next: TableQrCardItem[] = await Promise.all(
        tables.map(async (table) => {
          const joinUrl = buildTableJoinUrl(baseUrl, table.qrToken);
          const dataUrl = await QRCode.toDataURL(joinUrl, {
            errorCorrectionLevel: "M",
            margin: 4,
            width: 320,
            color: {
              dark: "#000000",
              light: "#ffffff",
            },
          });
          return { table, joinUrl, dataUrl };
        })
      );
      if (!cancelled) {
        setQrItems(next);
      }
    }
    void generateAll();
    return () => {
      cancelled = true;
    };
  }, [tables, baseUrl]);

  function handlePrintAll() {
    setPrintingTableId(null);
    window.setTimeout(() => {
      window.print();
    }, 0);
  }

  function handlePrintTable(tableId: string) {
    setPrintingTableId(tableId);
    window.setTimeout(() => {
      window.print();
    }, 0);
  }

  function handleDownloadPng(tableNumber: string, dataUrl: string) {
    const link = document.createElement("a");
    link.href = dataUrl;
    link.download = `table-${tableNumber.toLowerCase().replace(/[^a-z0-9_-]+/g, "-")}-qr.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  async function handleRegenerateQr(table: TableDto) {
    const confirmed = window.confirm(
      `Old printed QR for this table will stop working. Regenerate the QR code for Table ${table.tableNumber}?`
    );
    if (!confirmed) return;

    setError(null);
    setNotice(null);
    const res = await apiFetch(`${API_PATHS.ADMIN_TABLES}/${table.id}/regenerate-qr`, {
      method: "POST",
      headers: { "X-Requested-With": "fetch" },
      credentials: "include",
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setError(data?.error?.message ?? "Failed to regenerate QR code");
      return;
    }
    setNotice(`QR code regenerated for Table ${table.tableNumber}.`);
    await loadData();
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
      <section className="card no-print" style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "12px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
            <Link href="/admin/setup" className="btn btn-sm">
              Back to Setup
            </Link>
            <span className="meta">{qrItems.length} active tables</span>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="print-all-qr"
            disabled={qrItems.length === 0}
            onClick={handlePrintAll}
          >
            Print all
          </button>
        </div>

        {showLocalhostWarning && (
          <div className="alert alert-amber" data-testid="localhost-qr-warning">
            These QR codes point to a local address and will not work for guests. Set the public domain before printing.
          </div>
        )}

        {error && <div className="alert alert-error">{error}</div>}
        {notice && <div className="alert alert-success">{notice}</div>}
      </section>

      {loading ? (
        <section className="card no-print">
          <p className="meta">Generating table QR codes...</p>
        </section>
      ) : error && qrItems.length === 0 ? null : qrItems.length === 0 ? (
        <section className="card no-print">
          <p className="meta">No active tables found. Add or activate a table in Setup first.</p>
        </section>
      ) : (
        <section className="qr-print-grid" data-testid="qr-print-grid">
          {qrItems.map(({ table, joinUrl, dataUrl }) => {
            const isHiddenForSinglePrint =
              printingTableId !== null && printingTableId !== table.id;
            return (
              <article
                key={table.id}
                className={`qr-print-card${isHiddenForSinglePrint ? " print-hidden" : ""}`}
                data-testid={`qr-card-${table.tableNumber}`}
                data-qr-url={joinUrl}
              >
                <div className="qr-print-restaurant">{outlet?.restaurantName ?? outlet?.name ?? "Restaurant"}</div>
                <h2 className="qr-print-table">Table {table.tableNumber}</h2>
                <img
                  src={dataUrl}
                  alt={`QR code for Table ${table.tableNumber}`}
                  className="qr-print-image"
                />
                <p className="qr-print-hint">Scan with your phone camera to order</p>

                <div className="qr-print-actions no-print">
                  <button
                    type="button"
                    className="btn btn-sm"
                    data-testid={`print-table-${table.tableNumber}`}
                    onClick={() => handlePrintTable(table.id)}
                  >
                    Print this table
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    data-testid={`download-qr-${table.tableNumber}`}
                    onClick={() => handleDownloadPng(table.tableNumber, dataUrl)}
                  >
                    Download PNG
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    data-testid={`regenerate-qr-${table.tableNumber}`}
                    onClick={() => void handleRegenerateQr(table)}
                  >
                    Regenerate QR
                  </button>
                </div>
              </article>
            );
          })}
        </section>
      )}
    </div>
  );
}
