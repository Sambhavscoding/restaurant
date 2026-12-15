import { WaiterShell } from "@/components/WaiterShell";
import { WaiterOrdersPanel } from "@/features/waiter/WaiterOrdersPanel";

export default function WaiterOrdersPage() {
  return (
    <WaiterShell
      title="Orders & Requests"
      subtitle="Accept orders, record allergy checks, and resolve service calls"
    >
      <WaiterOrdersPanel />
    </WaiterShell>
  );
}
