"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { Bell, FlaskConical, LayoutGrid, UtensilsCrossed } from "lucide-react";

const WAITER_NAV = [
  { href: "/waiter", label: "My Tables", Icon: LayoutGrid },
  { href: "/waiter/orders", label: "Orders & Requests", Icon: Bell },
];

export function WaiterShell({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
}) {
  const pathname = usePathname();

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
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <Link
              href="/"
              className="admin-brand-icon"
              style={{ width: "32px", height: "32px" }}
              aria-label="Home"
            >
              <UtensilsCrossed size={16} />
            </Link>
            <div>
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

      <nav className="mobile-bottom-nav" aria-label="Waiter Navigation">
        <div className="mobile-bottom-nav-inner" style={{ maxWidth: "560px" }}>
          {WAITER_NAV.map(({ href, label, Icon }) => {
            const active = pathname === href;
            return (
              <Link
                key={href}
                href={href}
                className={`mobile-nav-item${active ? " active" : ""}`}
              >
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
