import { AdminShell } from "@/components/AdminShell";
import { AdminBillingPanel } from "@/features/admin/billing/AdminBillingPanel";
import { AdminOrdersCancelPanel } from "@/features/admin/billing/AdminOrdersCancelPanel";

export default function AdminBillingPage() {
  return (
    <AdminShell title="Billing & Reports">
      <AdminBillingPanel />
      <AdminOrdersCancelPanel />
    </AdminShell>
  );
}
