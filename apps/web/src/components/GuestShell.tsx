"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { motion, useReducedMotion } from "motion/react";
import {
  FlaskConical,
  MessageSquare,
  Receipt,
  ShoppingBag,
  Tag,
  UtensilsCrossed,
} from "lucide-react";
import { SPRING_SNAPPY } from "@/components/motion/primitives";

const GUEST_NAV = [
  { href: "/table/menu", label: "Menu", Icon: UtensilsCrossed },
  { href: "/table/chat", label: "AI Chat", Icon: MessageSquare },
  { href: "/table/cart", label: "Cart", Icon: ShoppingBag },
  { href: "/table/orders", label: "Orders", Icon: Receipt },
  { href: "/loyalty", label: "Loyalty", Icon: Tag },
];

export function GuestShell({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const prefersReduced = useReducedMotion();

  return (
    <div className="mobile-page">
      <header
        style={{
          background: "var(--surface)",
          borderBottom: "1px solid var(--border)",
          padding: "14px 16px",
        }}
      >
        <div
          style={{
            maxWidth: "560px",
            margin: "0 auto",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "12px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "10px", minWidth: 0 }}>
            <Link
              href="/"
              className="admin-brand-icon"
              style={{ width: "32px", height: "32px" }}
              aria-label="Home"
            >
              <UtensilsCrossed size={16} />
            </Link>
            <div style={{ minWidth: 0 }}>
              <h1 style={{ fontSize: "18px", fontWeight: 700, lineHeight: "22px" }}>
                {title}
              </h1>
              {subtitle && (
                <p className="meta" style={{ fontSize: "12px" }}>
                  {subtitle}
                </p>
              )}
            </div>
          </div>
          <span className="pill pill-amber">
            <FlaskConical size={12} />
            Test mode
          </span>
        </div>
      </header>

      <main style={{ maxWidth: "560px", margin: "0 auto", padding: "20px 16px 32px" }}>
        {children}
      </main>

      <nav className="mobile-bottom-nav" aria-label="Guest Navigation">
        <div className="mobile-bottom-nav-inner" style={{ maxWidth: "560px" }}>
          {GUEST_NAV.map(({ href, label, Icon }) => {
            const active = pathname === href;
            return (
              <Link
                key={href}
                href={href}
                className={`mobile-nav-item${active ? " active" : ""}`}
              >
                {active && (
                  <motion.span
                    layoutId={prefersReduced ? undefined : "guest-nav-pill"}
                    className="mobile-nav-indicator"
                    transition={SPRING_SNAPPY}
                    aria-hidden="true"
                  />
                )}
                <Icon size={18} />
                <span>{label}</span>
              </Link>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
