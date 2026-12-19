import { AdminShell } from "@/components/AdminShell";
import { AdminTableQrPanel } from "@/features/admin/setup/AdminTableQrPanel";

export default function AdminTableQrPage() {
  return (
    <AdminShell title="Printable Table QR Codes">
      <AdminTableQrPanel />
    </AdminShell>
  );
}
