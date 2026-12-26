"use client";

import { apiFetch } from "@/lib/api-fetch";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import {
  API_PATHS,
  type HealthResponse,
  type PrototypeStatusResponse,
} from "@restaurant/shared";

interface StatusState {
  loading: boolean;
  error: string | null;
  health: HealthResponse | null;
  status: PrototypeStatusResponse | null;
  checkedAt: string | null;
}

export function PrototypeHealthCard() {
  const [state, setState] = useState<StatusState>({
    loading: true,
    error: null,
    health: null,
    status: null,
    checkedAt: null,
  });

  const checkApi = useCallback(async () => {
    setState((prev) => ({ ...prev, loading: true, error: null }));
    try {
      const [healthRes, statusRes] = await Promise.all([
        apiFetch(API_PATHS.HEALTH, { cache: "no-store" }),
        apiFetch(API_PATHS.PROTOTYPE_STATUS, { cache: "no-store" }),
      ]);

      if (!healthRes.ok || !statusRes.ok) {
        throw new Error(
          `API returned HTTP ${healthRes.status} / ${statusRes.status}`
        );
      }

      const [health, status] = (await Promise.all([
        healthRes.json(),
        statusRes.json(),
      ])) as [HealthResponse, PrototypeStatusResponse];

      const now = new Date();
      const formatted = now.toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });

      setState({
        loading: false,
        error: null,
        health,
        status,
        checkedAt: formatted,
      });
    } catch (err) {
      setState({
        loading: false,
        error:
          err instanceof Error
            ? err.message
            : "Unable to reach backend API. It may be waking up.",
        health: null,
        status: null,
        checkedAt: null,
      });
    }
  }, []);

  useEffect(() => {
    void checkApi();
  }, [checkApi]);

  return (
    <article
      className="card"
      style={{
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        gap: "24px",
      }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          gap: "12px",
        }}
      >
        <div>
          <h2>Prototype Health</h2>
          <p className="card-subtitle">Sandbox services and mock menu</p>
        </div>
        <button
          type="button"
          className="btn btn-icon"
          aria-label="Refresh health check"
          onClick={() => void checkApi()}
          disabled={state.loading}
        >
          <RefreshCw
            size={16}
            style={{
              animation: state.loading ? "spin 1s linear infinite" : undefined,
            }}
          />
        </button>
      </div>

      {state.health && state.status && (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: "8px",
          }}
        >
          <span className="pill pill-neutral">
            Env: {state.health.prototype.environment}
          </span>
          <span className="pill pill-neutral">
            Data: {state.status.dataMode}
          </span>
          <span className="pill pill-neutral">
            Payments: {state.status.paymentMode}
          </span>
          <span className="pill pill-neutral">
            Uptime: {state.health.uptimeSeconds}s
          </span>
        </div>
      )}

      <div style={{ borderTop: "1px solid var(--border)", paddingTop: "16px" }}>
        {state.error ? (
          <>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "8px",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <span
                  style={{
                    width: "10px",
                    height: "10px",
                    borderRadius: "9999px",
                    background: "var(--warn)",
                    display: "inline-block",
                  }}
                />
                <span style={{ fontSize: "14px", fontWeight: 600 }}>
                  API: Unavailable
                </span>
              </div>
              <span
                className="mono"
                style={{ fontSize: "12px", fontWeight: 500, color: "var(--warn)" }}
              >
                OFFLINE
              </span>
            </div>
            <p className="meta" style={{ marginTop: "6px" }}>
              {state.error}
            </p>
          </>
        ) : state.health && state.status ? (
          <>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "8px",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <span
                  style={{
                    width: "10px",
                    height: "10px",
                    borderRadius: "9999px",
                    background: "var(--primary)",
                    display: "inline-block",
                  }}
                />
                <span style={{ fontSize: "14px", fontWeight: 600 }}>
                  API: {state.health.status === "ok" ? "Healthy" : state.health.status}
                </span>
              </div>
              <span
                className="mono"
                style={{
                  fontSize: "12px",
                  fontWeight: 500,
                  color: "var(--primary)",
                }}
              >
                200 OK
              </span>
            </div>
            <p className="meta" style={{ marginTop: "6px" }}>
              Last checked: {state.checkedAt ?? "Just now"} · DB Queried:{" "}
              {String(state.health.databaseQueried)}
            </p>
          </>
        ) : (
          <p className="meta">Connecting through same-origin /api rewrite...</p>
        )}
      </div>
    </article>
  );
}
