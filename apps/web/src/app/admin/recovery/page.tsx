import { RecoveryModePanel } from "@/features/admin/recovery/RecoveryModePanel";

export default function AdminRecoveryPage() {
  return (
    <main className="container">
      <header className="header">
        <h1>Admin — Recovery Mode, Audit &amp; Privacy</h1>
        <p>Manage restore reconciliation, view append-only audit logs, and review retention notices.</p>
      </header>
      <RecoveryModePanel />
    </main>
  );
}
