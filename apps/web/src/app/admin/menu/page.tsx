import { AdminShell } from "@/components/AdminShell";
import { AdminMenuPanel } from "@/features/admin/menu/AdminMenuPanel";

export default function AdminMenuPage() {
  return (
    <AdminShell title="Menu Administration">
      <AdminMenuPanel />
    </AdminShell>
  );
}
