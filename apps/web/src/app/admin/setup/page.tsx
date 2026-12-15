import { AdminShell } from "@/components/AdminShell";
import { AdminStaffPanel } from "@/features/staff-auth/AdminStaffPanel";
import { AdminTablesPanel } from "@/features/admin/setup/AdminTablesPanel";

export default function AdminSetupPage() {
  return (
    <AdminShell title="Outlet, Tables & Staff Setup">
      <AdminTablesPanel />
      <AdminStaffPanel />
    </AdminShell>
  );
}
