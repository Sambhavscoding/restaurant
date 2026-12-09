import { WaiterOrdersPanel } from "@/features/waiter/WaiterOrdersPanel";

export default function WaiterOrdersPage() {
  return (
    <main className="container">
      <header className="header">
        <h1>Waiter — Order Acceptance &amp; Allergy Checks</h1>
        <p>Accept submitted orders, record customer/kitchen allergy checks, and resolve service calls.</p>
      </header>
      <WaiterOrdersPanel />
    </main>
  );
}
