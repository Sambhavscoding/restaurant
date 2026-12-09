import { WaiterTablesPanel } from "@/features/waiter/WaiterTablesPanel";

export default function WaiterPage() {
  return (
    <main className="container">
      <header className="header">
        <h1>Waiter — Tables &amp; Sessions</h1>
        <p>Seat guests, share 4-digit table codes, handle lockout alerts, move tables, and mark tables clean.</p>
      </header>
      <WaiterTablesPanel />
    </main>
  );
}
