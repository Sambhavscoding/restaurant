import { TableOrdersPanel } from "@/features/ordering/TableOrdersPanel";

export default function TableOrdersPage() {
  return (
    <main className="container">
      <header className="header">
        <h1>Live Order Status</h1>
        <p>Track your submitted orders and send quick service requests to your waiter.</p>
      </header>
      <TableOrdersPanel />
    </main>
  );
}
