import { TableCartPanel } from "@/features/ordering/TableCartPanel";

export default function TableCartPage() {
  return (
    <main className="container">
      <header className="header">
        <h1>Table Cart</h1>
        <p>Review items, declare any allergies, and submit your order batch.</p>
      </header>
      <TableCartPanel />
    </main>
  );
}
