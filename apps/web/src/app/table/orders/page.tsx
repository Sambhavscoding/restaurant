import { GuestShell } from "@/components/GuestShell";
import { TableOrdersPanel } from "@/features/ordering/TableOrdersPanel";

export default function TableOrdersPage() {
  return (
    <GuestShell
      title="Your Orders"
      subtitle="Track live order status, call your waiter, or pay your bill"
    >
      <TableOrdersPanel />
    </GuestShell>
  );
}
