"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { CookingPot, FlaskConical, ShieldAlert, UtensilsCrossed } from "lucide-react";

const KITCHEN_NAV = [
  { href: "/kitchen", label: "Kitchen Queue", Icon: CookingPot },
  { href: "/kitchen/allergens", label: "Allergens & Sold Out", Icon: ShieldAlert },
];

export function KitchenShell({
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
    <div style={{ minHeight: "100vh", background: "var(--bg)" }}>
      <header className="staff-topbar">
        <div className="staff-topbar-inner">
          <div style={{ display: "flex", alignItems: "center", gap: "16px", flexWrap: "wrap" }}>
            <Link href="/" className="admin-brand" style={{ padding: 0 }}>
              <div className="admin-brand-icon" style={{ width: "32px", height: "32px" }}>
                <UtensilsCrossed size={16} />
              </div>
              <div>
                <div style={{ fontSize: "14px", fontWeight: 700, lineHeight: "18px" }}>
                  Banyan Bistro
                </div>
                <div style={{ fontSize: "11px", color: "var(--muted)", lineHeight: "14px" }}>
                  Kitchen Display
                </div>
              </div>
            </Link>

            <nav className="staff-nav-links" aria-label="Kitchen Navigation">
              {KITCHEN_NAV.map(({ href, label, Icon }) => {
                const active = pathname === href;
                return (
                  <Link
                    key={href}
                    href={href}
                    className={`staff-nav-link${active ? " active" : ""}`}
                  >
                    <Icon size={15} />
                    <span>{label}</span>
                  </Link>
                );
              })}
            </nav>
          </div>

          <span className="pill pill-amber">
            <FlaskConical size={12} />
            Test mode
          </span>
        </div>
      </header>

      <main className="app-container" style={{ paddingTop: "28px" }}>
        <header className="header">
          <h1>{title}</h1>
          {subtitle && <p>{subtitle}</p>}
        </header>
        {children}
      </main>
    </div>
  );
}
