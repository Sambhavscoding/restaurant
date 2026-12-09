import { AdminBillingPanel } from "@/features/admin/billing/AdminBillingPanel";
import { AdminOrdersCancelPanel } from "@/features/admin/billing/AdminOrdersCancelPanel";

export default function AdminBillingPage() {
  return (
    <main className="container">
      <header className="header">
        <h1>Admin — Billing, Payments &amp; Cancellations</h1>
        <p>Settle full-bill payments, view daily collection totals, and cancel pre-preparation orders.</p>
      </header>
      <div style={{ display: "grid", gap: "1.5rem" }}>
        <AdminBillingPanel />
        <AdminOrdersCancelPanel />
      </div>
    </main>
  );
}
