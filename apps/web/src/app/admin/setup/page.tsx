import Link from "next/link";
import { AdminStaffPanel } from "@/features/staff-auth/AdminStaffPanel";
import { AdminTablesPanel } from "@/features/admin/setup/AdminTablesPanel";

export default function AdminSetupPage() {
  return (
    <main className="container">
      <header className="header" style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "1rem", flexWrap: "wrap" }}>
        <div>
          <h1>Admin — Staff &amp; Table Setup</h1>
          <p>Provision named staff accounts, configure the outlet, and manage tables &amp; QR tokens.</p>
        </div>
        <Link href="/admin/menu" className="btn">
          Menu &amp; Allergens &rarr;
        </Link>
      </header>
      <AdminStaffPanel />
      <AdminTablesPanel />
    </main>
  );
}
