import { AdminShell } from "@/components/AdminShell";
import { RecoveryModePanel } from "@/features/admin/recovery/RecoveryModePanel";

export default function AdminRecoveryPage() {
  return (
    <AdminShell title="Recovery Mode, Privacy & Audit">
      <RecoveryModePanel />
    </AdminShell>
  );
}
