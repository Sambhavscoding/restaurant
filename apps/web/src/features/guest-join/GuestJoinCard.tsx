"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  API_PATHS,
  type GuestJoinInfoResponse,
  type GuestJoinResponse,
} from "@restaurant/shared";

export function GuestJoinCard() {
  const searchParams = useSearchParams();
  const qrToken = searchParams.get("table") ?? "";

  const [info, setInfo] = useState<GuestJoinInfoResponse | null>(null);
  const [joined, setJoined] = useState<GuestJoinResponse | null>(null);
  const [code, setCode] = useState("");
  const [phone, setPhone] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const loadInfo = useCallback(async (clearError = true) => {
    if (!qrToken) {
      setError("Scan a valid table QR code to join.");
      setLoading(false);
      return;
    }
    setLoading(true);
    if (clearError) {
      setError(null);
    }
    try {
      const res = await fetch(
        `${API_PATHS.GUEST_JOIN_INFO}?table=${encodeURIComponent(qrToken)}`,
        { credentials: "include", cache: "no-store" }
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error?.message ?? "Unable to load table details");
      }
      setInfo(data as GuestJoinInfoResponse);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load QR table info");
    } finally {
      setLoading(false);
    }
  }, [qrToken]);

  useEffect(() => {
    void loadInfo();
  }, [loadInfo]);

  async function handleJoin(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch(API_PATHS.GUEST_JOIN, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
        },
        credentials: "include",
        body: JSON.stringify({
          qrToken,
          code,
          phone,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error?.message ?? "Unable to join table");
      }
      setJoined(data as GuestJoinResponse);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Join failed");
      void loadInfo(false);
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <div className="card">
        <p>Checking table QR...</p>
      </div>
    );
  }

  if (joined) {
    return (
      <div className="card" style={{ display: "grid", gap: "0.75rem" }}>
        <span className="badge badge-ok">Controller for Table {joined.guestSession.tableNumber}</span>
        <h2>Welcome to {info?.restaurantName ?? "your table"}</h2>
        <p style={{ color: "var(--muted)" }}>
          You are the controlling guest for this table session. Only your device can browse, edit the cart, submit orders, and pay the bill.
        </p>
        {joined.primaryDinerChanged && (
          <p className="badge badge-warn">
            Primary phone number was updated to your number for this session.
          </p>
        )}
        <Link href="/table/menu" className="btn">
          Browse Menu &amp; Order &rarr;
        </Link>
      </div>
    );
  }

  return (
    <div className="card" style={{ display: "grid", gap: "0.85rem" }}>
      {info && (
        <div>
          <span className="badge badge-ok">Table {info.tableNumber}</span>
          <h2 style={{ marginTop: "0.4rem" }}>{info.restaurantName}</h2>
        </div>
      )}

      {error && <p className="badge badge-warn">{error}</p>}

      {info && !info.sessionActive && (
        <p style={{ color: "var(--muted)" }}>
          Your waiter hasn&apos;t opened this table session yet. Please ask your waiter to seat you and provide the 4-digit table code.
        </p>
      )}

      {info?.sessionActive && info.hasController && (
        <p className="badge badge-warn">
          This table is already being ordered by another guest. Please ask them or call a waiter.
        </p>
      )}

      {info?.isLocked && (
        <p className="badge badge-warn">
          New joins are temporarily locked for this table. Please ask your waiter for a replacement code.
        </p>
      )}

      {info && info.sessionActive && !info.hasController && !info.isLocked && (
        <form onSubmit={handleJoin} style={{ display: "grid", gap: "0.75rem" }}>
          {info.claimWindowOpen && (
            <p className="badge badge-ok">
              Control transfer window is open — enter the 4-digit code and your phone number to claim control.
            </p>
          )}
          <label style={{ display: "grid", gap: "0.3rem" }}>
            <span>4-Digit Table Code (from your waiter)</span>
            <input
              type="text"
              inputMode="numeric"
              pattern="\d{4}"
              maxLength={4}
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="e.g. 4829"
              style={{ padding: "0.6rem", fontSize: "1.1rem", letterSpacing: "0.2em" }}
            />
          </label>

          <label style={{ display: "grid", gap: "0.3rem" }}>
            <span>Phone Number (required for table controller)</span>
            <input
              type="tel"
              required
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+91 98765 43210"
              style={{ padding: "0.6rem" }}
            />
            <small style={{ color: "var(--muted)" }}>{info.phoneNotice}</small>
          </label>

          <button type="submit" className="btn" disabled={submitting}>
            {submitting ? "Claiming Control..." : "Join & Control Table"}
          </button>
        </form>
      )}
    </div>
  );
}
