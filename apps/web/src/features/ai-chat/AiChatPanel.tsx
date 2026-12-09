"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import {
  API_PATHS,
  type AiChatResponse,
  type CartProposalDto,
  type SupportedLanguage,
  type TableCartDto,
} from "@restaurant/shared";
import { ConnectionStatusBanner } from "@/components/ConnectionStatusBanner";
import { useRealtime } from "@/lib/realtime/useRealtime";

interface ChatTurn {
  id: string;
  role: "user" | "assistant";
  text: string;
  proposal?: CartProposalDto | null;
  allergyNotice?: string | null;
  fallbackToTapMenu?: boolean;
}

export function AiChatPanel() {
  const [language, setLanguage] = useState<SupportedLanguage>("en");
  const [message, setMessage] = useState("");
  const [cart, setCart] = useState<TableCartDto | null>(null);
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const loadCart = useCallback(async () => {
    const res = await fetch(API_PATHS.CART_CURRENT, {
      credentials: "include",
      cache: "no-store",
    });
    if (res.ok) {
      const data = await res.json();
      const loaded = data.cart as TableCartDto;
      setCart(loaded);
      return { cartVersion: loaded.version };
    }
  }, []);

  const realtimeState = useRealtime({
    actorType: "guest",
    onFetchSnapshot: loadCart,
    onEvent: (event) => {
      if (event.type === "cart.updated" || event.type === "table.moved") {
        void loadCart();
      }
    },
  });

  async function handleSend() {
    const clean = message.trim();
    if (!clean) return;
    setSending(true);
    setError(null);
    setNotice(null);
    setTurns((prev) => [
      ...prev,
      { id: `u-${Date.now()}`, role: "user", text: clean },
    ]);
    setMessage("");

    try {
      const res = await fetch(API_PATHS.AI_CHAT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
        },
        credentials: "include",
        body: JSON.stringify({
          message: clean,
          language,
          baseCartVersion: cart?.version ?? 0,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error?.message ?? "Assistant unavailable. Please use Tap Menu.");
        return;
      }
      const chatRes = data as AiChatResponse;
      setTurns((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: "assistant",
          text: chatRes.reply,
          proposal: chatRes.proposal,
          allergyNotice: chatRes.allergyNotice,
          fallbackToTapMenu: chatRes.fallbackToTapMenu,
        },
      ]);
    } finally {
      setSending(false);
    }
  }

  async function handleConfirmProposal(proposal: CartProposalDto) {
    setError(null);
    setNotice(null);
    const res = await fetch(API_PATHS.CART_APPLY_PROPOSAL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "fetch",
      },
      credentials: "include",
      body: JSON.stringify({
        proposalId: proposal.id,
        expectedVersion: cart?.version ?? proposal.baseCartVersion,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data?.error?.message ?? "Could not apply proposal. Try Tap Menu.");
      return;
    }
    setCart(data.cart as TableCartDto);
    setNotice("Proposed items added to your table cart!");
  }

  return (
    <div style={{ display: "grid", gap: "1rem" }}>
      <ConnectionStatusBanner state={realtimeState} />
      <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "center" }}>
        <Link href="/table/menu" className="btn">
          ← Tap-to-Order Menu
        </Link>
        <Link href="/table/cart" className="btn">
          View Cart ({cart?.items.reduce((s, i) => s + i.quantity, 0) ?? 0})
        </Link>
        <select
          value={language}
          onChange={(e) => setLanguage(e.target.value as SupportedLanguage)}
          aria-label="Chat Language"
          style={{ padding: "0.4rem" }}
        >
          <option value="en">English</option>
          <option value="hi">हिन्दी</option>
          <option value="bn">বাংলা</option>
          <option value="hinglish">Hinglish</option>
        </select>
      </div>

      {error && <p className="badge badge-warn">{error}</p>}
      {notice && <p className="badge badge-ok">{notice}</p>}

      <section className="card" style={{ display: "grid", gap: "0.75rem" }}>
        <h2>Menu Assistant (Dummy Prototype Adapter)</h2>
        {turns.length === 0 ? (
          <p style={{ color: "var(--muted)", fontSize: "0.9rem" }}>
            Ask about dishes, prices, or propose items in English, Hindi, Hinglish, or Bengali. You confirm every cart change.
          </p>
        ) : (
          <div style={{ display: "grid", gap: "0.6rem" }}>
            {turns.map((turn) => (
              <div
                key={turn.id}
                style={{
                  padding: "0.65rem",
                  borderRadius: "8px",
                  background:
                    turn.role === "user" ? "var(--surface-alt, #f5f0e8)" : "var(--surface, #fff)",
                  border: "1px solid var(--border)",
                }}
              >
                <strong>{turn.role === "user" ? "You" : "Assistant"}:</strong> {turn.text}
                {turn.allergyNotice && (
                  <p style={{ fontSize: "0.85rem", color: "var(--accent)", marginTop: "0.35rem" }}>
                    {turn.allergyNotice}
                  </p>
                )}
                {turn.proposal && (
                  <div style={{ marginTop: "0.5rem", display: "grid", gap: "0.4rem" }}>
                    <div style={{ fontSize: "0.85rem", color: "var(--muted)" }}>
                      Proposed: {turn.proposal.summaryLines.join(", ")}
                    </div>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => void handleConfirmProposal(turn.proposal!)}
                    >
                      Confirm &amp; Add to Cart
                    </button>
                  </div>
                )}
                {turn.fallbackToTapMenu && (
                  <div style={{ marginTop: "0.4rem" }}>
                    <Link href="/table/menu" className="badge">
                      Open Tap-to-Order Menu →
                    </Link>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        <div style={{ display: "flex", gap: "0.5rem" }}>
          <input
            type="text"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Ask about menu or say e.g. 'Add 2 Paneer Tikka'"
            style={{ padding: "0.45rem", flex: 1 }}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleSend();
            }}
          />
          <button
            type="button"
            className="btn btn-primary"
            disabled={sending || !message.trim()}
            onClick={() => void handleSend()}
          >
            {sending ? "Sending..." : "Send"}
          </button>
        </div>
      </section>
    </div>
  );
}
