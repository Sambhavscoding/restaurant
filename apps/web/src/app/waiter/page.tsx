import { WaiterShell } from "@/components/WaiterShell";
import { WaiterTablesPanel } from "@/features/waiter/WaiterTablesPanel";

export default function WaiterPage() {
  return (
    <WaiterShell
      title="My Tables"
      subtitle="Seat guests, share table codes, handle lockouts, and mark tables clean"
    >
      <WaiterTablesPanel />
    </WaiterShell>
  );
}
