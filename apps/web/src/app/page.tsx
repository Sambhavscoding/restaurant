import Link from "next/link";
import {
  ArrowRight,
  Banknote,
  Bell,
  BookOpen,
  CookingPot,
  FlaskConical,
  IdCard,
  LayoutGrid,
  MessageSquare,
  QrCode,
  Receipt,
  RotateCcw,
  ShieldAlert,
  ShoppingBag,
  SlidersHorizontal,
  Tag,
  UtensilsCrossed,
} from "lucide-react";
import { PrototypeHealthCard } from "@/components/PrototypeHealthCard";
import { getWebEnvConfig } from "@/lib/env";

const GATES = [
  "Payment gateway",
  "AI provider",
  "Live hosting",
  "Loyalty terms",
];

const SURFACE_GROUPS = [
  {
    title: "Guest QR Ordering",
    countLabel: "6 screens",
    items: [
      { label: "Join Table", href: "/join", Icon: QrCode },
      { label: "Menu", href: "/table/menu", Icon: UtensilsCrossed },
      { label: "AI Menu Chat", href: "/table/chat", Icon: MessageSquare },
      { label: "Cart", href: "/table/cart", Icon: ShoppingBag },
      { label: "Orders & Bill", href: "/table/orders", Icon: Receipt },
      { label: "Loyalty Card", href: "/loyalty", Icon: Tag },
    ],
  },
  {
    title: "Staff & Waiter Operations",
    countLabel: "3 screens",
    items: [
      { label: "Staff Sign-In", href: "/staff/login", Icon: IdCard },
      { label: "Tables & Sessions", href: "/waiter", Icon: LayoutGrid },
      { label: "Orders & Requests", href: "/waiter/orders", Icon: Bell },
    ],
  },
  {
    title: "Shared Kitchen Screen",
    countLabel: "2 screens",
    items: [
      { label: "Kitchen Queue", href: "/kitchen", Icon: CookingPot },
      {
        label: "Allergens & Sold Out",
        href: "/kitchen/allergens",
        Icon: ShieldAlert,
      },
    ],
  },
  {
    title: "Admin & Billing",
    countLabel: "4 screens",
    items: [
      { label: "Setup", href: "/admin/setup", Icon: SlidersHorizontal },
      { label: "Menu", href: "/admin/menu", Icon: BookOpen },
      { label: "Billing & Reports", href: "/admin/billing", Icon: Banknote },
      { label: "Recovery", href: "/admin/recovery", Icon: RotateCcw },
    ],
  },
];

export default function HomePage() {
  const envConfig = getWebEnvConfig();

  return (
    <div style={{ minHeight: "100vh", background: "var(--bg)" }}>
      <div className="top-test-banner" role="region" aria-label="Test mode notice">
        <FlaskConical size={15} />
        <span>
          PITCH PROTOTYPE · Data Mode: {envConfig.dataMode.toUpperCase()} ·
          Payments: {envConfig.paymentMode.toUpperCase()} · No live charges or
          production host selected
        </span>
      </div>

      <main className="app-container">
        <header className="page-header">
          <div>
            <h1>Restaurant QR Ordering &amp; Loyalty</h1>
            <p>Single-outlet dine-in prototype for 15–20 tables</p>
          </div>
        </header>

        <section className="grid-2" style={{ marginBottom: "40px" }}>
          <PrototypeHealthCard />

          <article className="card" style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
            <div>
              <h2>Open Prototype Gates</h2>
              <p className="card-subtitle">
                Decisions required before production rollout
              </p>
            </div>
            <div>
              {GATES.map((gate, idx) => (
                <div
                  key={gate}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "10px 0",
                    borderTop: idx === 0 ? "none" : "1px solid var(--border)",
                  }}
                >
                  <span style={{ fontSize: "14px", color: "var(--text)" }}>
                    {gate}
                  </span>
                  <span className="pill pill-amber">Open</span>
                </div>
              ))}
            </div>
          </article>
        </section>

        <section style={{ display: "flex", flexDirection: "column", gap: "28px" }}>
          <div>
            <h2
              style={{
                fontSize: "26px",
                fontWeight: 700,
                letterSpacing: "-0.35px",
                lineHeight: "34px",
              }}
            >
              Prototype Surfaces
            </h2>
            <p className="meta" style={{ fontSize: "14px", marginTop: "4px" }}>
              Select any screen below to inspect the end-to-end guest, floor,
              kitchen, and operator flows.
            </p>
          </div>

          {SURFACE_GROUPS.map((group) => (
            <div
              key={group.title}
              style={{ display: "flex", flexDirection: "column", gap: "14px" }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <h3
                  style={{
                    fontSize: "18px",
                    fontWeight: 600,
                    letterSpacing: "-0.2px",
                  }}
                >
                  {group.title}
                </h3>
                <span className="pill pill-neutral">{group.countLabel}</span>
              </div>

              <div className="surface-grid">
                {group.items.map(({ label, href, Icon }) => (
                  <Link key={href} href={href} className="surface-link-card">
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "14px",
                        minWidth: 0,
                      }}
                    >
                      <div className="surface-icon-box">
                        <Icon size={20} strokeWidth={1.85} />
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <div
                          style={{
                            fontSize: "15px",
                            fontWeight: 600,
                            letterSpacing: "-0.1px",
                            lineHeight: "22px",
                            color: "var(--text)",
                          }}
                        >
                          {label}
                        </div>
                        <div
                          className="mono"
                          style={{
                            fontSize: "12px",
                            fontWeight: 500,
                            lineHeight: "16px",
                            color: "var(--muted)",
                          }}
                        >
                          {href}
                        </div>
                      </div>
                    </div>
                    <ArrowRight
                      size={18}
                      style={{ color: "var(--muted)", flexShrink: 0 }}
                    />
                  </Link>
                ))}
              </div>
            </div>
          ))}
        </section>
      </main>
    </div>
  );
}
