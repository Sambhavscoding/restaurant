import Link from "next/link";
import { PrototypeHealthCard } from "@/components/PrototypeHealthCard";
import { getWebEnvConfig } from "@/lib/env";

export default function HomePage() {
  const envConfig = getWebEnvConfig();

  return (
    <main className="container">
      <div className="banner">
        PITCH PROTOTYPE · Data Mode: {envConfig.dataMode.toUpperCase()} ·
        Payments: {envConfig.paymentMode.toUpperCase()} · No live charges or
        production host selected
      </div>

      <header className="header">
        <h1>Restaurant QR Ordering &amp; Loyalty</h1>
        <p>
          Single-outlet dine-in prototype (15–20 tables). Built as a Next.js
          frontend on Vercel with a same-origin <code>/api/*</code> rewrite to a
          modular TypeScript API on Render.
        </p>
      </header>

      <section className="grid">
        <PrototypeHealthCard />

        <div className="card">
          <h2>Open Prototype Gates</h2>
          <ul className="list">
            <li>
              <strong>Payment gateway:</strong> Owner approval pending
              (Razorpay Checkout vs dynamic UPI QR).
            </li>
            <li>
              <strong>AI provider:</strong> Post-pitch benchmark &amp; retention
              terms check.
            </li>
            <li>
              <strong>Live hosting:</strong> Post-pitch selection (prototype
              uses Vercel &amp; Render default domains).
            </li>
            <li>
              <strong>Loyalty terms:</strong> Minimum bill, rewards, and expiry
              remain open post-pitch.
            </li>
          </ul>
        </div>
      </section>

      <section className="card">
        <h2>Prototype Surfaces</h2>
        <ul className="list">
          <li>
            <strong>Guest QR Ordering:</strong>{" "}
            <Link href="/join">QR Join (/join)</Link> ·{" "}
            <Link href="/table/menu">Tap Menu (/table/menu)</Link> ·{" "}
            <Link href="/table/chat">AI Chat (/table/chat)</Link> ·{" "}
            <Link href="/table/cart">Cart (/table/cart)</Link> ·{" "}
            <Link href="/table/orders">Orders &amp; Bill (/table/orders)</Link> ·{" "}
            <Link href="/loyalty">Loyalty Card (/loyalty)</Link>
          </li>
          <li>
            <strong>Staff &amp; Waiter Operations:</strong>{" "}
            <Link href="/staff/login">Staff Login (/staff/login)</Link> ·{" "}
            <Link href="/waiter">Waiter Tables (/waiter)</Link> ·{" "}
            <Link href="/waiter/orders">Waiter Orders (/waiter/orders)</Link>
          </li>
          <li>
            <strong>Shared Kitchen Screen:</strong>{" "}
            <Link href="/kitchen">Kitchen Queue (/kitchen)</Link> ·{" "}
            <Link href="/kitchen/allergens">Allergens &amp; 86 (/kitchen/allergens)</Link>
          </li>
          <li>
            <strong>Admin &amp; Billing:</strong>{" "}
            <Link href="/admin/setup">Setup (/admin/setup)</Link> ·{" "}
            <Link href="/admin/menu">Menu Admin (/admin/menu)</Link> ·{" "}
            <Link href="/admin/billing">Billing &amp; Reports (/admin/billing)</Link> ·{" "}
            <Link href="/admin/recovery">Recovery &amp; Audit (/admin/recovery)</Link>
          </li>
        </ul>
      </section>
    </main>
  );
}
