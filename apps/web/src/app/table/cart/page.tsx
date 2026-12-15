import { GuestShell } from "@/components/GuestShell";
import { TableCartPanel } from "@/features/ordering/TableCartPanel";

export default function TableCartPage() {
  return (
    <GuestShell
      title="Your Cart"
      subtitle="Review items, declare any allergies, and submit your order"
    >
      <TableCartPanel />
    </GuestShell>
  );
}
