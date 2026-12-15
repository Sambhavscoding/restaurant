"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import {
  Banknote,
  BookOpen,
  FlaskConical,
  RotateCcw,
  SlidersHorizontal,
  UtensilsCrossed,
} from "lucide-react";

const ADMIN_NAV = [
  { href: "/admin/setup", label: "Setup", Icon: SlidersHorizontal },
  { href: "/admin/menu", label: "Menu", Icon: BookOpen },
  { href: "/admin/billing", label: "Billing & Reports", Icon: Banknote },
  { href: "/admin/recovery", label: "Recovery", Icon: RotateCcw },
];

export function AdminShell({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const pathname = usePathname();

  return (
    <div className="admin-layout">
      <aside className="admin-sidebar">
        <Link href="/" className="admin-brand">
          <div className="admin-brand-icon">
            <UtensilsCrossed size={18} />
          </div>
          <div>
            <div style={{ fontSize: "14px", fontWeight: 700, lineHeight: "18px" }}>
              Banyan Bistro
            </div>
            <div style={{ fontSize: "12px", color: "var(--muted)", lineHeight: "16px" }}>
              Admin Console
            </div>
          </div>
        </Link>

        <nav className="admin-nav" aria-label="Admin Navigation">
          {ADMIN_NAV.map(({ href, label, Icon }) => {
            const active = pathname === href;
            return (
              <Link
                key={href}
                href={href}
                className={`admin-nav-link${active ? " active" : ""}`}
              >
                <Icon size={16} />
                <span>{label}</span>
              </Link>
            );
          })}
        </nav>
      </aside>

      <div className="admin-content">
        <header className="admin-topbar">
          <h1>{title}</h1>
          <span className="pill pill-amber">
            <FlaskConical size={13} />
            Test mode
          </span>
        </header>

        <main className="admin-main">{children}</main>
      </div>
    </div>
  );
}
