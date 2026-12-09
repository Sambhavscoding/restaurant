"use client";

import { useCallback, useEffect, useState } from "react";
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
}

export function PrototypeHealthCard() {
  const [state, setState] = useState<StatusState>({
    loading: true,
    error: null,
    health: null,
    status: null,
  });

  const checkApi = useCallback(async () => {
    setState((prev) => ({ ...prev, loading: true, error: null }));
    try {
      const [healthRes, statusRes] = await Promise.all([
        fetch(API_PATHS.HEALTH, { cache: "no-store" }),
        fetch(API_PATHS.PROTOTYPE_STATUS, { cache: "no-store" }),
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

      setState({ loading: false, error: null, health, status });
    } catch (err) {
      setState({
        loading: false,
        error:
          err instanceof Error
            ? err.message
            : "Unable to reach backend API. It may be waking up.",
        health: null,
        status: null,
      });
    }
  }, []);

  useEffect(() => {
    void checkApi();
  }, [checkApi]);

  return (
    <div className="card">
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: "0.75rem",
        }}
      >
        <h2>API &amp; Rewrite Health</h2>
        <button type="button" className="btn" onClick={() => void checkApi()}>
          {state.loading ? "Checking..." : "Refresh"}
        </button>
      </div>

      {state.error ? (
        <div>
          <span className="badge badge-warn">Unavailable</span>
          <p className="meta">{state.error}</p>
        </div>
      ) : state.health && state.status ? (
        <div>
          <span className="badge badge-ok">
            {state.health.status.toUpperCase()} · DB Queried:{" "}
            {String(state.health.databaseQueried)}
          </span>
          <ul className="list" style={{ marginTop: "0.75rem" }}>
            <li>
              Environment: <strong>{state.health.prototype.environment}</strong>
            </li>
            <li>
              Data Mode: <strong>{state.status.dataMode}</strong>
            </li>
            <li>
              Payment Mode: <strong>{state.status.paymentMode}</strong>
            </li>
            <li>
              Uptime: <strong>{state.health.uptimeSeconds}s</strong>
            </li>
          </ul>
        </div>
      ) : (
        <p className="meta">Connecting through same-origin /api rewrite...</p>
      )}
    </div>
  );
}
