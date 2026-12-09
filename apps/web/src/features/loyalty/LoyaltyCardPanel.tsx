"use client";

import { useCallback, useEffect, useState } from "react";
import { API_PATHS, type LoyaltyCardDto, type RewardTier } from "@restaurant/shared";

export function LoyaltyCardPanel() {
  const [mode, setMode] = useState<"access" | "enroll">("access");
  const [restaurantSlug, setRestaurantSlug] = useState("bistro-demo");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [card, setCard] = useState<LoyaltyCardDto | null>(null);
  const [billIdForRedeem, setBillIdForRedeem] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadExistingSessionCard = useCallback(async () => {
    try {
      const res = await fetch(API_PATHS.LOYALTY_CARD, {
        credentials: "include",
        cache: "no-store",
      });
      if (res.ok) {
        const data = await res.json();
        setCard((data.card ?? null) as LoyaltyCardDto | null);
      }
    } catch {
      // not verified yet
    }
  }, []);

  useEffect(() => {
    void loadExistingSessionCard();
  }, [loadExistingSessionCard]);

  async function handleRequestOtp() {
    setError(null);
    setNotice(null);
    const res = await fetch(API_PATHS.LOYALTY_OTP_REQUEST, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "fetch",
      },
      credentials: "include",
      body: JSON.stringify({
        restaurantSlug,
        phone,
        email,
        purpose: mode,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data?.error?.message ?? "Could not send verification code.");
      return;
    }
    setOtpSent(true);
    setNotice("Verification code sent to your email.");
  }

  async function handleVerifyOtp() {
    setError(null);
    setNotice(null);
    const res = await fetch(API_PATHS.LOYALTY_OTP_VERIFY, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "fetch",
      },
      credentials: "include",
      body: JSON.stringify({
        restaurantSlug,
        phone,
        code,
        purpose: mode,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data?.error?.message ?? "Invalid verification code.");
      return;
    }
    setCard(data.card as LoyaltyCardDto);
    setOtpSent(false);
    setCode("");
    setNotice(mode === "enroll" ? "Loyalty card created!" : "Card unlocked.");
  }

  async function handleRedeem(rewardTier: RewardTier) {
    if (!card) return;
    setError(null);
    setNotice(null);
    const idempotencyKey =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `redeem-${rewardTier}-${Date.now()}`;
    const res = await fetch(API_PATHS.LOYALTY_REDEEM, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "fetch",
      },
      credentials: "include",
      body: JSON.stringify({
        billId: billIdForRedeem.trim(),
        rewardTier,
        idempotencyKey,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data?.error?.message ?? "Redemption failed.");
      return;
    }
    setCard(data.card as LoyaltyCardDto);
    setNotice(`Redeemed ${rewardTier} reward.`);
  }

  return (
    <div style={{ display: "grid", gap: "1rem" }}>
      {error && <p className="badge badge-warn">{error}</p>}
      {notice && <p className="badge badge-ok">{notice}</p>}

      {!card ? (
        <section className="card" style={{ display: "grid", gap: "0.75rem" }}>
          <div style={{ display: "flex", gap: "0.5rem" }}>
            <button
              type="button"
              className={`btn ${mode === "access" ? "btn-primary" : ""}`}
              onClick={() => setMode("access")}
            >
              Access Existing Card
            </button>
            <button
              type="button"
              className={`btn ${mode === "enroll" ? "btn-primary" : ""}`}
              onClick={() => setMode("enroll")}
            >
              Enroll New Card
            </button>
          </div>

          <input
            type="text"
            value={restaurantSlug}
            onChange={(e) => setRestaurantSlug(e.target.value)}
            placeholder="Restaurant slug (e.g. bistro-demo)"
            style={{ padding: "0.45rem" }}
          />
          <input
            type="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="Primary phone number"
            style={{ padding: "0.45rem" }}
          />
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Email address (for one-time code)"
            style={{ padding: "0.45rem" }}
          />

          <button type="button" className="btn btn-primary" onClick={() => void handleRequestOtp()}>
            Send Email Verification Code
          </button>

          {otpSent && (
            <div style={{ display: "flex", gap: "0.5rem", marginTop: "0.5rem" }}>
              <input
                type="text"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="6-digit OTP"
                style={{ padding: "0.45rem", flex: 1 }}
              />
              <button type="button" className="btn btn-primary" onClick={() => void handleVerifyOtp()}>
                Verify Code
              </button>
            </div>
          )}
        </section>
      ) : (
        <section className="card" style={{ display: "grid", gap: "0.75rem" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <h2>Your Loyalty Card</h2>
            <span className="badge badge-ok">{card.stampCount} Stamps</span>
          </div>
          <p style={{ fontSize: "0.9rem", color: "var(--muted)" }}>
            Verified email: {card.verifiedEmail}
          </p>
          <p style={{ fontSize: "0.85rem", color: "var(--accent)", fontWeight: 600 }}>
            {card.configNotice}
          </p>

          <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "center" }}>
            <input
              type="text"
              value={billIdForRedeem}
              onChange={(e) => setBillIdForRedeem(e.target.value)}
              placeholder="Bill ID for redemption"
              style={{ padding: "0.4rem", flex: "1 1 200px" }}
            />
            <button
              type="button"
              className="btn"
              disabled={card.stampCount < 5 || !billIdForRedeem.trim()}
              onClick={() => void handleRedeem("5_stamp")}
            >
              Redeem 5-Stamp Reward
            </button>
            <button
              type="button"
              className="btn"
              disabled={card.stampCount < 10 || !billIdForRedeem.trim()}
              onClick={() => void handleRedeem("10_stamp")}
            >
              Redeem 10-Stamp Reward
            </button>
          </div>

          <div>
            <h3>Stamp History ({card.ledger.length})</h3>
            {card.ledger.length === 0 ? (
              <p style={{ color: "var(--muted)", fontSize: "0.9rem" }}>
                Earn 1 stamp per day on qualifying paid bills.
              </p>
            ) : (
              <ul style={{ paddingLeft: "1.1rem", fontSize: "0.9rem" }}>
                {card.ledger.map((entry) => (
                  <li key={entry.id}>
                    {entry.earnedDate}: +{entry.delta} stamp (Bill #{entry.billId.slice(0, 8)})
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
